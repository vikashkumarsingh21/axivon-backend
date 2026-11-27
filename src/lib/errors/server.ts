import { Response } from "express";
import { ZodError } from "zod";

export interface StandardApiErrorPayload {
  success: false;
  ok: false;
  code: string;
  message: string;
  error: {
    code: string;
    message: string;
    fields?: Record<string, string[]>;
  };
  errors?: Array<{ field?: string; message: string }>;
  fields?: Record<string, string[]>;
  details?: unknown;
  retryAfter?: number;
}

export interface CreateErrorResponseOptions {
  status: number;
  code: string;
  message: string;
  fields?: Record<string, string[]>;
  details?: unknown;
  retryAfter?: number;
}

export function buildErrorPayload(options: CreateErrorResponseOptions): StandardApiErrorPayload {
  const { code, message, fields, details, retryAfter } = options;

  const errorsList: Array<{ field?: string; message: string }> = [];
  if (fields && Object.keys(fields).length > 0) {
    for (const [f, msgs] of Object.entries(fields)) {
      for (const m of msgs) {
        errorsList.push({ field: f, message: m });
      }
    }
  } else {
    errorsList.push({ message });
  }

  return {
    success: false,
    ok: false,
    code,
    message,
    error: {
      code,
      message,
      ...(fields && Object.keys(fields).length > 0 ? { fields } : {}),
    },
    errors: errorsList,
    ...(fields && Object.keys(fields).length > 0 ? { fields } : {}),
    ...(details && process.env.NODE_ENV !== "production" ? { details } : {}),
    ...(retryAfter !== undefined ? { retryAfter } : {}),
  };
}

export function sendApiError(res: Response, error: unknown): Response {
  // 1. Zod Validation Errors
  if (error instanceof ZodError) {
    const fields: Record<string, string[]> = {};
    for (const issue of error.issues) {
      const fieldPath = issue.path.join(".") || "root";
      if (!fields[fieldPath]) fields[fieldPath] = [];
      fields[fieldPath].push(issue.message);
    }
    const firstMessage = error.issues[0]?.message || "Validation Error";

    return res.status(400).json(
      buildErrorPayload({
        status: 400,
        code: "VALIDATION_ERROR",
        message: firstMessage,
        fields,
        details: process.env.NODE_ENV !== "production" ? error.format() : undefined,
      })
    );
  }

  // 1.5 Malformed JSON / SyntaxError
  if (error instanceof SyntaxError) {
    return res.status(400).json(
      buildErrorPayload({
        status: 400,
        code: "MALFORMED_JSON",
        message: "Invalid or malformed JSON payload.",
      })
    );
  }

  // 2. Custom Application ApiError
  if (error && typeof error === "object" && "statusCode" in error && typeof (error as any).statusCode === "number") {
    const apiErr = error as any;
    const status = apiErr.statusCode || 500;
    if (apiErr.retryAfter) {
      res.setHeader("Retry-After", String(apiErr.retryAfter));
    }
    return res.status(status).json(
      buildErrorPayload({
        status,
        code: apiErr.code || "API_ERROR",
        message: apiErr.message || "An unexpected error occurred.",
        fields: apiErr.fields,
        details: apiErr.details,
        retryAfter: apiErr.retryAfter,
      })
    );
  }

  // 3. Prisma Known Request Errors
  if (typeof error === "object" && error !== null && "code" in error) {
    const prismaCode = (error as { code: string }).code;
    const meta = (error as { meta?: any }).meta;

    switch (prismaCode) {
      case "P2002": {
        const target = meta?.target ? (Array.isArray(meta.target) ? meta.target.join(", ") : String(meta.target)) : "record";
        const message = `A duplicate record already exists with the same ${target}.`;
        return res.status(409).json(
          buildErrorPayload({
            status: 409,
            code: "DUPLICATE_RECORD",
            message,
            fields: meta?.target ? { [String(meta.target)]: [message] } : undefined,
          })
        );
      }
      case "P2025": {
        return res.status(404).json(
          buildErrorPayload({
            status: 404,
            code: "NOT_FOUND",
            message: "The requested resource was not found or access is denied.",
          })
        );
      }
      case "P2003": {
        return res.status(400).json(
          buildErrorPayload({
            status: 400,
            code: "FOREIGN_KEY_CONSTRAINT",
            message: "Operation failed due to a relational dependency constraint.",
          })
        );
      }
      case "P2021":
      case "P2022": {
        console.error("[CRITICAL DB SCHEMA ERROR]", error);
        return res.status(500).json(
          buildErrorPayload({
            status: 500,
            code: "SCHEMA_ERROR",
            message: process.env.NODE_ENV === "production" ? "Database service is temporarily unavailable." : `Database schema error: table or column unavailable (${prismaCode}).`,
          })
        );
      }
    }
  }

  // 4. Generic Unknown Internal Error
  console.error("[CRITICAL SERVER UNHANDLED ERROR]:", error);
  const fallbackMessage =
    process.env.NODE_ENV === "development" && error instanceof Error
      ? error.message
      : "Internal Server Error";

  return res.status(500).json(
    buildErrorPayload({
      status: 500,
      code: "INTERNAL_SERVER_ERROR",
      message: fallbackMessage,
    })
  );
}
