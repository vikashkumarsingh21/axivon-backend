/**
 * Centralized Role Definitions & Normalization System
 * Axivon Technologies / Axivon ONE
 */

export const ROLES = {
  FOUNDER: "FOUNDER",
  CO_FOUNDER: "CO_FOUNDER",
  ADMIN: "ADMIN",
  EXECUTIVE: "EXECUTIVE",
  DEPARTMENT_MANAGER: "DEPARTMENT_MANAGER",
  MANAGER: "MANAGER", // alias
  HR: "HR",
  FINANCE: "FINANCE",
  LEAD_DEVELOPER: "LEAD_DEVELOPER",
  INTERN: "INTERN",
  EMPLOYEE: "EMPLOYEE",
  CLIENT: "CLIENT",
  BUSINESS_PARTNER: "BUSINESS_PARTNER",
  BROKER: "BROKER", // legacy alias
  USER: "USER",
} as const;

export type AppRole = (typeof ROLES)[keyof typeof ROLES] | string;

export const ROLE_HIERARCHY: readonly string[] = [
  "FOUNDER",
  "CO_FOUNDER",
  "ADMIN",
  "EXECUTIVE",
  "DEPARTMENT_MANAGER",
  "MANAGER",
  "BUSINESS_PARTNER",
  "BROKER",
  "CLIENT",
  "HR",
  "FINANCE",
  "LEAD_DEVELOPER",
  "EMPLOYEE",
  "USER",
] as const;

export const ROLE_PRIORITY: Record<string, number> = {
  FOUNDER: 100,
  CO_FOUNDER: 100,
  ADMIN: 90,
  EXECUTIVE: 85,
  HR: 80,
  FINANCE: 70,
  DEPARTMENT_MANAGER: 65,
  MANAGER: 65,
  LEAD_DEVELOPER: 60,
  EMPLOYEE: 50,
  CLIENT: 45,
  BUSINESS_PARTNER: 40,
  BROKER: 40,
  USER: 10,
};

export function normalizeRole(role: string | null | undefined): string {
  if (!role) return "USER";
  const trimmed = role.trim().toUpperCase();
  if (trimmed === "BROKER" || trimmed === "PARTNER") {
    return "BUSINESS_PARTNER";
  }
  if (trimmed === "MANAGER") {
    return "DEPARTMENT_MANAGER";
  }
  return trimmed;
}

export function isBusinessPartnerRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return normalizeRole(role) === "BUSINESS_PARTNER";
}

export function isDepartmentManagerRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return normalizeRole(role) === "DEPARTMENT_MANAGER";
}

export function canAccessPartnerPortal(role: string | null | undefined): boolean {
  if (!role) return false;
  const normalized = normalizeRole(role);
  return (
    normalized === "BUSINESS_PARTNER" ||
    normalized === "ADMIN" ||
    normalized === "FOUNDER" ||
    normalized === "CO_FOUNDER"
  );
}

export function resolveRoleDashboardUrl(userRole: string | null | undefined): string {
  if (normalizeRole(userRole) === "INTERN") return "/intern/dashboard";
  const normalized = normalizeRole(userRole);
  if (normalized === "FOUNDER" || normalized === "CO_FOUNDER" || normalized === "ADMIN") {
    return "/admin/dashboard";
  }
  if (normalized === "DEPARTMENT_MANAGER") {
    return "/manager/dashboard";
  }
  if (normalized === "BUSINESS_PARTNER") {
    return "/broker/dashboard";
  }
  if (normalized === "CLIENT") {
    return "/client/dashboard";
  }
  return "/employee/dashboard";
}
