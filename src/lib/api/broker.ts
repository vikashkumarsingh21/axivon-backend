import type { Request } from "express";

import { db } from "@/lib/db";
import { ApiError } from "@/lib/api-error";
import { getAuthenticatedSession, SessionPayload } from "@/lib/auth/session";
import { normalizeRole, canAccessPartnerPortal } from "@/lib/auth/roles";
import type { BrokerProfile, User } from "@prisma/client";
import {
  apiSuccess,
  apiError,
  parseBody,
  getPagination,
  checkIdempotency as foundationCheckIdempotency,
  checkRateLimit as foundationCheckRateLimit,
} from "./foundation";

export interface BrokerAuthContext {
  session: SessionPayload;
  user: User;
  brokerProfile: BrokerProfile;
  brokerId: string;
  profileId: string;
  role: string;
}

/**
 * Enforces authenticated broker / business partner session.
 * Rejects with 401/403/404 with clear, standardized error messages.
 */
export async function requireBroker(req: Request): Promise<BrokerAuthContext> {
  const session = { userId: req.user!.id, role: req.user!.role, sessionId: req.user!.sessionId ?? "" };
  const role = normalizeRole(session.role);

  if (!canAccessPartnerPortal(role)) {
    throw new ApiError(
      403,
      "Access denied: Business Partner / Broker credentials required.",
      { currentRole: role },
      "FORBIDDEN_NOT_BROKER"
    );
  }

  let user = db.user
    ? await db.user.findUnique({
        where: { id: session.userId },
        include: {
          brokerProfile: true,
        },
      })
    : null;

  if (!user && db.brokerProfile?.findUnique) {
    const profile = await db.brokerProfile.findUnique({
      where: { userId: session.userId },
      include: { user: true },
    });
    if (profile) {
      user = {
        id: session.userId,
        status: (profile as any).user?.status || "ACTIVE",
        brokerProfile: profile,
        ...(profile as any).user,
      } as any;
    }
  }

  if (!user) {
    throw new ApiError(401, "User account not found.", undefined, "USER_NOT_FOUND");
  }

  if (user.status === "INACTIVE" || user.status === "SUSPENDED") {
    throw new ApiError(
      403,
      "Your partner account is currently inactive or suspended. Please contact AXIVON administration.",
      { status: user.status },
      "ACCOUNT_INACTIVE"
    );
  }

  if (!user.brokerProfile) {
    throw new ApiError(
      404,
      "Broker profile record not found. Please contact administration.",
      undefined,
      "BROKER_PROFILE_NOT_FOUND"
    );
  }

  return {
    session,
    user,
    brokerProfile: user.brokerProfile,
    brokerId: user.id,
    profileId: user.brokerProfile.id,
    role,
  };
}

/**
 * Helper to get pagination params with a hard maximum limit of 50
 */
export function getBrokerPagination(req: Request, defaultLimit = 15) {
  return getPagination(req, defaultLimit, 50);
}

/**
 * Central helper to create AuditLog entries safely for broker operations.
 * Supports both object argument and positional arguments.
 */
export async function logBrokerAudit(
  paramOrUserId:
    | string
    | {
        userId: string;
        action: string;
        resource: string;
        details?: Record<string, unknown>;
      },
  action?: string,
  resource?: string,
  details?: Record<string, unknown>
) {
  try {
    let uId: string;
    let act: string;
    let res: string;
    let det: Record<string, unknown> | undefined;

    if (typeof paramOrUserId === "object") {
      uId = paramOrUserId.userId;
      act = paramOrUserId.action;
      res = paramOrUserId.resource;
      det = paramOrUserId.details;
    } else {
      uId = paramOrUserId;
      act = action || "UNKNOWN_ACTION";
      res = resource || "Broker";
      det = details;
    }

    await db.auditLog.create({
      data: {
        userId: uId,
        action: act,
        resource: res,
        details: det as any,
      },
    });
  } catch (err) {
    console.error(`[AuditLog] Failed to record broker action:`, err);
  }
}

/**
 * Central helper to notify platform administrators & founders
 */
export async function notifyAdmins(params: {
  title: string;
  message: string;
  link: string;
  type?: "SYSTEM" | "ACTIVITY" | "ALERT";
}) {
  try {
    const adminUsers = await db.userRole.findMany({
      where: { role: { name: { in: ["ADMIN", "FOUNDER", "CO_FOUNDER"] } } },
      select: { userId: true },
    });
    const recipientIds = [...new Set(adminUsers.map((u) => u.userId))];

    if (recipientIds.length > 0) {
      await db.notification.createMany({
        data: recipientIds.map((userId) => ({
          userId,
          type: (params.type || "SYSTEM") as any,
          title: params.title,
          message: params.message,
          link: params.link,
        })),
      });
    }
  } catch (err) {
    console.error("[notifyAdmins] Failed to dispatch admin notifications:", err);
  }
}

/**
 * Broker Idempotency Check.
 * Returns true if duplicate submission, false if clean.
 */
export function checkIdempotency(
  keyOrReq: string | Request,
  actionOrTtl?: string | number,
  keyDetails?: string
): boolean {
  let finalKey: string;
  let ttlMs = 2500;

  if (typeof keyOrReq === "string") {
    finalKey = keyOrReq;
    if (typeof actionOrTtl === "number") ttlMs = actionOrTtl;
  } else {
    finalKey = `${keyOrReq.user!.id}:${actionOrTtl || "action"}:${keyDetails || "broker"}`;
  }

  try {
    foundationCheckIdempotency(finalKey, ttlMs);
    return false;
  } catch (err) {
    return true;
  }
}

/**
 * Broker Rate Limit Check.
 * Throws ApiError(429) if exceeded.
 */
export function checkRateLimit(
  keyOrReq: string | Request,
  actionOrMax?: string | number,
  maxRequestsOrWindow?: number,
  windowSeconds?: number
): void {
  let finalKey: string;
  let maxReq = 10;
  let windowSec = 60;

  if (typeof keyOrReq === "string") {
    finalKey = keyOrReq;
    if (typeof actionOrMax === "number") maxReq = actionOrMax;
    if (typeof maxRequestsOrWindow === "number") windowSec = maxRequestsOrWindow;
  } else {
    finalKey = `${keyOrReq.user!.id}:${actionOrMax || "action"}`;
    if (typeof maxRequestsOrWindow === "number") maxReq = maxRequestsOrWindow;
    if (typeof windowSeconds === "number") windowSec = windowSeconds;
  }

  foundationCheckRateLimit(finalKey, maxReq, windowSec);
}

export {
  apiSuccess,
  apiError,
  parseBody,
  getPagination,
};

export { ApiError, handleApiError } from "@/lib/api-error";

