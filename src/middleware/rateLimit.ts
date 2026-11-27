import rateLimit from "express-rate-limit";
import { Request, Response } from "express";

/**
 * Standard API rate limiter:
 * 300 requests per 15 minutes per IP.
 * Used across /api/v1/*
 */
export const standardApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 300,
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  message: {
    ok: false,
    code: "RATE_LIMITED",
    message: "Too many requests from this IP, please try again in 15 minutes.",
  },
  handler: (_req: Request, res: Response, _next, options) => {
    res.status(429).json(options.message);
  },
});

/**
 * Strict authentication limiter:
 * 15 requests per 15 minutes per IP.
 * Protects login, forgot-password, and refresh token endpoints against brute force attacks.
 */
export const strictAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    code: "RATE_LIMITED",
    message: "Too many authentication attempts from this IP, please try again in 15 minutes.",
  },
  handler: (_req: Request, res: Response, _next, options) => {
    res.status(429).json(options.message);
  },
});
