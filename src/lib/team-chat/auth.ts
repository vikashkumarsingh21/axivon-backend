import { getAuthenticatedSession } from "../auth/session";
import { db } from "../db";

export const ALLOWED_INTERNAL_ROLES = new Set([
  "EMPLOYEE",
  "DEVELOPER",
  "USER",
  "MANAGER",
  "DEPARTMENT_MANAGER",
  "HR",
  "ADMIN",
  "FOUNDER",
  "CO_FOUNDER",
  "EXECUTIVE",
  "LEAD_DEVELOPER",
  "FINANCE",
]);

export interface ChatStaffUser {
  id: string;
  name: string;
  email: string;
  role: string;
  department: string;
  avatarUrl: string | null;
}

export async function requireInternalChatStaff(req: any): Promise<{
  user?: ChatStaffUser;
  error?: { status: number; message: string };
}> {
  try {
    const session = await getAuthenticatedSession(req);
    if (!session || !session.userId) {
      return {
        error: { status: 401, message: "Unauthorized: Active session required" },
      };
    }

    const user = await db.user.findUnique({
      where: { id: session.userId },
      select: {
        id: true,
        name: true,
        email: true,
        status: true,
        department: true,
        avatarUrl: true,
        userRoles: {
          include: { role: true },
        },
      },
    });

    if (!user || user.status === "INACTIVE") {
      return {
        error: { status: 403, message: "Forbidden: Account inactive or disabled" },
      };
    }

    const roles = (user.userRoles || [])
      .map((ur) => ur.role?.name?.toUpperCase())
      .filter(Boolean) as string[];
    if (session.role) {
      roles.push(session.role.toUpperCase());
    }

    const hasInternalRole = roles.some((r) => ALLOWED_INTERNAL_ROLES.has(r));

    if (!hasInternalRole) {
      return {
        error: { status: 403, message: "Forbidden: Internal staff access only" },
      };
    }

    const primaryRole = roles.find((r) => ALLOWED_INTERNAL_ROLES.has(r)) || "EMPLOYEE";

    const staffUser: ChatStaffUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: primaryRole,
      department: user.department || "General",
      avatarUrl: user.avatarUrl,
    };

    return { user: staffUser };
  } catch (err: any) {
    return {
      error: { status: err?.statusCode || 401, message: err?.message || "Unauthorized" },
    };
  }
}
