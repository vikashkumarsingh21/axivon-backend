import type { Request } from "express";
import { ApiError } from "@/lib/api-error";
import { normalizeRole } from "@/lib/auth/roles";
import {
  adminInitiatePasswordReset,
  adminInitiatePasswordResetSchema,
} from "@/lib/services/privileged-accounts.service";

export async function POST(req: Request) {
  const session = {
    userId: req.user!.id,
    role: req.user!.role,
    sessionId: req.user!.sessionId,
  };
  const normalizedRole = normalizeRole(session.role);

  if (normalizedRole !== "ADMIN") {
    throw new ApiError(
      403,
      "Forbidden: Administrator privilege required to initiate password reset",
    );
  }

  const body = req.body;
  const { targetUserId } = adminInitiatePasswordResetSchema.parse(body);

  const ipAddress = req.ip?.split(",")[0]?.trim() || "admin-console";
  const userAgent = req.get("user-agent");

  const result = await adminInitiatePasswordReset({
    adminUserId: session.userId,
    targetUserId,
    metadata: { ipAddress, userAgent },
  });

  return Response.json({
    success: true,
    data: result,
  });
}
