import { Router, Request, Response } from "express";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, blockCompletedInternWrites } from "../../middleware/auth";

export const notificationsRouter = Router();

notificationsRouter.use(requireAuth);
notificationsRouter.use(blockCompletedInternWrites);

/**
 * GET /api/v1/notifications/unread-count
 */
notificationsRouter.get(
  "/unread-count",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, "Authentication required.");

    const unreadCount = await db.notification.count({
      where: { userId, isRead: false },
    });

    res.status(200).json({
      success: true,
      unreadCount,
      data: { unreadCount },
    });
  })
);

/**
 * GET /api/v1/notifications
 */
notificationsRouter.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, "Authentication required.");

    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "25"), 10)));
    const unreadOnly = String(req.query.unreadOnly || "") === "true";

    const [items, unreadCount] = await Promise.all([
      db.notification.findMany({
        where: {
          userId,
          ...(unreadOnly ? { isRead: false } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: {
          id: true,
          type: true,
          title: true,
          message: true,
          isRead: true,
          readAt: true,
          link: true,
          entityType: true,
          entityId: true,
          priority: true,
          createdAt: true,
        },
      }),
      db.notification.count({
        where: { userId, isRead: false },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: items,
      unreadCount,
    });
  })
);

/**
 * PATCH /api/v1/notifications/:id/read
 */
notificationsRouter.patch(
  "/:id/read",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, "Authentication required.");

    const existing = await db.notification.findFirst({
      where: { id: req.params.id, userId },
      select: { id: true, isRead: true },
    });

    if (!existing) {
      throw new ApiError(404, "Notification not found.");
    }

    if (!existing.isRead) {
      await db.notification.update({
        where: { id: existing.id },
        data: { isRead: true, readAt: new Date() },
      });
    }

    res.status(200).json({ success: true });
  })
);

/**
 * POST /api/v1/notifications/read-all
 */
notificationsRouter.post(
  "/read-all",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, "Authentication required.");

    await db.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });

    res.status(200).json({ success: true });
  })
);
