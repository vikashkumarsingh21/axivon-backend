import { db } from "@/lib/db";
import { ApiError } from "@/lib/api-error";

export interface ExecutiveScope {
  userId: string;
  role: "FOUNDER" | "CO_FOUNDER" | "ADMIN" | string;
  isFounder: boolean; // Retained as true for Founder, Co-Founder, and Admin for full platform-wide authority
  isCoFounder: boolean;
  isExecutive: boolean;
  responsibilityProfile: string; // FULL, TECHNOLOGY, OPERATIONS, BUSINESS_GROWTH
  allowedDepartments: string[] | null; // null means unrestricted (all departments)
  allowedProjects: string[] | null;    // null means unrestricted (all projects)
}

/**
 * Resolves the executive scope for an authenticated executive or platform super administrator.
 *
 * BUSINESS RULE (Platform-Wide Administration Governance):
 * The Admin account operates as the primary Super Administrator with complete company-wide
 * authority across all executive, operational, and departmental capabilities.
 * Unrestricted visibility across all departments, employees, projects, and financials.
 */
export async function getExecutiveScope(userId: string | null): Promise<ExecutiveScope> {
  if (!userId) {
    throw new ApiError(401, "Unauthorized");
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    include: {
      userRoles: {
        include: { role: true },
      },
      executiveProfile: true,
    },
  });

  if (!user) {
    throw new ApiError(401, "Unauthorized");
  }

  const roles = user.userRoles.map((ur) => ur.role.name);
  const isFounder = roles.includes("FOUNDER");
  const isCoFounder = roles.includes("CO_FOUNDER");
  const isAdmin = roles.includes("ADMIN");
  const isExecutive = roles.includes("EXECUTIVE");

  if (!isFounder && !isCoFounder && !isAdmin && !isExecutive) {
    throw new ApiError(403, "Forbidden: Executive or administrator access required");
  }

  const roleName = isFounder
    ? "FOUNDER"
    : isCoFounder
      ? "CO_FOUNDER"
      : isAdmin
        ? "ADMIN"
        : "EXECUTIVE";
  const userProfile = user.executiveProfile;
  const responsibilityProfile = userProfile?.responsibilityProfile || "FULL";
  const isSuper = isFounder || isCoFounder || isAdmin;

  return {
    userId,
    role: roleName,
    isFounder: isSuper,
    isCoFounder: isCoFounder || isAdmin,
    isExecutive: true,
    responsibilityProfile,
    allowedDepartments: isSuper ? null : (userProfile as any)?.allowedDepartments ?? null,
    allowedProjects: isSuper ? null : (userProfile as any)?.allowedProjects ?? null,
  };
}

/**
 * Checks if a specific department is accessible under the given executive scope.
 * For Super Administrators and Executives, all departments are always accessible.
 */
export function isDepartmentAllowed(scope: ExecutiveScope, department?: string | null): boolean {
  if (scope.isFounder || scope.isExecutive || !scope.allowedDepartments) {
    return true;
  }
  if (!department) return false;
  return scope.allowedDepartments.some(
    (d) => d.toLowerCase() === department.toLowerCase()
  );
}
