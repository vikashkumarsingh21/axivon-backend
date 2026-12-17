import type { Request } from "express";
import { ApiError } from "@/lib/api-error";
import { normalizeRole } from "@/lib/auth/roles";
import {
  adminInitiateEmailChange,
  adminInitiateEmailChangeSchema,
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
      "Forbidden: Administrator privilege required to initiate email change",
    );
  }

  const body = req.body;
  const { targetUserId, newEmail } = adminInitiateEmailChangeSchema.parse(body);

  const ipAddress = req.ip?.split(",")[0]?.trim() || "admin-console";
  const userAgent = req.get("user-agent");

  const result = await adminInitiateEmailChange({
    adminUserId: session.userId,
    targetUserId,
    newEmail,
    metadata: { ipAddress, userAgent },
  });

  return Response.json({
    success: true,
    data: result,
  });
}
