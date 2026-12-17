import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { ApiError } from "../lib/api-error";
import { resolvePrismaErrorInfo, redactSensitiveMessage } from "../lib/errors/server";
import { logStructured, queueErrorAlert } from "../lib/observability";

export type AsyncRequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => Promise<any>;

/**
 * Wraps async Express handlers to catch unhandled rejections and forward to central error middleware.
 */
export const asyncHandler = (fn: AsyncRequestHandler) => {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

/**
 * Centralized Express Error Handling Middleware.
 * Catches Zod validation, Prisma codes (P2002, P2025), ApiError, and syntax/runtime exceptions.
 * Always formats as clean { ok: false, error: string, ... } JSON.
 */
export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  res.setHeader("Cache-Control", "private, no-store");

  // 1. Zod Validation Error
  if (err instanceof ZodError) {
    const fields: Record<string, string[]> = {};
    const errors: Array<{ field: string; message: string }> = [];
    for (const issue of err.issues) {
      const fieldPath = issue.path.join(".") || "root";
      if (!fields[fieldPath]) fields[fieldPath] = [];
      fields[fieldPath].push(issue.message);
      errors.push({ field: fieldPath, message: issue.message });
    }
    const message = err.issues[0]?.message || "Validation Error";
    res.status(400).json({
      ok: false,
      success: false,
      code: "VALIDATION_ERROR",
      message,
      error: message,
      errors,
      fields,
    });
    return;
  }

  // 1.5 SyntaxError (e.g. malformed JSON in request body)
  if (err instanceof SyntaxError && "body" in err) {
    const message = "Invalid or malformed JSON payload.";
    res.status(400).json({
      ok: false,
      success: false,
      code: "MALFORMED_JSON",
      message,
      error: message,
      errors: [{ message }],
    });
    return;
  }

  // 2. Custom ApiError
  if (err instanceof ApiError || (err && typeof err.statusCode === "number")) {
    const statusCode = err.statusCode || 500;
    if (err.retryAfter) {
      res.setHeader("Retry-After", String(err.retryAfter));
    }
    const message = err.message || "An application error occurred";
    const code = err.code || "API_ERROR";
    const errors: Array<{ field?: string; message: string }> = [];

    if (err.fields) {
      for (const [f, msgs] of Object.entries(err.fields)) {
        for (const m of (msgs as string[])) {
          errors.push({ field: f, message: m });
        }
      }
    } else {
      errors.push({ message });
    }

    res.status(statusCode).json({
      ok: false,
      success: false,
      code,
      message,
      error: message,
      errors,
      details: err.details,
      fields: err.fields,
    });
    return;
  }

  // 3. Prisma Known / Initialization Errors
  const prismaInfo = resolvePrismaErrorInfo(err);
  if (prismaInfo) {
    const errors: Array<{ field?: string; message: string }> = [];
    if (prismaInfo.fields) {
      for (const [f, msgs] of Object.entries(prismaInfo.fields)) {
        for (const m of msgs) {
          errors.push({ field: f, message: m });
        }
      }
    } else {
      errors.push({ message: prismaInfo.message });
    }
    res.status(prismaInfo.status).json({
      ok: false,
      success: false,
      code: prismaInfo.code,
      message: prismaInfo.message,
      error: prismaInfo.message,
      errors,
      ...(prismaInfo.fields ? { fields: prismaInfo.fields } : {}),
    });
    return;
  }

  // 4. Fallback unhandled error
  const requestId = (req as Request & { requestId?: string }).requestId;
  const safeName = err instanceof Error ? err.name : "UnknownError";
  const safeMessage = err instanceof Error ? redactSensitiveMessage(err.message) : String(err);
  logStructured("error", "http.unhandled_error", {
    requestId,
    method: req.method,
    path: req.originalUrl,
    statusCode: 500,
    errorName: safeName,
    message: safeMessage,
  });
  queueErrorAlert({
    title: "Unhandled 500 Error",
    requestId,
    method: req.method,
    path: req.originalUrl,
    statusCode: 500,
    errorName: safeName,
    message: safeMessage,
  });
  const fallbackMessage =
    process.env.NODE_ENV === "development" && err instanceof Error
      ? safeMessage
      : "Internal server error";

  res.status(500).json({
    ok: false,
    success: false,
    code: "INTERNAL_SERVER_ERROR",
    message: fallbackMessage,
    error: fallbackMessage,
    ...(requestId ? { requestId } : {}),
    errors: [{ message: fallbackMessage }],
  });
}
