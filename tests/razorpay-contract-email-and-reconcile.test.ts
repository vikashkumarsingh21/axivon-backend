import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.RAZORPAY_KEY_ID = "rzp_test_key123";
process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret_123456";
process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_secret_123456";

const paymentState: any = {
  id: "pr_rzp_1",
  token: "pay_tok_rzp_1",
  projectId: "proj_1",
  partnerProjectId: null,
  milestoneId: null,
  partnerMilestoneId: null,
  label: "Advance Payment",
  description: "Custom Web Platform",
  amount: 25000,
  currency: "INR",
  status: "PENDING",
  gateway: "RAZORPAY",
  gatewayLinkId: "plink_test_999",
  gatewayLinkUrl: "https://rzp.io/i/test999",
  razorpayOrderId: null,
  gatewayPaymentId: null,
  paymentMode: "ONLINE",
  cashReceivedById: null,
  cashReceiptNote: null,
  payerName: "Rohan Mehta",
  payerEmail: "rohan@example.com",
  payerPhone: "+919876543210",
  paidAt: null,
  expiresAt: new Date(Date.now() + 86400_000),
  createdAt: new Date(),
  updatedAt: new Date(),
  invoice: null,
  project: {
    id: "proj_1",
    title: "Custom Web Platform",
    serviceType: "WEB_DEVELOPMENT",
    quotedAmount: 50000,
    clientId: "cli_1",
    clientUserId: null,
    status: "CONTRACT_SIGNED",
    startDate: null,
    dueDate: null,
    client: {
      id: "cli_1",
      userId: null,
      fullName: "Rohan Mehta",
      companyName: "Mehta Ventures",
      email: "rohan@example.com",
      phone: "+919876543210",
    },
  },
  partnerProject: null,
  milestone: null,
  partnerMilestone: null,
};

const txProxy = {
  paymentRequest: {
    update: async ({ data }: any) => {
      Object.assign(paymentState, data);
      return paymentState;
    },
    aggregate: async () => ({ _sum: { amount: paymentState.amount } }),
  },
  invoice: {
    findUnique: async () => paymentState.invoice,
    create: async ({ data }: any) => {
      paymentState.invoice = { id: "inv_rzp_1", ...data };
      return paymentState.invoice;
    },
    update: async ({ data }: any) => {
      Object.assign(paymentState.invoice, data);
      return paymentState.invoice;
    },
  },
  clientActivityLog: { create: async () => ({ id: "act_1" }) },
  auditLog: { create: async () => ({ id: "aud_1" }) },
};

(globalThis as any).prismaGlobal = {
  paymentRequest: {
    findUnique: async ({ where }: any) =>
      where.token === paymentState.token || where.id === paymentState.id ? paymentState : null,
    findFirst: async ({ where }: any) =>
      where.gatewayLinkId === paymentState.gatewayLinkId ? paymentState : null,
    aggregate: async () => ({ _sum: { amount: paymentState.amount } }),
  },
  project: { update: async () => paymentState.project },
  lead: { updateMany: async () => ({ count: 0 }) },
  userRole: { findMany: async () => [] },
  user: { findFirst: async () => null },
  notification: { createMany: async () => ({ count: 0 }), create: async () => ({}) },
  auditLog: { create: async () => ({ id: "aud_log_1" }) },
  emailLog: { create: async () => ({ id: "eml_1" }) },
  $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => fn(txProxy),
};

import { renderEmailTemplate } from "../src/lib/email/templates";
import { app } from "../src/app";

function resetPendingState() {
  paymentState.status = "PENDING";
  paymentState.gatewayPaymentId = null;
  paymentState.paidAt = null;
  paymentState.invoice = null;
}

async function startServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Bind failed");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("CONTRACT_SENT email template renders matte CTA block for Razorpay without street address or blue accent", () => {
  const rendered = renderEmailTemplate("CONTRACT_SENT", {
    clientName: "Rohan Mehta",
    projectTitle: "Custom Web Platform",
    contractNumber: "AXV-CNT-202601",
    amount: "50,000",
    advanceAmount: "INR 25,000",
    currency: "INR",
    signToken: "sign_tok_abc",
    paymentUrl: "https://rzp.io/i/test999",
  });

  assert.ok(rendered.html.includes("Pay Advance Now"));
  assert.ok(rendered.html.includes("https://rzp.io/i/test999"));
  assert.ok(rendered.html.includes("INR 25,000"));
  assert.ok(rendered.html.includes("AXV-CNT-202601"));
  assert.ok(!rendered.html.includes("#3b82f6"), "Must not use blue #3b82f6 accent");
  assert.ok(!rendered.html.includes("Repura"), "Must not include company street address");
  assert.ok(!rendered.html.includes("Vaishali"), "Must not include district address");
  assert.ok(rendered.text.includes("Pay Advance Now: https://rzp.io/i/test999"));
});

test("Razorpay webhook matches by gatewayLinkId and GET /pay/:token reconciles paid Razorpay payment link", async () => {
  const { server, baseUrl } = await startServer();
  const originalFetch = globalThis.fetch;

  try {
    // 1. Webhook settlement using gatewayLinkId (without notes.token or matching razorpayOrderId)
    resetPendingState();
    const webhookPayload = JSON.stringify({
      event: "payment_link.paid",
      payload: {
        payment_link: {
          entity: {
            id: "plink_test_999",
            amount_paid: 2500000,
            currency: "INR",
            status: "paid",
          },
        },
        payment: {
          entity: {
            id: "pay_live_webhook_01",
            amount: 2500000,
            currency: "INR",
          },
        },
      },
    });
    const webhookSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(webhookPayload)
      .digest("hex");

    const webhookRes = await originalFetch(`${baseUrl}/api/v1/public/webhooks/razorpay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": webhookSig,
      },
      body: webhookPayload,
    });
    assert.equal(webhookRes.status, 200);
    assert.equal(paymentState.status, "PAID");
    assert.equal(paymentState.gatewayPaymentId, "pay_live_webhook_01");

    // 2. Passive GET /pay/:token reconciles against Razorpay /v1/payment_links/:id when still PENDING
    resetPendingState();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://api.razorpay.com/v1/payment_links/plink_test_999")) {
        return new Response(
          JSON.stringify({
            id: "plink_test_999",
            status: "paid",
            amount: 2500000,
            amount_paid: 2500000,
            currency: "INR",
            payments: [{ payment_id: "pay_polled_02", status: "captured", amount: 2500000 }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const payRes = await originalFetch(`${baseUrl}/api/v1/public/pay/pay_tok_rzp_1`);
    assert.equal(payRes.status, 200);
    const payJson: any = await payRes.json();
    assert.equal(payJson.data.status, "PAID");
    assert.equal(payJson.data.gatewayPaymentId, "pay_polled_02");
    assert.ok(payJson.data.invoice?.invoiceNumber);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
