import type { Request } from "express";
import { ApiError } from "@/lib/api-error";
import { normalizeRole } from "@/lib/auth/roles";
import { getPrivilegedAccountAuditLogs } from "@/lib/services/privileged-accounts.service";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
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
      "Forbidden: Administrator privilege required to view account security audit",
    );
  }

  const { id } = await context.params;
  if (!id) {
    throw new ApiError(400, "User ID is required");
  }

  const result = await getPrivilegedAccountAuditLogs(id);

  return Response.json({
    success: true,
    data: result,
  });
}
