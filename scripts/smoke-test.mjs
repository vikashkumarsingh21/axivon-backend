#!/usr/bin/env node
/**
 * Axivon Backend Automated Smoke Test Suite
 * Verifies health probes, CORS headers, unauthenticated 401 gates, and key public endpoints.
 *
 * Usage:
 *   npm run test:smoke
 *   SMOKE_BASE_URL=https://api.axivontech.in npm run test:smoke
 */

const BASE_URL = (process.env.SMOKE_BASE_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const ORIGIN = process.env.SMOKE_ORIGIN || "https://axivontech.in";

const results = [];

async function check(name, fn) {
  const start = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - start });
    console.log(`PASS  ${name} (${Date.now() - start}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - start, error: err?.message || String(err) });
    console.error(`FAIL  ${name}: ${err?.message || err}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  console.log(`Running Axivon smoke tests against ${BASE_URL}\n`);

  await check("GET /health returns 200 ok", async () => {
    const res = await fetch(`${BASE_URL}/health`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    const body = await res.json();
    assert(body.status === "ok", `Expected status=ok, got ${body.status}`);
  });

  await check("OPTIONS /api/v1/public/legal/policies returns CORS headers", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/public/legal/policies`, {
      method: "OPTIONS",
      headers: {
        Origin: ORIGIN,
        "Access-Control-Request-Method": "GET",
      },
    });
    assert(res.status === 204 || res.status === 200, `Expected 200/204, got ${res.status}`);
    const allowOrigin = res.headers.get("access-control-allow-origin");
    assert(allowOrigin === ORIGIN, `Expected Access-Control-Allow-Origin=${ORIGIN}, got ${allowOrigin}`);
  });

  await check("GET /api/v1/openapi.json returns 200", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/openapi.json`);
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    const spec = await res.json();
    assert(/^3\./.test(spec.openapi), "Expected a valid OpenAPI 3 document");
  });

  await check("Unapproved origins receive 403 without CORS access", async () => {
    const res = await fetch(`${BASE_URL}/health`, { headers: { Origin: "https://example.invalid" } });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
    assert(!res.headers.has("access-control-allow-origin"), "Unexpected CORS access header");
  });

  await check("Invalid blog pagination returns a non-cacheable 400", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/public/blog?page=invalid`);
    assert(res.status === 400, `Expected 400, got ${res.status}`);
    assert(res.headers.get("cache-control")?.includes("no-store"), "Expected a no-store response");
  });

  const protectedPaths = [
    "/api/v1/manager/dashboard",
    "/api/v1/analytics/overview",
    "/api/v1/executive/dashboard/summary",
    "/api/v1/automations",
    "/api/v1/project-library",
    "/api/v1/preferences",
    "/api/v1/reminders",
    "/api/v1/search",
    "/api/v1/admin/partner-contracts",
    "/api/v1/broker/contracts",
    "/api/v1/admin/dashboard/summary",
    "/api/v1/broker/profile",
    "/api/v1/client/dashboard",
    "/api/v1/notifications/unread-count",
    "/api/v1/vault/object?key=kyc/aadhaar/test/file.png",
    "/api/v1/activity?entityType=LEAD&entityId=test",
    "/api/v1/public/contracts/smoke-test/pdf",
    "/api/v1/public/invoices/smoke-test/pdf",
  ];

  for (const path of protectedPaths) {
    await check(`Unauthenticated GET ${path} returns 401`, async () => {
      const res = await fetch(`${BASE_URL}${path}`);
      assert(res.status === 401, `Expected 401, got ${res.status}`);
    });
  }

  await check("Production checkout refuses sandbox settlement before looking up a payment", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/public/pay/smoke-test/simulate-success`, { method: "POST" });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
  });

  await check("POST /api/v1/webhooks/razorpay rejects invalid signature with 401", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/webhooks/razorpay`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": "invalid-signature",
      },
      body: JSON.stringify({ event: "payment.captured" }),
    });
    assert(res.status === 401, `Expected 401, got ${res.status}`);
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed.`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Smoke test runner crashed:", err);
  process.exit(1);
});
