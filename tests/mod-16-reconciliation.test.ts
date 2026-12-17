import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-reconciliation-32chars";

const now = Date.now();
const staleDate = new Date(now - 36 * 3600 * 1000);
const recentDate = new Date(now - 30 * 60 * 1000);

const users: Record<string, any> = {
  "admin-1": {
    id: "admin-1",
    email: "admin@axivontech.in",
    name: "Admin User",
    role: "ADMIN",
    status: "ACTIVE",
    isActive: true,
    tokenVersion: 1,
    customRole: null,
    userRoles: [{ role: { name: "ADMIN", rolePermissions: [] } }],
  },
  "broker-1": {
    id: "broker-1",
    email: "broker@axivontech.in",
    name: "Broker User",
    role: "BROKER",
    status: "ACTIVE",
    isActive: true,
    tokenVersion: 1,
    customRole: null,
    userRoles: [{ role: { name: "BROKER", rolePermissions: [] } }],
  },
};

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async ({ where }: any) => users[where.id] ?? null,
  },
  userSession: {
    findFirst: async () => null,
    findUnique: async () => null,
  },
  paymentRequest: {
    findMany: async () => [
      {
        id: "pr-matched",
        projectId: "proj-1",
        partnerProjectId: null,
        label: "Milestone 1",
        amount: 25000,
        currency: "INR",
        status: "PAID",
        gateway: "RAZORPAY",
        gatewayLinkId: "plink_1",
        razorpayOrderId: "order_matched",
        gatewayPaymentId: "pay_matched",
        paymentMode: "ONLINE",
        paidAt: recentDate,
        expiresAt: null,
        createdAt: recentDate,
        updatedAt: recentDate,
        invoice: {
          id: "inv-1",
          invoiceNumber: "INV-2026-001",
          status: "PAID",
          paidAt: recentDate,
        },
      },
      {
        id: "pr-paid-no-receipt",
        projectId: "proj-2",
        partnerProjectId: null,
        label: "Milestone 2",
        amount: 15000,
        currency: "INR",
        status: "PAID",
        gateway: "RAZORPAY",
        gatewayLinkId: null,
        razorpayOrderId: "order_noreceipt",
        gatewayPaymentId: null,
        paymentMode: "ONLINE",
        paidAt: recentDate,
        expiresAt: null,
        createdAt: recentDate,
        updatedAt: recentDate,
        invoice: null,
      },
      {
        id: "pr-stale-webhook-mismatch",
        projectId: "proj-3",
        partnerProjectId: null,
        label: "Milestone 3",
        amount: 10000,
        currency: "INR",
        status: "PENDING",
        gateway: "RAZORPAY",
        gatewayLinkId: "plink_3",
        razorpayOrderId: "order_refunded_mismatch",
        gatewayPaymentId: null,
        paymentMode: "ONLINE",
        paidAt: null,
        expiresAt: null,
        createdAt: staleDate,
        updatedAt: staleDate,
        invoice: null,
      },
    ],
  },
  brokerProfile: {
    findMany: async () => [
      {
        id: "bp-matched",
        userId: "broker-1",
        onboardingFeeAmount: 499,
        onboardingFeePaidAt: recentDate,
        onboardingFeeOrderId: "order_bp_1",
        onboardingFeePaymentId: "pay_bp_1",
        onboardingRefundId: null,
        onboardingRefundStatus: "NONE",
        createdAt: recentDate,
        updatedAt: recentDate,
        user: { id: "broker-1", name: "Broker User", email: "broker@axivontech.in" },
      },
      {
        id: "bp-refund-missing-id",
        userId: "broker-2",
        onboardingFeeAmount: 499,
        onboardingFeePaidAt: recentDate,
        onboardingFeeOrderId: "order_bp_2",
        onboardingFeePaymentId: "pay_bp_2",
        onboardingRefundId: null,
        onboardingRefundStatus: "REFUNDED",
        createdAt: recentDate,
        updatedAt: recentDate,
        user: { id: "broker-2", name: "Broker Two", email: "broker2@axivontech.in" },
      },
    ],
  },
  auditLog: {
    findMany: async () => [
      {
        id: "aud-1",
        action: "PAYMENT_REQUEST_PAID",
        resource: "PaymentRequest",
        details: {
          paymentRequestId: "pr-matched",
          orderId: "order_matched",
          paymentId: "pay_matched",
          correlationId: "corr-pr-matched",
        },
        createdAt: recentDate,
      },
      {
        id: "aud-2",
        action: "PAYMENT_WEBHOOK_REFUNDED",
        resource: "PaymentRequest",
        details: {
          paymentRequestId: "pr-stale-webhook-mismatch",
          orderId: "order_refunded_mismatch",
          event: "refund.processed",
          correlationId: "corr-pr-mismatch",
        },
        createdAt: recentDate,
      },
      {
        id: "aud-3",
        action: "BROKER_ONBOARDING_FEE_PAID",
        resource: "BrokerProfile",
        details: {
          profileId: "bp-matched",
          orderId: "order_bp_1",
          paymentId: "pay_bp_1",
          correlationId: "corr-bp-matched",
        },
        createdAt: recentDate,
      },
    ],
  },
};

import { app } from "../src/app";
import { signSession } from "../src/lib/auth/session";

async function startServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Bind failed");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("MOD-16 / NFR-09: reconciliation endpoint flags mismatches, stale pending payments, and blocks non-admins", async () => {
  const { server, baseUrl } = await startServer();
  try {
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/analytics/reconciliation`, {
      headers: { "x-user-id": "broker-1", "x-user-role": "BROKER" },
    });
    assert.equal(forbiddenRes.status, 403);

    const res = await fetch(`${baseUrl}/api/v1/analytics/reconciliation?staleHours=24`, {
      headers: { "x-user-id": "admin-1", "x-user-role": "ADMIN" },
    });
    assert.equal(res.status, 200);
    const body: any = await res.json();
    assert.equal(body.success, true);

    const { summary, paymentRequests, brokerOnboardingFees } = body.data;
    assert.equal(summary.totalPaymentRequests, 3);
    assert.equal(summary.totalBrokerFees, 2);
    assert.equal(summary.matchedCount, 2);
    assert.equal(summary.mismatchCount, 3);
    assert.equal(summary.stalePendingCount, 1);

    const prMatched = paymentRequests.find((p: any) => p.id === "pr-matched");
    assert.deepEqual(prMatched.flags, []);
    assert.deepEqual(prMatched.correlationIds, ["corr-pr-matched"]);

    const prNoReceipt = paymentRequests.find((p: any) => p.id === "pr-paid-no-receipt");
    assert.ok(prNoReceipt.flags.includes("PAID_WITHOUT_RECEIPT"));
    assert.ok(prNoReceipt.flags.includes("MISSING_CORRELATION_ID"));

    const prMismatch = paymentRequests.find((p: any) => p.id === "pr-stale-webhook-mismatch");
    assert.ok(prMismatch.flags.includes("WEBHOOK_DB_MISMATCH"));
    assert.ok(prMismatch.flags.includes("STALE_PENDING_PAYMENT"));

    const bpMissingRefundId = brokerOnboardingFees.find((b: any) => b.id === "bp-refund-missing-id");
    assert.ok(bpMissingRefundId.flags.includes("REFUNDED_WITHOUT_ID"));
    assert.ok(bpMissingRefundId.flags.includes("MISSING_CORRELATION_ID"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
