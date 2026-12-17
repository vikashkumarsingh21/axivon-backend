import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.NODE_ENV = "test";
process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_wh_test_secret";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";

let paidCount = 0;
let paymentRequestRow = {
  id: "pr-1",
  token: "pay_tok_1",
  amount: 499,
  currency: "INR",
  status: "PENDING",
  gatewayPaymentId: null as string | null,
  razorpayOrderId: "order_1",
  projectId: null,
  partnerProjectId: null,
};

const defaultStub = {
  findUnique: async () => null,
  findFirst: async () => null,
  findMany: async () => [],
  create: async ({ data }: any) => ({ id: "stub-1", ...data }),
  update: async ({ data }: any) => data,
  updateMany: async () => ({ count: 0 }),
};

function makeTx() {
  return new Proxy(
    {
      paymentRequest: {
        findUnique: async ({ where }: any) =>
          where.id === paymentRequestRow.id || where.token === paymentRequestRow.token
            ? { ...paymentRequestRow }
            : null,
        updateMany: async ({ where, data }: any) => {
          if (where.id === paymentRequestRow.id && paymentRequestRow.status !== "PAID") {
            Object.assign(paymentRequestRow, data);
            paidCount += 1;
            return { count: 1 };
          }
          return { count: 0 };
        },
        update: async ({ where, data }: any) => {
          if (where.id === paymentRequestRow.id) {
            const wasPaid = paymentRequestRow.status === "PAID";
            Object.assign(paymentRequestRow, data);
            if (!wasPaid && paymentRequestRow.status === "PAID") {
              paidCount += 1;
            }
            return { ...paymentRequestRow };
          }
          return null;
        },
      },
      auditLog: { create: async ({ data }: any) => data },
    } as Record<string, any>,
    {
      get(target, prop: string) {
        return prop in target ? target[prop] : defaultStub;
      },
    },
  );
}

(globalThis as any).prismaGlobal = new Proxy(
  {
    paymentRequest: {
      findUnique: makeTx().paymentRequest.findUnique,
      findFirst: async () => ({ ...paymentRequestRow }),
    },
    $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => fn(makeTx()),
  } as Record<string, any>,
  {
    get(target, prop: string) {
      return prop in target ? target[prop] : defaultStub;
    },
  },
);

import { app } from "../src/app";
import { dispatchToExpress } from "../src/lib/worker-adapter";

function signRazorpayWebhook(rawBody: string) {
  return crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!)
    .update(rawBody)
    .digest("hex");
}

function signStripeWebhook(rawBody: string, ts: number) {
  const sig = crypto
    .createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  return `t=${ts},v1=${sig}`;
}

test("RSK-04: Worker adapter preserves exact raw webhook bytes and handles duplicate, delayed, out-of-order events", async () => {
  paidCount = 0;
  paymentRequestRow.status = "PENDING";
  paymentRequestRow.gatewayPaymentId = null;

  // Non-canonical JSON (extra spaces, newlines, Unicode) that would fail if reserialized
  const rawCaptureBody = `{  "event":  "payment.captured",\n  "payload": { "payment": { "entity": { "id": "pay_rzp_1", "order_id": "order_1", "amount": 49900, "currency": "INR", "notes": { "token": "pay_tok_1", "label": "आरव" } } } } }`;

  // 1. First delivery via Worker adapter
  const res1 = await dispatchToExpress(
    app,
    new Request("https://api.axivontech.in/api/v1/webhooks/razorpay", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": signRazorpayWebhook(rawCaptureBody),
      },
      body: rawCaptureBody,
    }),
  );
  assert.equal(res1.status, 200);
  assert.equal(paymentRequestRow.status, "PAID");
  assert.equal(paidCount, 1);

  // 2. Duplicate delivery (same raw payload) is idempotent
  const resDup = await dispatchToExpress(
    app,
    new Request("https://api.axivontech.in/api/v1/webhooks/razorpay", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": signRazorpayWebhook(rawCaptureBody),
      },
      body: rawCaptureBody,
    }),
  );
  assert.equal(resDup.status, 200);
  assert.equal(paidCount, 1);

  // 3. Delayed order.paid event after payment.captured
  const rawOrderPaid = `{ "event": "order.paid", "payload": { "order": { "entity": { "id": "order_1", "amount_paid": 49900, "currency": "INR", "notes": { "token": "pay_tok_1" } } } } }`;
  const resDelayed = await dispatchToExpress(
    app,
    new Request("https://api.axivontech.in/api/v1/webhooks/razorpay", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": signRazorpayWebhook(rawOrderPaid),
      },
      body: rawOrderPaid,
    }),
  );
  assert.equal(resDelayed.status, 200);
  assert.equal(paidCount, 1);

  // 4. Out-of-order payment.failed after payment.captured must not revert PAID status
  const rawFailed = `{ "event": "payment.failed", "payload": { "payment": { "entity": { "id": "pay_rzp_0", "order_id": "order_1", "error_reason": "timeout" } } } }`;
  const resOutOfOrder = await dispatchToExpress(
    app,
    new Request("https://api.axivontech.in/api/v1/webhooks/razorpay", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": signRazorpayWebhook(rawFailed),
      },
      body: rawFailed,
    }),
  );
  assert.equal(resOutOfOrder.status, 200);
  assert.equal(paymentRequestRow.status, "PAID");

  // 5. Stripe non-canonical raw bytes survive Worker adapter
  const rawStripe = `{\n  "type":   "checkout.session.completed",\n  "data": { "object": { "id": "cs_1", "client_reference_id": "pay_tok_1", "payment_status": "paid", "amount_total": 49900, "currency": "inr" } }\n}`;
  const ts = Math.floor(Date.now() / 1000);
  const resStripe = await dispatchToExpress(
    app,
    new Request("https://api.axivontech.in/api/v1/webhooks/stripe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": signStripeWebhook(rawStripe, ts),
      },
      body: rawStripe,
    }),
  );
  assert.equal(resStripe.status, 200);

  // 6. Tampered signature is rejected with 401
  const resBadSig = await dispatchToExpress(
    app,
    new Request("https://api.axivontech.in/api/v1/webhooks/razorpay", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": "0000",
      },
      body: rawCaptureBody,
    }),
  );
  assert.equal(resBadSig.status, 401);
});

test("the Worker authenticates the received bytes before JSON text normalization", async () => {
  const bytes = Buffer.concat([Buffer.from('{"event":"fixture.ignored","label":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  const signature = crypto.createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(bytes).digest("hex");
  const response = await dispatchToExpress(app, new Request("http://localhost/api/v1/webhooks/razorpay", {
    method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": signature },
    body: new Uint8Array(bytes),
  }));
  assert.equal(response.status, 200);
});
