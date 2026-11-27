import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { ApiError } from "../lib/api-error";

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

  // 3. Prisma Known Request Errors
  if (err && typeof err === "object" && typeof err.code === "string") {
    switch (err.code) {
      case "P2002": {
        const target = err.meta?.target
          ? Array.isArray(err.meta.target)
            ? err.meta.target.join(", ")
            : String(err.meta.target)
          : "record";
        const message = `A duplicate record already exists with the same ${target}.`;
        res.status(409).json({
          ok: false,
          success: false,
          code: "DUPLICATE_RECORD",
          message,
          error: message,
          errors: [{ field: target, message }],
        });
        return;
      }
      case "P2025": {
        const message = "Record not found.";
        res.status(404).json({
          ok: false,
          success: false,
          code: "NOT_FOUND",
          message,
          error: message,
          errors: [{ message }],
        });
        return;
      }
      case "P2003": {
        const message = "Operation failed due to a relational dependency constraint.";
        res.status(400).json({
          ok: false,
          success: false,
          code: "FOREIGN_KEY_CONSTRAINT",
          message,
          error: message,
          errors: [{ message }],
        });
        return;
      }
      case "P2021":
      case "P2022": {
        console.error("[CRITICAL DB SCHEMA ERROR]:", err);
        const message =
          process.env.NODE_ENV === "production"
            ? "Database service is temporarily unavailable."
            : `Database schema error: table or column unavailable (${err.code}).`;
        res.status(500).json({
          ok: false,
          success: false,
          code: "SCHEMA_ERROR",
          message,
          error: message,
          errors: [{ message }],
        });
        return;
      }
    }
  }

  // 4. Fallback unhandled error
  console.error("[AxivonBackend Unhandled Error]:", err);
  const fallbackMessage =
    process.env.NODE_ENV === "development" && err instanceof Error
      ? err.message
      : "Internal server error";

  res.status(500).json({
    ok: false,
    success: false,
    code: "INTERNAL_SERVER_ERROR",
    message: fallbackMessage,
    error: fallbackMessage,
    errors: [{ message: fallbackMessage }],
  });
}
