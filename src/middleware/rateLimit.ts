import { Request, Response, NextFunction } from "express";
import { checkDistributedRateLimit, isRateLimited } from "../lib/rate-limit";
import { asyncHandler } from "./error";
import { getClientIp } from "../lib/http/request";
import { RATE_LIMIT_CONFIG } from "../config/runtime";

function createWorkerSafeLimiter(
  prefix: string,
  windowMs: number,
  maxRequests: number,
  message: string,
  distributed = false
) {
  return asyncHandler(async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const ip = getClientIp(req);
    const { limited, remaining, resetMs } = distributed
      ? await checkDistributedRateLimit(`${prefix}:${ip}`, { windowMs, maxRequests })
      : isRateLimited(`${prefix}:${ip}`, { windowMs, maxRequests });

    res.setHeader("RateLimit-Limit", String(maxRequests));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(Math.ceil(resetMs / 1000)));

    if (limited) {
      res.setHeader("Retry-After", String(Math.ceil(resetMs / 1000)));
      res.status(429).json({
        ok: false,
        code: "RATE_LIMITED",
        message,
      });
      return;
    }

    next();
  });
}

/**
 * Standard API rate limiter:
 * 300 requests per 15 minutes per IP.
 * Used across /api/v1/*
 */
export const standardApiLimiter = createWorkerSafeLimiter(
  "std_api",
  RATE_LIMIT_CONFIG.STANDARD_WINDOW_MS,
  RATE_LIMIT_CONFIG.STANDARD_MAX_REQUESTS,
  "Too many requests from this IP, please try again in 15 minutes."
);

/**
 * Strict authentication limiter:
 * 15 requests per 15 minutes per IP.
 * Protects login, forgot-password, and refresh token endpoints against brute force attacks.
 */
export const strictAuthLimiter = createWorkerSafeLimiter(
  "strict_auth",
  RATE_LIMIT_CONFIG.STANDARD_WINDOW_MS,
  RATE_LIMIT_CONFIG.STRICT_AUTH_MAX_REQUESTS,
  "Too many authentication attempts from this IP, please try again in 15 minutes.",
  true
);
