import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

process.env.NODE_ENV = "test";
process.env.ALERT_WEBHOOK_URL = "https://alerts.example.test/webhook";
process.env.SENTRY_DSN = "https://publickey@sentry.example.test/42";

(globalThis as any).prismaGlobal = {
  $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
    fn({
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join(" ");
        if (sql.includes("pg_try_advisory_xact_lock")) {
          return [{ acquired: true }];
        }
        // Empty rows simulates an active RateLimitBucket cooldown -> overlap skip!
        return [];
      },
    }),
};

import {
  getCurrentCorrelationId,
  logStructured,
  requestLoggerMiddleware,
} from "../src/lib/observability";
import { runWithScheduledIdempotency } from "../src/lib/jobs/scheduled-lock";

test("Observability: correlationId propagates through requestLoggerMiddleware and overlap alerts fire to webhook & Sentry", async () => {
  const capturedRequests: Array<{ url: string; body: string }> = [];
  const capturedWarns: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;

  console.warn = (msg?: unknown, ...rest: unknown[]) => {
    capturedWarns.push([msg, ...rest].map(String).join(" "));
  };

  try {
    // 1. Verify correlationId propagates via requestLoggerMiddleware + AsyncLocalStorage
    const testApp = express();
    testApp.use(requestLoggerMiddleware);
    testApp.get("/ping", (_req, res) => {
      logStructured("warn", "observability.correlation_probe", { step: "inside-handler" });
      res.json({ correlationId: getCurrentCorrelationId() });
    });

    const server = http.createServer(testApp);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Bind failed");

    try {
      const res = await originalFetch(`http://127.0.0.1:${addr.port}/ping`, {
        headers: { "x-correlation-id": "corr-trace-98765" },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-request-id"), "corr-trace-98765");
      const json: any = await res.json();
      assert.equal(json.correlationId, "corr-trace-98765");

      const probeLine = capturedWarns.find((line) =>
        line.includes("observability.correlation_probe"),
      );
      assert.ok(probeLine, "Expected structured log line with correlation_probe");
      const parsedProbe = JSON.parse(probeLine);
      assert.equal(parsedProbe.correlationId, "corr-trace-98765");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // 2. Verify RSK-10 overlap triggers structured warning + webhook & Sentry alert
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      capturedRequests.push({ url, body: String(init?.body || "") });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const outcome = await runWithScheduledIdempotency(
      "close-attendance",
      "http_cron",
      async () => "should-not-run",
    );

    assert.equal(outcome.executed, false);
    assert.equal(outcome.reason, "OVERLAP_IDEMPOTENT_SKIP");

    // Allow microtasks/promises inside queueErrorAlert to flush
    await new Promise((resolve) => setTimeout(resolve, 30));

    const overlapWarn = capturedWarns.find((line) =>
      line.includes("scheduler.overlap_detected"),
    );
    assert.ok(overlapWarn, "Expected scheduler.overlap_detected structured warning");
    const parsedWarn = JSON.parse(overlapWarn);
    assert.equal(parsedWarn.jobKey, "close-attendance");
    assert.equal(parsedWarn.source, "http_cron");
    assert.equal(parsedWarn.primaryOwner, "worker_scheduled");

    const webhookCall = capturedRequests.find((r) =>
      r.url.includes("alerts.example.test/webhook"),
    );
    assert.ok(webhookCall, "Expected alert webhook POST on overlap");
    assert.ok(webhookCall.body.includes("Scheduled Job Overlap Detected"));

    const sentryCall = capturedRequests.find((r) =>
      r.url.includes("sentry.example.test/api/42/envelope/"),
    );
    assert.ok(sentryCall, "Expected Sentry envelope POST on overlap");
    assert.ok(sentryCall.body.includes("SchedulerOverlapAlert"));
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});
