import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.RAZORPAY_KEY_ID = "rzp_test_key";
process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret";

interface ProfileRow {
  id: string;
  userId: string;
  kycStatus: string;
  passwordChangedAt: Date;
  kycSubmittedAt: Date;
  aadhaarImageUrl: string;
  agreementAcceptedAt: Date;
  onboardingFeeOrderId: string;
  onboardingFeePaidAt: Date | null;
  onboardingFeePaymentId: string | null;
  onboardingFeeSignature: string | null;
  onboardingCompleted: boolean;
  welcomePopupDismissedAt: Date | null;
}

let profileRow: ProfileRow;
let auditLogs: any[] = [];
let txMutex = Promise.resolve();

function resetState() {
  const now = new Date();
  profileRow = {
    id: "profile-iss03",
    userId: "partner-iss03",
    kycStatus: "VERIFIED",
    passwordChangedAt: now,
    kycSubmittedAt: now,
    aadhaarImageUrl: "/api/v1/vault/aadhaar.png",
    agreementAcceptedAt: now,
    onboardingFeeOrderId: "order_test_123",
    onboardingFeePaidAt: null,
    onboardingFeePaymentId: null,
    onboardingFeeSignature: null,
    onboardingCompleted: false,
    welcomePopupDismissedAt: null,
  };
  auditLogs = [];
}

function makeTxClient() {
  return {
    brokerProfile: {
      updateMany: async ({ where, data }: any) => {
        if (
          profileRow.id === where.id &&
          profileRow.onboardingFeeOrderId === where.onboardingFeeOrderId &&
          profileRow.onboardingFeePaidAt === where.onboardingFeePaidAt
        ) {
          Object.assign(profileRow, data);
          return { count: 1 };
        }
        return { count: 0 };
      },
      findUnique: async ({ where }: any) => {
        if (profileRow.id === where.id || profileRow.userId === where.userId) {
          return { ...profileRow };
        }
        return null;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        auditLogs.push(data);
        return data;
      },
    },
  };
}

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async () => ({
      id: "partner-iss03",
      role: "BUSINESS_PARTNER",
      status: "ACTIVE",
      mustChangePassword: false,
    }),
  },
  brokerProfile: {
    upsert: async () => ({ ...profileRow }),
    findUnique: async ({ where }: any) => makeTxClient().brokerProfile.findUnique({ where }),
  },
  $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
    const prev = txMutex;
    let release!: () => void;
    txMutex = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await fn(makeTxClient());
    } finally {
      release();
    }
  },
};

function signRazorpay(orderId: string, paymentId: string) {
  return crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
}

// Stub global fetch only for Razorpay API calls; pass localhost through
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith("https://api.razorpay.com/v1/payments/")) {
    await new Promise((r) => setTimeout(r, 15));
    const paymentId = url.split("/").pop()!;
    return new Response(
      JSON.stringify({
        id: paymentId,
        order_id: "order_test_123",
        status: "captured",
        amount: 49900,
        currency: "INR",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return originalFetch(input, init);
}) as typeof fetch;

import { app } from "../src/app";

async function startTestServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("ISS-03: two concurrent verify requests with identical receipt return idempotent 200 with single audit", async () => {
  resetState();
  const { server, baseUrl } = await startTestServer();
  const orderId = "order_test_123";
  const paymentId = "pay_identical_1";
  const signature = signRazorpay(orderId, paymentId);

  try {
    const reqInit: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-id": "partner-iss03",
        "x-user-role": "BUSINESS_PARTNER",
      },
      body: JSON.stringify({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    };

    const [r1, r2] = await Promise.all([
      originalFetch(`${baseUrl}/api/v1/broker/onboarding/payment/verify`, reqInit),
      originalFetch(`${baseUrl}/api/v1/broker/onboarding/payment/verify`, reqInit),
    ]);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const j1 = (await r1.json()) as any;
    const j2 = (await r2.json()) as any;
    assert.equal(j1.success, true);
    assert.equal(j2.success, true);
    assert.equal(Boolean(j1.idempotent) !== Boolean(j2.idempotent), true);
    assert.equal(auditLogs.length, 1);
  } finally {
    server.close();
  }
});

test("ISS-03: two concurrent verify requests with different receipts return 200 for winner and 409 conflict for loser", async () => {
  resetState();
  const { server, baseUrl } = await startTestServer();
  const orderId = "order_test_123";

  try {
    const makeReq = (paymentId: string) =>
      originalFetch(`${baseUrl}/api/v1/broker/onboarding/payment/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-user-id": "partner-iss03",
          "x-user-role": "BUSINESS_PARTNER",
        },
        body: JSON.stringify({
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: signRazorpay(orderId, paymentId),
        }),
      });

    const [r1, r2] = await Promise.all([makeReq("pay_winner_A"), makeReq("pay_loser_B")]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    assert.equal(auditLogs.length, 1);
  } finally {
    server.close();
  }
});
