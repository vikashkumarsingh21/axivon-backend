import { Router, Request, Response } from "express";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth } from "../../middleware/auth";
import { normalizeRole } from "../../lib/auth/roles";

export const activityRouter = Router();

activityRouter.use(requireAuth);

const STAFF_ROLES = new Set([
  "ADMIN",
  "FOUNDER",
  "CO_FOUNDER",
  "EXECUTIVE",
  "DEPARTMENT_MANAGER",
  "MANAGER",
  "FINANCE",
]);

/**
 * GET /api/v1/activity?entityType=LEAD|PROJECT|BROKER_PAYOUT&entityId=...&limit=30
 */
activityRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, "Authentication required.");

    const role = normalizeRole(req.user?.role || "");
    const entityType = String(req.query.entityType || "").trim().toUpperCase();
    const entityId = String(req.query.entityId || "").trim();
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "30"), 10)));

    if (!entityType || !entityId) {
      throw new ApiError(400, "entityType and entityId are required.");
    }

    if (!STAFF_ROLES.has(role)) {
      if (role === "BROKER" || role === "BUSINESS_PARTNER") {
        const profile = await db.brokerProfile.findUnique({
          where: { userId },
          select: { id: true },
        });
        if (!profile) {
          throw new ApiError(403, "Forbidden.");
        }

        if (entityType === "BROKER_PAYOUT" || entityType === "BROKER_KYC") {
          if (entityId !== profile.id) {
            throw new ApiError(403, "Forbidden: Cannot view another broker's activity.");
          }
        } else if (entityType === "LEAD") {
          const lead = await db.lead.findFirst({
            where: { id: entityId, brokerProfileId: profile.id },
            select: { id: true },
          });
          if (!lead) throw new ApiError(403, "Forbidden.");
        } else if (entityType === "PROJECT") {
          const project = await db.project.findFirst({
            where: { id: entityId, brokerProfileId: profile.id },
            select: { id: true },
          });
          if (!project) throw new ApiError(403, "Forbidden.");
        } else {
          throw new ApiError(403, "Forbidden.");
        }
      } else if (role === "CLIENT") {
        if (entityType !== "PROJECT") {
          throw new ApiError(403, "Forbidden.");
        }
        const project = await db.project.findFirst({
          where: {
            id: entityId,
            OR: [
              { clientUserId: userId },
              { client: { userId } },
              ...(req.user?.email ? [{ client: { email: req.user.email } }] : []),
            ],
          },
          select: { id: true },
        });
        if (!project) throw new ApiError(403, "Forbidden.");
      } else {
        throw new ApiError(403, "Forbidden.");
      }
    }

    const items = await db.activity.findMany({
      where: {
        entityType,
        entityId,
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        summary: true,
        metadata: true,
        createdAt: true,
        actor: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    });

    res.status(200).json({
      success: true,
      data: items,
    });
  })
);
