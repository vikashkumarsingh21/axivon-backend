import { Pool, neonConfig } from "@neondatabase/serverless";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient as WorkerPrismaClient } from "@prisma/client/wasm";
import { app } from "./app";
import { registerPrismaClientFactory, runWithRequestDb } from "./lib/db";
import { dispatchToExpress } from "./lib/worker-adapter";
import { logStructured, sendErrorAlert } from "./lib/observability";
import { runWithVaultBucket } from "./lib/storage/vault";

import regularFont from "./lib/intern/fonts/NotoSans-Regular.ttf";
import boldFont from "./lib/intern/fonts/NotoSans-Bold.ttf";
import devanagariFont from "./lib/intern/fonts/NotoSansDevanagari-Regular.ttf";
import logo from "./lib/pdf/assets/logo.png";
import seal from "./lib/pdf/assets/seal.jpg";
import signature from "./lib/pdf/assets/signature.jpg";
import { registerMarks, registerOfferFonts } from "./lib/pdf/paper";

registerOfferFonts(regularFont, boldFont, devanagariFont);
registerMarks(logo, seal, signature);

export interface Env {
  NODE_ENV?: string;
  API_DOCS?: Fetcher;
  DATABASE_URL?: string;
  SESSION_SECRET?: string;
  JWT_ACCESS_SECRET?: string;
  JWT_REFRESH_SECRET?: string;
  CRON_SECRET?: string;
  INTERNAL_API_SECRET?: string;

  // Cloudflare R2 Credentials & Configuration
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  R2_PUBLIC_URL?: string;
  STORAGE_BUCKET?: R2Bucket | string;
  AXIVON_VAULT?: R2Bucket;
  STORAGE_PROVIDER?: string;

  // Firebase Cloud Messaging (FCM HTTP v1)
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_CLIENT_EMAIL?: string;
  FIREBASE_PRIVATE_KEY?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;

  // Google Play Integrity
  PLAY_INTEGRITY_PACKAGE_NAME?: string;

  // Domain & CORS
  FRONTEND_URL?: string;
  ALLOWED_ORIGINS?: string;
  CORS_ORIGINS?: string;
  COOKIE_DOMAIN?: string;
  API_BASE_URL?: string;

  [key: string]: any;
}

if (!neonConfig.webSocketConstructor && typeof globalThis.WebSocket !== "undefined") {
  neonConfig.webSocketConstructor = globalThis.WebSocket;
}
neonConfig.poolQueryViaFetch = true;

registerPrismaClientFactory((databaseUrl: string) => {
  const pool = new Pool({ connectionString: databaseUrl });
  const adapter = new PrismaNeon(pool);
  const client = new WorkerPrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

  return {
    client: client as any,
    close: async () => {
      await client.$disconnect().catch(() => {});
      await pool.end().catch(() => {});
    },
  };
});

/**
 * Injects Cloudflare Worker environment variables and secrets directly into `process.env`.
 */
function syncWorkerEnvironment(env: Env) {
  if (!env || typeof env !== "object") return;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") {
      process.env[key] = value;
    }
  }
}

export default {
  /**
   * Primary Cloudflare Worker HTTP Fetch Handler.
   * Dispatches incoming standard Request objects through the full Express routing and middleware pipeline.
   */
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);
    if (
      env.API_DOCS &&
      url.pathname === "/api/v1/openapi.json" &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      const assetUrl = new URL("/openapi.json", url);
      const response = await env.API_DOCS.fetch(new Request(assetUrl, request));
      const headers = new Headers(response.headers);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Access-Control-Allow-Origin", "*");
      return new Response(response.body, { status: response.status, headers });
    }

    syncWorkerEnvironment(env);
    try {
      return await runWithVaultBucket(env.AXIVON_VAULT, () =>
        runWithRequestDb(ctx, () => dispatchToExpress(app, request))
      );
    } catch (err: any) {
      const message = err instanceof Error ? err.message : String(err);
      const errorName = err instanceof Error ? err.name : "WorkerError";
      logStructured("error", "worker.unhandled_exception", {
        method: request.method,
        path: url.pathname,
        errorName,
        message,
      });
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(
          sendErrorAlert({
            title: "Worker Unhandled Exception",
            method: request.method,
            path: url.pathname,
            statusCode: 500,
            errorName,
            message,
          })
        );
      }
      return new Response(
        JSON.stringify({
          ok: false,
          success: false,
          code: "WORKER_ERROR",
          message: "Internal server error",
          error: "Internal server error",
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }
  },

  /**
   * Cloudflare Workers Scheduled Cron Handler.
   */
  async scheduled(
    event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    syncWorkerEnvironment(env);
    const cronExpression = event.cron;
    const now = new Date(event.scheduledTime || Date.now());

    console.log(
      `[Scheduled Cron] Triggered: cron="${cronExpression}", scheduledTime="${now.toISOString()}"`
    );

    if (cronExpression === "*/5 * * * *") {
      await runWithVaultBucket(env.AXIVON_VAULT, () => runWithRequestDb(ctx, async () => {
        const { JobRunner } = await import("./lib/jobs/runner");
        const results = await JobRunner.processPending(true);
        const pending = results.filter(job => job.status !== "COMPLETED").length;
        if (pending) console.warn("[Mail] Unsuccessful scheduled deliveries", pending);
      }));
      return;
    }

    await runWithRequestDb(ctx, async () => {
      try {
        const { closeStaleAttendance } = await import("./lib/attendance/stale-attendance");
        const {
          runAttendanceReminders,
          runWorkReportReminders,
          runTaskDeadlineReminders,
          runPendingApprovalReminders,
        } = await import("./lib/notifications/reminders");
        const { runWithScheduledIdempotency } = await import("./lib/jobs/scheduled-lock");

        const results = await Promise.allSettled([
          runWithScheduledIdempotency("close-attendance", "worker_scheduled", () =>
            closeStaleAttendance(now, { dryRun: false })
          ),
          runWithScheduledIdempotency("reminders", "worker_scheduled", () =>
            Promise.allSettled([
              runAttendanceReminders({ now, dryRun: false }),
              runWorkReportReminders({ now, dryRun: false }),
              runTaskDeadlineReminders({ now, dryRun: false }),
              runPendingApprovalReminders({ now, dryRun: false }),
            ])
          ),
        ]);

        const failedCount = results.filter((r) => r.status === "rejected").length;
        if (failedCount > 0) {
          console.warn(
            `[Scheduled Cron] Completed with ${failedCount} warning(s):`,
            results
              .filter((r): r is PromiseRejectedResult => r.status === "rejected")
              .map((r) => r.reason?.message || r.reason)
          );
        } else {
          console.log(`[Scheduled Cron] Successfully executed all scheduled tasks.`);
        }
      } catch (err: any) {
        console.error("[Scheduled Cron] Critical unhandled error in cron runner:", err);
      }
    });
  },
};
