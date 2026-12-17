import { ApiError } from "./api-error";
import { RATE_LIMIT_CONFIG } from "../config/runtime";
import { db } from "./db";

/**
 * In-memory sliding window rate limiter helper for production security
 */
export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
}

interface RateLimitRecord {
  timestamps: number[];
}

const rateLimitStore = new Map<string, RateLimitRecord>();

let lastCleanup = Date.now();
const CLEANUP_INTERVAL_MS = RATE_LIMIT_CONFIG.CLEANUP_INTERVAL_MS;
const MAX_RATE_LIMIT_KEYS = RATE_LIMIT_CONFIG.MAX_STORE_KEYS;

/**
 * Lazy garbage collection for stale keys (safe for Cloudflare Workers global scope)
 */
export function cleanupRateLimitStore(now = Date.now()): void {
  lastCleanup = now;
  for (const [key, record] of rateLimitStore.entries()) {
    record.timestamps = record.timestamps.filter((t) => now - t < 3600000);
    if (record.timestamps.length === 0) {
      rateLimitStore.delete(key);
    }
  }
}

export function isRateLimited(key: string, options: RateLimitOptions): { limited: boolean; remaining: number; resetMs: number } {
  const now = Date.now();
  if (now - lastCleanup > CLEANUP_INTERVAL_MS) {
    cleanupRateLimitStore(now);
  }
  const { windowMs, maxRequests } = options;

  let record = rateLimitStore.get(key);
  if (!record) {
    if (rateLimitStore.size >= MAX_RATE_LIMIT_KEYS) {
      const oldestKey = rateLimitStore.keys().next().value;
      if (oldestKey !== undefined) rateLimitStore.delete(oldestKey);
    }
    record = { timestamps: [] };
    rateLimitStore.set(key, record);
  }

  // Filter timestamps within the current sliding window
  record.timestamps = record.timestamps.filter((t) => now - t < windowMs);

  if (record.timestamps.length >= maxRequests) {
    const oldestTimestamp = record.timestamps[0];
    const resetMs = Math.max(0, windowMs - (now - oldestTimestamp));
    return {
      limited: true,
      remaining: 0,
      resetMs,
    };
  }

  record.timestamps.push(now);
  const remaining = Math.max(0, maxRequests - record.timestamps.length);

  return {
    limited: false,
    remaining,
    resetMs: windowMs,
  };
}

/**
 * Shared/distributed rate limiter backed by PostgreSQL `RateLimitBucket` so
 * independent Cloudflare Worker isolates and Node processes enforce a single quota.
 * Unavailability of the shared store pauses high-risk operations.
 */
export async function checkDistributedRateLimit(
  key: string,
  options: RateLimitOptions,
): Promise<{ limited: boolean; remaining: number; resetMs: number; store: "db" | "memory" }> {
  const { windowMs, maxRequests } = options;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + windowMs);

  if (process.env.NODE_ENV === "test" && typeof db.$queryRaw !== "function") {
    return { ...isRateLimited(key, options), store: "memory" };
  }
  try {
    if (typeof db.$queryRaw === "function") {
      const rows = await (db as any).$queryRaw<Array<{ count: number; expiresAt: Date }>>`
        INSERT INTO "RateLimitBucket" ("key", "count", "windowStart", "expiresAt")
        VALUES (${key}, 1, ${now}, ${expiresAt})
        ON CONFLICT ("key") DO UPDATE SET
          "count" = CASE
            WHEN "RateLimitBucket"."expiresAt" <= ${now} THEN 1
            ELSE "RateLimitBucket"."count" + 1
          END,
          "windowStart" = CASE
            WHEN "RateLimitBucket"."expiresAt" <= ${now} THEN ${now}
            ELSE "RateLimitBucket"."windowStart"
          END,
          "expiresAt" = CASE
            WHEN "RateLimitBucket"."expiresAt" <= ${now} THEN ${expiresAt}
            ELSE "RateLimitBucket"."expiresAt"
          END
        RETURNING "count", "expiresAt"
      `;

      const row = rows?.[0];
      if (row) {
        const count = Number(row.count);
        const rowExpiry = new Date(row.expiresAt).getTime();
        const resetMs = Math.max(0, rowExpiry - now.getTime());
        return {
          limited: count > maxRequests,
          remaining: Math.max(0, maxRequests - count),
          resetMs,
          store: "db",
        };
      }
    }
  } catch {
    // Keep database connection details out of public errors.
  }

  throw new ApiError(503, "Request quota service temporarily unavailable.", undefined, "QUOTA_UNAVAILABLE");
}

export const RATE_LIMIT_PRESETS = {
  AUTH_LOGIN: { windowMs: 60 * 1000, maxRequests: 5 },          // 5 attempts per min
  PUBLIC_LEADS: { windowMs: 15 * 60 * 1000, maxRequests: 10 },    // 10 leads per 15 min
  RESUME_UPLOAD: { windowMs: 15 * 60 * 1000, maxRequests: 5 },    // 5 uploads per 15 min
  SENSITIVE_API: { windowMs: 60 * 1000, maxRequests: 30 },        // 30 req per min
  GENERAL_API: { windowMs: 60 * 1000, maxRequests: 100 },         // 100 req per min
  EMAIL_CHANGE_REQUEST: { windowMs: 15 * 60 * 1000, maxRequests: 3 }, // 3 requests per 15 min
  EMAIL_CHANGE_VERIFY: { windowMs: 15 * 60 * 1000, maxRequests: 10 }, // 10 attempts per 15 min
  PROFILE_UPDATE: { windowMs: 60 * 1000, maxRequests: 30 },       // 30 req per min
};
