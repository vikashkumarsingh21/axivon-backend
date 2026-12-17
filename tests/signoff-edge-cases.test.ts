import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

process.env.NODE_ENV = "test";

const defaultStub = {
  findMany: async () => [],
  findUnique: async () => null,
  findFirst: async () => null,
  count: async () => 0,
  groupBy: async () => [],
  aggregate: async () => ({ _sum: { amount: 0 }, _count: 0 }),
};

const expiredTokenUser = {
  id: "edge-user-1",
  email: "edge@axivontech.in",
  name: "Edge User",
  status: "ACTIVE",
  activationToken: `pwd_reset:${crypto.createHash("sha256").update("a".repeat(64)).digest("hex")}:${Date.now() - 60_000}`,
};

(globalThis as any).prismaGlobal = new Proxy(
  {
    user: {
      findFirst: async ({ where }: any) => {
        const tok = where?.activationToken?.startsWith || where?.activationToken?.contains;
        if (tok && expiredTokenUser.activationToken.includes(tok)) {
          return { ...expiredTokenUser };
        }
        return null;
      },
      findUnique: async () => null,
      count: async () => 0,
    },
    paymentRequest: {
      ...defaultStub,
      findUnique: async ({ where }: any) => {
        if (where.token === "used-pay-token") {
          return {
            id: "pr-used",
            token: "used-pay-token",
            amount: 1000,
            currency: "INR",
            status: "PAID",
            paidAt: new Date(),
            project: null,
            partnerProject: null,
          };
        }
        return null;
      },
    },
  } as Record<string, any>,
  {
    get(target, prop: string) {
      return prop in target ? target[prop] : defaultStub;
    },
  },
);

import { app } from "../src/app";

test("Sign-Off Edge Cases: expired session, expired/consumed tokens, paid payment link, malformed JSON, empty state", async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Expired / forged Bearer JWT session -> 401
    const expiredSessRes = await fetch(`${baseUrl}/api/v1/intern/certificates`, {
      headers: { Authorization: "Bearer invalid.expired.jwt" },
    });
    assert.equal(expiredSessRes.status, 401);

    // 2. Expired password reset token -> validate returns valid:false EXPIRED; POST returns 400
    const rawExpired = "a".repeat(64);
    const valExpired = await fetch(`${baseUrl}/api/v1/auth/reset-password/validate?token=${rawExpired}`);
    assert.equal(valExpired.status, 200);
    const valJson = (await valExpired.json()) as any;
    assert.equal(valJson.valid, false);
    assert.equal(valJson.reason, "EXPIRED");

    const postExpired = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: rawExpired,
        newPassword: "NewStrongPassword@123",
        confirmPassword: "NewStrongPassword@123",
      }),
    });
    assert.equal(postExpired.status, 400);

    // 3. Already-consumed / unknown password reset token -> 400
    const postUnknown = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: "b".repeat(64),
        newPassword: "NewStrongPassword@123",
        confirmPassword: "NewStrongPassword@123",
      }),
    });
    assert.equal(postUnknown.status, 400);

    // 4. Already-paid payment link cannot create a new checkout order
    const usedPayRes = await fetch(`${baseUrl}/api/v1/public/pay/used-pay-token/create-order`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.ok(usedPayRes.status >= 400 && usedPayRes.status < 500, `Expected 4xx for already-paid link, got ${usedPayRes.status}`);

    // 5. Malformed JSON payload -> 400 (never bare 500)
    const malformedRes = await fetch(`${baseUrl}/api/v1/public/leads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    assert.equal(malformedRes.status, 400);

    // 6. Empty / zero state on admin dashboard summary -> 200 with zeroed counters
    const emptyAdminRes = await fetch(`${baseUrl}/api/v1/admin/dashboard/summary`, {
      headers: { "x-user-id": "user-admin", "x-user-role": "ADMIN" },
    });
    assert.equal(emptyAdminRes.status, 200);
    const emptyAdminJson = (await emptyAdminRes.json()) as any;
    assert.equal(emptyAdminJson.data.leads.total, 0);
    assert.equal(emptyAdminJson.data.partnerOnboardingSummary.totalPartners, 0);
  } finally {
    server.close();
  }
});
