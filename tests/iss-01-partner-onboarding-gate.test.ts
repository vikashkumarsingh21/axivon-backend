import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";

type Stage = "PASSWORD" | "KYC" | "PAYMENT" | "WELCOME_POPUP" | "COMPLETED";

let currentStage: Stage = "PASSWORD";

function makeStageState() {
  const now = new Date();
  const baseUser = {
    id: "partner-user-1",
    email: "partner@example.com",
    name: "Test Partner",
    phone: "+919999999999",
    role: "BUSINESS_PARTNER",
    status: "ACTIVE",
    mustChangePassword: currentStage === "PASSWORD",
    avatarUrl: null,
    address: null,
    createdAt: now,
  };
  const baseProfile = {
    id: "broker-profile-1",
    userId: "partner-user-1",
    referralCode: "AX-TEST01",
    partnerId: "PT-TEST01",
    kycStatus: currentStage === "KYC" ? "PENDING" : "VERIFIED",
    passwordChangedAt: currentStage === "PASSWORD" ? null : now,
    kycSubmittedAt: currentStage === "PASSWORD" || currentStage === "KYC" ? null : now,
    aadhaarImageUrl: currentStage === "PASSWORD" || currentStage === "KYC" ? null : "/api/v1/vault/aadhaar.png",
    agreementAcceptedAt: currentStage === "PASSWORD" || currentStage === "KYC" ? null : now,
    onboardingFeePaidAt:
      currentStage === "PASSWORD" || currentStage === "KYC" || currentStage === "PAYMENT" ? null : now,
    welcomePopupDismissedAt: currentStage === "COMPLETED" ? now : null,
  };
  return { baseUser, baseProfile };
}

// Install mock Prisma client on globalThis before importing app
const defaultModelStub = {
  findMany: async () => [],
  findUnique: async () => null,
  findFirst: async () => null,
  count: async () => 0,
  aggregate: async () => ({ _sum: { amount: 0 }, _count: 0 }),
};

(globalThis as any).prismaGlobal = new Proxy(
  {
    user: {
      findUnique: async () => {
        const { baseUser, baseProfile } = makeStageState();
        return { ...baseUser, brokerProfile: baseProfile };
      },
    },
    brokerProfile: {
      upsert: async () => makeStageState().baseProfile,
      findUnique: async () => {
        const { baseUser, baseProfile } = makeStageState();
        return { ...baseProfile, user: baseUser };
      },
    },
  } as Record<string, any>,
  {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return defaultModelStub;
    },
  },
);

import { app } from "../src/app";

async function startTestServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind test server");
  }
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
  };
}

// Exercise the mounted router registrations, including new operations as they are added.
import { brokerRouter } from "../src/routes/v1/broker.routes";
import { portalRouter } from "../src/routes/v1/portal.routes";
import { v1Router } from "../src/routes/v1";
import { guardPartnerOnboarding } from "../src/lib/partners/onboarding";

const exempt = new Set([
  "GET /profile", "GET /onboarding/status", "POST /onboarding/password",
  "POST /onboarding/kyc", "POST /onboarding/payment/order",
  "POST /onboarding/payment/verify", "POST /onboarding/welcome-dismiss",
]);
const operations: Array<{ method: string; path: string }> = [];
for (const router of [portalRouter, brokerRouter]) {
  for (const { route } of router.stack) {
    if (!route) continue;
    for (const pattern of [route.path].flat()) {
      if (router === portalRouter && !pattern.startsWith("/broker/")) continue;
      const relative = router === portalRouter ? pattern.slice("/broker".length) : pattern;
      for (const verb of Object.keys(route.methods)) {
        const method = verb.toUpperCase();
        if (!exempt.has(method + " " + relative)) {
          operations.push({ method, path: "/api/v1/broker" + relative.replace(/:\w+/g, "fixture") });
        }
      }
    }
  }
}
assert.ok(operations.length >= 40, "Expected both dedicated and portal broker operations");

test("ISS-01: every operational broker route is blocked across PASSWORD, KYC, PAYMENT, WELCOME_POPUP until COMPLETED", async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const blockedStages: Stage[] = ["PASSWORD", "KYC", "PAYMENT", "WELCOME_POPUP"];

    for (const stage of blockedStages) {
      currentStage = stage;

      // Operational routes must be blocked with 403 ONBOARDING_INCOMPLETE
      for (const route of operations) {
        const res = await fetch(`${baseUrl}${route.path}`, {
          method: route.method,
          headers: {
            "Content-Type": "application/json",
            "x-user-id": "partner-user-1",
            "x-user-role": "BUSINESS_PARTNER",
          },
          body: ["GET", "HEAD"].includes(route.method) ? undefined : "{}",
        });
        const json = (await res.json()) as any;
        assert.equal(
          res.status,
          403,
          `Expected 403 at stage ${stage} for ${route.method} ${route.path}, got ${res.status}`,
        );
        assert.equal(json.code, "ONBOARDING_INCOMPLETE");
        assert.equal(json.currentStep, stage);
      }

      // Onboarding exception GET /onboarding/status must NOT be blocked by the onboarding gate
      const statusRes = await fetch(`${baseUrl}/api/v1/broker/onboarding/status`, {
        headers: {
          "x-user-id": "partner-user-1",
          "x-user-role": "BUSINESS_PARTNER",
        },
      });
      assert.notEqual(
        statusRes.status,
        403,
        `Onboarding status should be allowed during ${stage}`,
      );
    }

    // Once COMPLETED, operational routes pass the onboarding gate
    currentStage = "COMPLETED";
    const draftsRes = await fetch(`${baseUrl}/api/v1/broker/drafts`, {
      headers: {
        "x-user-id": "partner-user-1",
        "x-user-role": "BUSINESS_PARTNER",
      },
    });
    assert.equal(draftsRes.status, 200);

    const dashRes = await fetch(`${baseUrl}/api/v1/broker/dashboard`, {
      headers: {
        "x-user-id": "partner-user-1",
        "x-user-role": "BUSINESS_PARTNER",
      },
    });
    assert.equal(dashRes.status, 200);

    // Probe the real common mount without running each downstream financial or write handler.
    const guardIndex = v1Router.stack.findIndex(layer => layer.handle === guardPartnerOnboarding);
    assert.ok(guardIndex >= 0);
    v1Router.use("/broker", (_req, res) => { res.sendStatus(204); });
    const probe = v1Router.stack.pop()!;
    v1Router.stack.splice(guardIndex + 1, 0, probe);
    try {
      for (const { method, path } of operations) {
        const response = await fetch(baseUrl + path, { method, headers: {
          "x-user-id": "partner-user-1", "x-user-role": "BUSINESS_PARTNER",
        } });
        assert.equal(response.status, 204, method + " " + path);
      }
    } finally { v1Router.stack.splice(v1Router.stack.indexOf(probe), 1); }
  } finally {
    server.close();
  }
});
