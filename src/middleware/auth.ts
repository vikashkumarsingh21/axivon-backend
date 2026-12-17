import { Request, Response, NextFunction } from "express";
import { decodeJwt } from "jose";
import { db } from "../lib/db";
import {
  extractAllSessionTokens,
  extractSessionToken,
  resolveVerifiedSession,
} from "../lib/auth/session";
import { normalizeRole, ROLE_HIERARCHY } from "../lib/auth/roles";
import { handleApiError } from "../lib/api-error";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  mustChangePassword?: boolean;
  sessionId?: string;
  department?: string | null;
  designation?: string | null;
  organizationId?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/**
 * Universal authentication middleware for Express.
 * Dual Auth Support:
 * - Reads HttpOnly session cookie (`req.cookies.axivon_session`)
 * - Reads Bearer Authorization header (`Authorization: Bearer <token>`)
 * Cryptographically verifies JWT and attaches user to `req.user`.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const tokens = extractAllSessionTokens(req);

    // Testing bypass fallback
    if (tokens.length === 0 && process.env.NODE_ENV === "test" && req.headers["x-user-id"]) {
      const testUserId = String(req.headers["x-user-id"]);
      const isForgedTest = req.headers["x-forged-test"] === "true";
      if (!isForgedTest) {
        req.user = {
          id: testUserId,
          email: "test@axivontech.in",
          name: "Test User",
          role: normalizeRole(String(req.headers["x-user-role"] || "EMPLOYEE")),
          status: "ACTIVE",
          mustChangePassword: false,
          sessionId: "test-session-id",
        };
        return next();
      }
    }

    if (tokens.length === 0) {
      res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Unauthorized: Authentication required: No active session",
        },
        message: "Unauthorized: Authentication required: No active session",
      });
      return;
    }

    const resolved = await resolveVerifiedSession(req);
    if (!resolved) {
      res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Unauthorized: Invalid or expired session",
        },
        message: "Unauthorized: Invalid or expired session",
      });
      return;
    }
    const { token, payload } = resolved;

    const user = await db.user.findUnique({
      where: { id: payload.userId },
      include: {
        userRoles: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!user) {
      res.status(401).json({
        success: false,
        error: {
          code: "USER_NOT_FOUND",
          message: "Unauthorized: User account no longer exists",
        },
        message: "Unauthorized: User account no longer exists",
      });
      return;
    }

    if (user.status !== "ACTIVE" && user.status !== "COMPLETED") {
      res.status(403).json({
        success: false,
        error: {
          code: "ACCOUNT_INACTIVE",
          message: `Account is ${user.status}. Please contact AXIVON administration.`,
        },
        message: `Account is ${user.status}. Please contact AXIVON administration.`,
      });
      return;
    }

    const userRoleNames = user.userRoles.map((ur) => normalizeRole(ur.role.name));
    const role =
      ROLE_HIERARCHY.find((r) => userRoleNames.includes(r)) ||
      userRoleNames[0] ||
      normalizeRole(payload.role) ||
      "EMPLOYEE";

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role,
      status: user.status,
      mustChangePassword: !!user.mustChangePassword,
      sessionId: payload.sessionId,
      department: user.department,
      designation: user.designation,
      organizationId: user.organizationId,
    };

    if (role === "INTERN" && !/^\/api\/v1\/(?:intern(?:\/|$)|auth\/)/.test(req.originalUrl.split("?")[0])) {
      if (user.status === "COMPLETED" && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        return blockCompletedInternWrites(req, res, next);
      }
      res.status(403).json({ message: "This account has intern workspace access" });
      return;
    }
    blockCompletedInternWrites(req, res, next);
  } catch (error) {
    console.error("[requireAuth Error]:", {
      path: req.originalUrl,
      name: error instanceof Error ? error.name : "UnknownError",
    });
    handleApiError(res, error);
  }
}

/**
 * Role-Based Access Control (RBAC) middleware for Express.
 * Restricts access to one or more allowed roles.
 * Superadmins (FOUNDER, CO_FOUNDER, ADMIN) automatically pass role requirements.
 */
export function requireRole(...roles: string[]) {
  const normalizedAllowed = roles.map(normalizeRole);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Unauthorized: Authentication required",
        },
        message: "Unauthorized: Authentication required",
      });
      return;
    }

    const userRole = normalizeRole(req.user.role);

    // Superadmin bypass: FOUNDER, CO_FOUNDER, ADMIN have elevated access
    const isSuperAdmin = userRole === "FOUNDER" || userRole === "CO_FOUNDER" || userRole === "ADMIN";

    if (isSuperAdmin || normalizedAllowed.includes(userRole)) {
      return next();
    }

    res.status(403).json({
      success: false,
      error: {
        code: "FORBIDDEN",
        message: "Forbidden: You do not have permission to access this resource",
      },
      message: "Forbidden: You do not have permission to access this resource",
    });
  };
}

// Older business routers use several session helpers. An intern session must
// pass the same workspace restriction before any of those routers run.
export function guardInternWorkspace(req: Request, res: Response, next: NextFunction) {
  if (/^\/(?:intern|auth|public)(?:\/|$)/i.test(req.path)) return next();
  const token = extractSessionToken(req);
  if (!token) return next();
  try {
    // This hint can only add a check. The selected route still performs its
    // normal authentication; requireAuth verifies the signature and database session.
    if (decodeJwt(token).role === "INTERN") return requireAuth(req, res, next);
  } catch {
    // The route's own authentication handles malformed credentials.
  }
  return next();
}

export function isInternshipCompleted(user?: Pick<AuthUser, "status"> | null): boolean {
  return user?.status === "COMPLETED";
}

/**
 * Enforces read-only access for interns whose internship is completed.
 * Allows GET/HEAD/OPTIONS requests; blocks all write/mutation methods with HTTP 403.
 */
export function blockCompletedInternWrites(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return next();
  }

  if (req.user && isInternshipCompleted(req.user)) {
    const role = normalizeRole(req.user.role);
    if (role !== "ADMIN" && role !== "FOUNDER" && role !== "CO_FOUNDER") {
      res.status(403).json({
        success: false,
        error: {
          code: "INTERNSHIP_COMPLETED",
          message: "Your internship is completed",
        },
        message: "Your internship is completed",
      });
      return;
    }
  }

  next();
}
