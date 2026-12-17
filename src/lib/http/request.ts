import type { Request } from "express";

/**
 * Extracts the best-effort client IP address from Cloudflare, reverse-proxy, or Express headers.
 */
export function getClientIp(req: Request, fallback = "unknown"): string {
  const raw =
    req.headers["cf-connecting-ip"] ||
    req.headers["x-forwarded-for"] ||
    req.ip ||
    fallback;
  return typeof raw === "string" ? raw.split(",")[0].trim() : fallback;
}
