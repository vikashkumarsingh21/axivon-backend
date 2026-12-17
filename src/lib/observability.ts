import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Request, Response, NextFunction } from "express";
import { redactSensitiveMessage } from "./errors/server";
import { registerBackgroundTask } from "./db";

const correlationStorage = new AsyncLocalStorage<{ requestId: string }>();

export function getCurrentCorrelationId(): string | undefined {
  return correlationStorage.getStore()?.requestId;
}

export type LogLevel = "info" | "warn" | "error" | "debug";

const SENSITIVE_KEYS = new Set([
  "password",
  "passwordhash",
  "newpassword",
  "currentpassword",
  "secret",
  "token",
  "accesstoken",
  "refreshtoken",
  "authorization",
  "cookie",
  "axivon_session",
  "apikey",
  "database_url",
  "direct_url",
  "private_key",
  "creditcard",
  "accountnumber",
  "ifsccode",
  "upiid",
  "payoutdetails",
  "payoutsnapshot",
  "aadhaar",
  "aadhaarnumber",
  "aadhaarimageurl",
  "data_encryption_key",
  "razorpay_signature",
  "x-razorpay-signature",
]);

function redactLogPath(path: string): string {
  return path.split("?", 1)[0].replace(/(\/(?:pay|contract-review|contracts)\/)[^/]+/i, "$1[REDACTED]");
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined || depth > 5) return value;
  if (typeof value === "string") return redactSensitiveMessage(value);
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeLogValue(item, depth + 1));

  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      clean[k] = "[REDACTED]";
    } else if (k === "path" && typeof v === "string") {
      clean[k] = redactLogPath(v);
    } else {
      clean[k] = sanitizeLogValue(v, depth + 1);
    }
  }
  return clean;
}

export function logStructured(
  level: LogLevel,
  event: string,
  data: Record<string, unknown> = {}
): void {
  const correlationId = getCurrentCorrelationId();
  const entry = {
    timestamp: new Date().toISOString(),
    severity: level.toUpperCase(),
    service: "axivon-backend",
    environment: process.env.NODE_ENV || "development",
    ...(correlationId ? { correlationId } : {}),
    event,
    ...(sanitizeLogValue(data) as Record<string, unknown>),
  };

  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else if (level === "debug") {
    if (process.env.NODE_ENV === "development" || process.env.DEBUG === "true") {
      console.debug(line);
    }
  } else {
    console.log(line);
  }
}

export interface ErrorAlertContext {
  title: string;
  requestId?: string;
  method?: string;
  path?: string;
  statusCode?: number;
  errorName?: string;
  message: string;
}

/**
 * Sends a non-blocking alert to `ERROR_ALERT_WEBHOOK_URL` (Slack/Discord/custom JSON webhook).
 * Safe no-op when `ERROR_ALERT_WEBHOOK_URL` is not configured.
 */
export async function sendErrorAlert(ctx: ErrorAlertContext): Promise<void> {
  const webhookUrl =
    process.env.ALERT_WEBHOOK_URL?.trim() ||
    process.env.ERROR_ALERT_WEBHOOK_URL?.trim();
  if (!webhookUrl) return;

  const safeMessage = redactSensitiveMessage(ctx.message).slice(0, 500);
  const safePath = ctx.path ? redactLogPath(ctx.path) : undefined;
  const text = `[axivon-backend:${process.env.NODE_ENV || "development"}] ${ctx.title} | ${ctx.method || ""} ${safePath || ""} (${ctx.statusCode || 500}) | reqId=${ctx.requestId || "n/a"} | ${ctx.errorName || "Error"}: ${safeMessage}`;

  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        content: text,
        service: "axivon-backend",
        environment: process.env.NODE_ENV || "development",
        requestId: ctx.requestId,
        method: ctx.method,
        path: safePath,
        statusCode: ctx.statusCode || 500,
        errorName: ctx.errorName,
        message: safeMessage,
        timestamp: new Date().toISOString(),
      }),
      signal:
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(3000)
          : undefined,
    });
  } catch {
    // Never throw from alerting hook
  }
}

async function sendToSentry(ctx: ErrorAlertContext): Promise<void> {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) return;
  try {
    const parsed = new URL(dsn);
    const projectId = parsed.pathname.replace(/^\/+/, "");
    const publicKey = parsed.username;
    if (!projectId || !publicKey) return;

    const envelopeUrl = `${parsed.protocol}//${parsed.host}/api/${projectId}/envelope/`;
    const eventId = crypto.randomUUID().replace(/-/g, "");
    const header = JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn });
    const itemHeader = JSON.stringify({ type: "event" });
    const payload = JSON.stringify({
      event_id: eventId,
      platform: "javascript",
      level: (ctx.statusCode || 500) >= 500 ? "error" : "warning",
      environment: process.env.NODE_ENV || "development",
      tags: { service: "axivon-backend", correlationId: ctx.requestId || getCurrentCorrelationId() || "n/a" },
      exception: {
        values: [{ type: ctx.errorName || "Error", value: redactSensitiveMessage(ctx.message).slice(0, 500) }],
      },
      request: { method: ctx.method, url: ctx.path ? redactLogPath(ctx.path) : undefined },
    });

    await fetch(envelopeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${publicKey}, sentry_client=axivon-worker/1.0`,
      },
      body: `${header}\n${itemHeader}\n${payload}`,
      signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(3000) : undefined,
    });
  } catch {
    // Never throw from Sentry hook
  }
}

export function queueErrorAlert(ctx: ErrorAlertContext): void {
  const hasWebhook = Boolean(
    process.env.ALERT_WEBHOOK_URL?.trim() ||
    process.env.ERROR_ALERT_WEBHOOK_URL?.trim()
  );
  const hasSentry = Boolean(process.env.SENTRY_DSN?.trim());
  if (!hasWebhook && !hasSentry) {
    return;
  }
  if (hasWebhook) registerBackgroundTask(sendErrorAlert(ctx));
  if (hasSentry) registerBackgroundTask(sendToSentry(ctx));
}

export function requestLoggerMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const headerReqId =
    req.headers["x-correlation-id"] ||
    req.headers["x-request-id"] ||
    req.headers["cf-ray"];
  const requestId =
    typeof headerReqId === "string" && headerReqId.trim()
      ? headerReqId.trim()
      : crypto.randomUUID();

  (req as Request & { requestId?: string }).requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  const startedAt = Date.now();
  res.on("finish", () => {
    const durationMs = Date.now() - startedAt;
    const statusCode = res.statusCode;

    // Skip noisy 200 health probes unless DEBUG=true
    if (req.path === "/health" && statusCode === 200 && process.env.DEBUG !== "true") {
      return;
    }

    const level: LogLevel =
      statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info";

    logStructured(level, "http.request", {
      requestId,
      correlationId: requestId,
      method: req.method,
      path: req.originalUrl.split("?")[0].replace(/(\/contract-review\/|\/contracts\/)[^/]+/, "$1[redacted]"),
      status: statusCode,
      statusCode,
      durationMs,
    });
  });

  correlationStorage.run({ requestId }, () => next());
}
