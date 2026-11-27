import { Response } from "express";
import { sendApiError, buildErrorPayload, StandardApiErrorPayload } from "./errors/server";

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public details?: unknown,
    public code: string = "API_ERROR",
    public fields?: Record<string, string[]>,
    public retryAfter?: number
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function handleApiError(res: Response, error: unknown): Response {
  return sendApiError(res, error);
}

export { sendApiError, buildErrorPayload, type StandardApiErrorPayload };
