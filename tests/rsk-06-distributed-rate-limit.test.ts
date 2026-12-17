import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";

// Simulate a shared DB bucket across independent Worker isolates / in-memory maps
const sharedBuckets = new Map<string, { count: number; windowStart: Date; expiresAt: Date }>();

(globalThis as any).prismaGlobal = {
  $queryRaw: async (_strings: TemplateStringsArray, key: string, now: Date, expiresAt: Date) => {
    const existing = sharedBuckets.get(key);
    if (!existing || existing.expiresAt <= now) {
      const row = { count: 1, windowStart: now, expiresAt };
      sharedBuckets.set(key, row);
      return [row];
    }
    existing.count += 1;
    return [existing];
  },
  $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
    fn({
      $queryRaw: async () => [{ "?column?": 1 }],
      businessPartnerApplication: {
        findFirst: async () => ({ id: "existing-app", status: "SUBMITTED" }),
      },
    }),
};

import { app } from "../src/app";
import { checkDistributedRateLimit } from "../src/lib/rate-limit";

async function startTestServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("RSK-06: shared DB rate limiter enforces quota across isolates and blocks excess public requests", async () => {
  sharedBuckets.clear();

  // Direct check uses shared DB store
  for (let i = 1; i <= 3; i++) {
    const r = await checkDistributedRateLimit("test_key:1.2.3.4", {
      windowMs: 60_000,
      maxRequests: 3,
    });
    assert.equal(r.store, "db");
    assert.equal(r.limited, false);
    assert.equal(r.remaining, 3 - i);
  }
  const over = await checkDistributedRateLimit("test_key:1.2.3.4", {
    windowMs: 60_000,
    maxRequests: 3,
  });
  assert.equal(over.store, "db");
  assert.equal(over.limited, true);

  // HTTP public endpoint (business-partner/applications, limit 5 per 15 min) enforces 429 on 6th request
  const { server, baseUrl } = await startTestServer();
  const appPayload = {
    fullName: "Test User",
    email: "dup@example.com",
    phone: "+919999999999",
    country: "India",
    city: "Delhi",
    occupation: "Consultant",
    education10th: { board: "CBSE", percentage: "90" },
  };
  try {
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${baseUrl}/api/v1/public/business-partner/applications`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "203.0.113.55",
        },
        body: JSON.stringify(appPayload),
      });
      assert.equal(res.status, 409); // Passes rate limit, hits duplicate check
    }

    const blocked = await fetch(`${baseUrl}/api/v1/public/business-partner/applications`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": "203.0.113.55",
      },
      body: JSON.stringify(appPayload),
    });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"));
  } finally {
    server.close();
  }
});

test("shared quota errors fail closed", async () => {
  const store = (globalThis as any).prismaGlobal;
  const query = store.$queryRaw;
  store.$queryRaw = async () => { throw new Error("fixture outage"); };
  try {
    await assert.rejects(checkDistributedRateLimit("fixture", { windowMs: 1000, maxRequests: 3 }),
      { code: "QUOTA_UNAVAILABLE", statusCode: 503 });
  } finally { store.$queryRaw = query; }
});
