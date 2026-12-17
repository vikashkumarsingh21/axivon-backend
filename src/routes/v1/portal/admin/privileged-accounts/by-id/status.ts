import type { Request } from "express";
import { ApiError } from "@/lib/api-error";
import { normalizeRole } from "@/lib/auth/roles";
import {
  adminUpdateAccountStatus,
  adminUpdateAccountStatusSchema,
} from "@/lib/services/privileged-accounts.service";

export async function PATCH(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  const session = {
    userId: req.user!.id,
    role: req.user!.role,
    sessionId: req.user!.sessionId,
  };
  const normalizedRole = normalizeRole(session.role);

  if (normalizedRole !== "ADMIN") {
    throw new ApiError(
      403,
      "Forbidden: Administrator privilege required to manage account status",
    );
  }

  const { id } = await props.params;
  const body = req.body;
  const validated = adminUpdateAccountStatusSchema.parse({
    ...body,
    targetUserId: id,
  });

  const ipAddress = req.ip || "admin-console";
  const userAgent = req.get("user-agent") || "admin-console";

  const result = await adminUpdateAccountStatus({
    adminUserId: session.userId,
    targetUserId: id,
    status: validated.status,
    reason: validated.reason,
    metadata: { ipAddress, userAgent },
  });

  return Response.json({
    success: true,
    message: result.message,
    data: result,
  });
}
