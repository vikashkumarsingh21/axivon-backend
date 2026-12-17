import type { Request } from "express";
import { ApiError } from "@/lib/api-error";
import { normalizeRole } from "@/lib/auth/roles";
import { getPrivilegedAccounts } from "@/lib/services/privileged-accounts.service";

export async function GET(req: Request) {
  const session = {
    userId: req.user!.id,
    role: req.user!.role,
    sessionId: req.user!.sessionId,
  };
  const normalizedRole = normalizeRole(session.role);

  if (normalizedRole !== "ADMIN") {
    throw new ApiError(
      403,
      "Forbidden: Administrator privilege required to view privileged accounts",
    );
  }

  const accounts = await getPrivilegedAccounts();

  return Response.json({
    success: true,
    data: {
      accounts,
      total: accounts.length,
    },
  });
}
