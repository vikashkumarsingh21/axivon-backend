import crypto from "crypto";
import { Request } from "express";
import { ApiError } from "../api-error";

export function verifyCronRequest(req: Request | any): { authorized: boolean } {
  const configuredSecret = process.env.CRON_SECRET?.trim() || "";
  const isProduction = process.env.NODE_ENV === "production";

  if (isProduction) {
    if (!configuredSecret || configuredSecret.length < 16) {
      console.error("[CRON_SECURITY_ALERT]: CRON_SECRET is not properly configured in production.");
      throw new ApiError(
        500,
        "Server configuration error: CRON_SECRET must be configured with at least 16 characters in production."
      );
    }
  } else if (!configuredSecret && process.env.NODE_ENV !== "test") {
    throw new ApiError(
      500,
      "Development configuration required: Please set CRON_SECRET in your .env file."
    );
  }

  let incomingToken = "";

  const authHeader = req.headers?.authorization || (typeof req.headers?.get === "function" ? req.headers.get("authorization") : "");
  const cronHeader = req.headers?.["x-cron-secret"] || (typeof req.headers?.get === "function" ? req.headers.get("x-cron-secret") : "");

  if (authHeader && typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    incomingToken = authHeader.substring(7).trim();
  } else if (cronHeader) {
    incomingToken = String(cronHeader).trim();
  } else if (req.query?.token || req.query?.secret) {
    incomingToken = String(req.query.token || req.query.secret).trim();
  } else if (req.url) {
    try {
      const url = new URL(req.url, "http://localhost");
      incomingToken = (url.searchParams.get("token") || url.searchParams.get("secret") || "").trim();
    } catch {
      incomingToken = "";
    }
  }

  if (!incomingToken) {
    if (process.env.NODE_ENV === "test" && !configuredSecret) {
      return { authorized: true };
    }
    throw new ApiError(401, "Unauthorized: Cron authentication token is missing.");
  }

  const expectedSecret = configuredSecret || (process.env.NODE_ENV === "test" ? (process.env.CRON_SECRET || "super_secure_cron_secret_32_characters_long") : "");
  if (!expectedSecret) {
    throw new ApiError(500, "Server configuration error: CRON_SECRET is not configured.");
  }

  const incomingBuf = Buffer.from(incomingToken);
  const expectedBuf = Buffer.from(expectedSecret);

  if (incomingBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(incomingBuf, expectedBuf)) {
    throw new ApiError(401, "Unauthorized: Invalid cron authentication credentials.");
  }

  return { authorized: true };
}
