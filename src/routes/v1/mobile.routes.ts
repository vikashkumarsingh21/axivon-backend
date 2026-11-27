import { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth } from "../../middleware/auth";

export const mobileRouter = Router();

// ─── 1. PUBLIC MOBILE APP CONFIG (GET /api/v1/mobile/config) ────────────────
/**
 * Public configuration endpoint for native Kotlin Android & iOS clients.
 * Handles force-updates, maintenance gates, and initial environment flags.
 */
mobileRouter.get(
  "/config",
  asyncHandler(async (req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      ok: true,
      data: {
        minAndroidVersion: process.env.MOBILE_MIN_ANDROID_VERSION || "1.0.0",
        minAndroidBuildCode: parseInt(process.env.MOBILE_MIN_ANDROID_BUILD || "10", 10),
        latestAndroidVersion: process.env.MOBILE_LATEST_ANDROID_VERSION || "1.0.4",
        latestAndroidBuildCode: parseInt(process.env.MOBILE_LATEST_ANDROID_BUILD || "14", 10),
        forceUpdate: process.env.MOBILE_FORCE_UPDATE === "true",
        maintenanceMode: process.env.MAINTENANCE_MODE === "true",
        maintenanceMessage:
          process.env.MAINTENANCE_MESSAGE ||
          "Axivon systems are undergoing scheduled maintenance. Please check back shortly.",
        playStoreUrl:
          process.env.PLAY_STORE_URL ||
          "https://play.google.com/store/apps/details?id=com.axivon.app",
        supportEmail: "support@axivontech.in",
        apiBaseUrl: process.env.API_BASE_URL || "https://api.axivontech.in/api/v1",
        environment: process.env.NODE_ENV || "production",
        features: {
          biometricsEnabled: true,
          offlineSyncEnabled: true,
          fcmPushEnabled: true,
          attendanceGeoFencing: true,
        },
      },
    });
  })
);

// ─── 2. MOBILE BOOTSTRAP (GET /api/v1/mobile/bootstrap) ──────────────────────
/**
 * Fast unified bootstrap payload called on Android Kotlin app launch.
 * Consolidates user profile, permissions, unread badges, and daily attendance
 * to minimize battery and mobile network requests.
 */
mobileRouter.get(
  "/bootstrap",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;

    const [dbUser, unreadNotificationsCount, unreadChatCount] = await Promise.all([
      db.user.findUnique({
        where: { id: user.id },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          avatarUrl: true,
          department: true,
          designation: true,
          employeeId: true,
          status: true,
          userRoles: {
            include: {
              role: {
                include: {
                  rolePermissions: {
                    include: {
                      permission: true,
                    },
                  },
                },
              },
            },
          },
        },
      }),
      db.notification.count({
        where: { userId: user.id, isRead: false },
      }),
      db.teamMessage.count({
        where: {
          conversation: {
            participants: {
              some: { userId: user.id },
            },
          },
          senderId: { not: user.id },
        },
      }),
    ]);

    if (!dbUser) {
      throw new ApiError(404, "User account not found");
    }

    // Deduplicate permission names
    const permissions = Array.from(
      new Set(
        dbUser.userRoles.flatMap((ur) =>
          ur.role.rolePermissions.map((rp) => rp.permission.name)
        )
      )
    );

    // Compute today's attendance status for staff/employees
    let todayAttendanceStatus: {
      hasPunchedIn: boolean;
      hasPunchedOut: boolean;
      punchInTime: string | null;
      punchOutTime: string | null;
      totalMinutesWorked: number;
      status: string;
    } | null = null;

    const isStaffRole = [
      "EMPLOYEE",
      "DEVELOPER",
      "LEAD_DEVELOPER",
      "HR",
      "FINANCE",
      "MANAGER",
      "DEPARTMENT_MANAGER",
      "ADMIN",
      "FOUNDER",
      "CO_FOUNDER",
    ].includes(user.role);

    if (isStaffRole) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      const attendance = await db.attendance.findFirst({
        where: {
          userId: user.id,
          date: {
            gte: today,
            lt: tomorrow,
          },
        },
        orderBy: { createdAt: "desc" },
      });

      if (attendance) {
        todayAttendanceStatus = {
          hasPunchedIn: !!attendance.checkInAt,
          hasPunchedOut: !!attendance.checkOutAt,
          punchInTime: attendance.checkInAt ? attendance.checkInAt.toISOString() : null,
          punchOutTime: attendance.checkOutAt ? attendance.checkOutAt.toISOString() : null,
          totalMinutesWorked:
            attendance.netMinutes || attendance.totalMinutes || attendance.grossMinutes || 0,
          status: attendance.status || "PRESENT",
        };
      } else {
        todayAttendanceStatus = {
          hasPunchedIn: false,
          hasPunchedOut: false,
          punchInTime: null,
          punchOutTime: null,
          totalMinutesWorked: 0,
          status: "NOT_PUNCHED_IN",
        };
      }
    }

    res.status(200).json({
      success: true,
      ok: true,
      data: {
        profile: {
          id: dbUser.id,
          name: dbUser.name,
          email: dbUser.email,
          phone: dbUser.phone,
          avatarUrl: dbUser.avatarUrl,
          department: dbUser.department,
          designation: dbUser.designation,
          employeeId: dbUser.employeeId,
          status: dbUser.status,
        },
        role: user.role,
        permissions,
        unreadNotificationsCount,
        unreadChatCount,
        todayAttendanceStatus,
      },
    });
  })
);

// ─── 3. REGISTER / UPSERT FCM DEVICE TOKEN (POST /api/v1/mobile/device-token) ─
const deviceTokenSchema = z.object({
  token: z.string().min(10, "Valid device push token is required"),
  platform: z.enum(["ANDROID", "IOS"]).default("ANDROID"),
  deviceName: z.string().optional(),
  appVersion: z.string().optional(),
});

mobileRouter.post(
  "/device-token",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const parsed = deviceTokenSchema.parse(req.body || {});

    const device = await db.deviceToken.upsert({
      where: { token: parsed.token },
      create: {
        userId: user.id,
        token: parsed.token,
        platform: parsed.platform,
        deviceName: parsed.deviceName,
        appVersion: parsed.appVersion,
        isActive: true,
        lastActiveAt: new Date(),
      },
      update: {
        userId: user.id,
        platform: parsed.platform,
        deviceName: parsed.deviceName || undefined,
        appVersion: parsed.appVersion || undefined,
        isActive: true,
        lastActiveAt: new Date(),
      },
    });

    res.status(200).json({
      success: true,
      ok: true,
      message: "Device push token registered successfully.",
      data: {
        id: device.id,
        platform: device.platform,
        isActive: device.isActive,
      },
    });
  })
);

// ─── 4. DEACTIVATE DEVICE TOKEN (DELETE /api/v1/mobile/device-token) ──────────
mobileRouter.delete(
  "/device-token",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const token = (req.body?.token || req.query.token) as string | undefined;

    if (token) {
      await db.deviceToken.updateMany({
        where: {
          token,
          userId: user.id,
        },
        data: { isActive: false },
      });
    } else {
      // Deactivate all devices for this user
      await db.deviceToken.updateMany({
        where: { userId: user.id },
        data: { isActive: false },
      });
    }

    res.status(200).json({
      success: true,
      ok: true,
      message: "Device push token unregistered successfully.",
    });
  })
);

// ─── 5. DIRECT-TO-R2 PRESIGNED MEDIA UPLOAD (POST /api/v1/mobile/uploads/presign) ─
const presignUploadSchema = z.object({
  fileName: z.string().min(1, "fileName is required"),
  contentType: z.string().min(1, "contentType is required"),
  folder: z.enum(["avatars", "chat", "slips", "documents", "general"]).default("general"),
});

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

mobileRouter.post(
  "/uploads/presign",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const body = presignUploadSchema.parse(req.body || {});

    const contentType = body.contentType.toLowerCase().trim();
    if (!ALLOWED_MIME_TYPES.has(contentType)) {
      throw new ApiError(
        400,
        `File type '${contentType}' is not permitted. Only images, PDFs, and Office documents are allowed.`
      );
    }

    // Sanitize file name extension
    const cleanFileName = body.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    const storageKey = `mobile/${body.folder}/${user.id}/${uniquePrefix}-${cleanFileName}`;

    const { getSignedUploadUrl } = await import("../../lib/storage/object-storage");
    const presigned = await getSignedUploadUrl(storageKey, contentType, 300);

    res.status(200).json({
      success: true,
      ok: true,
      data: {
        uploadUrl: presigned.uploadUrl,
        publicUrl: presigned.publicUrl,
        key: presigned.key,
        expiresIn: presigned.expiresIn,
      },
    });
  })
);

// Fallback direct upload endpoint for local development environment
mobileRouter.put(
  "/uploads/direct",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const key = (req.query.key as string) || `mobile/general/${Date.now()}.bin`;
    const cleanKey = key.replace(/^\/+/, "");
    const { uploadFile } = await import("../../lib/storage/object-storage");

    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      try {
        const buffer = Buffer.concat(chunks);
        const result = await uploadFile({
          key: cleanKey,
          buffer,
          contentType: req.headers["content-type"] || "application/octet-stream",
          isPublic: true,
        });
        res.status(200).json({ success: true, ok: true, data: result });
      } catch (err: any) {
        res.status(500).json({ success: false, ok: false, error: err.message });
      }
    });
  })
);

// ─── 6. ACTIVE SESSIONS & DEVICE MANAGEMENT ─────────────────────────────────
/**
 * GET /api/v1/mobile/sessions
 * Lists all active RefreshToken sessions & DeviceToken registrations for the logged-in user.
 */
mobileRouter.get(
  "/sessions",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const now = new Date();

    const [refreshTokens, deviceTokens] = await Promise.all([
      db.refreshToken.findMany({
        where: {
          userId: user.id,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          deviceInfo: true,
          createdAt: true,
          expiresAt: true,
        },
      }),
      db.deviceToken.findMany({
        where: {
          userId: user.id,
          isActive: true,
        },
        orderBy: { lastActiveAt: "desc" },
        select: {
          id: true,
          platform: true,
          deviceName: true,
          appVersion: true,
          lastActiveAt: true,
        },
      }),
    ]);

    // Map sessions
    const sessions = refreshTokens.map((rt, index) => {
      // Find matching device token if available
      const matchedDevice = deviceTokens[index] || null;
      return {
        id: rt.id,
        deviceInfo: rt.deviceInfo || matchedDevice?.deviceName || "Mobile / Web Device",
        platform: matchedDevice?.platform || "UNKNOWN",
        appVersion: matchedDevice?.appVersion || null,
        createdAt: rt.createdAt,
        lastActiveAt: matchedDevice?.lastActiveAt || rt.createdAt,
        isCurrent: index === 0, // Most recent session
      };
    });

    res.status(200).json({
      success: true,
      ok: true,
      data: {
        sessions,
        totalActiveSessions: sessions.length,
      },
    });
  })
);

/**
 * DELETE /api/v1/mobile/sessions/:id
 * Revokes a specific device session (strictly scoped to req.user.id).
 */
mobileRouter.delete(
  "/sessions/:id",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const { id } = req.params;

    const tokenRecord = await db.refreshToken.findFirst({
      where: { id, userId: user.id },
    });

    if (!tokenRecord) {
      throw new ApiError(404, "Session not found or already revoked.");
    }

    await db.refreshToken.update({
      where: { id },
      data: { revokedAt: new Date() },
    });

    res.status(200).json({
      success: true,
      ok: true,
      message: "Session revoked successfully.",
    });
  })
);

/**
 * POST /api/v1/mobile/sessions/revoke-all
 * Logs out all other devices cleanly.
 */
mobileRouter.post(
  "/sessions/revoke-all",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const now = new Date();

    // Revoke all active refresh tokens for this user
    await db.refreshToken.updateMany({
      where: {
        userId: user.id,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
      },
    });

    // Deactivate push devices
    await db.deviceToken.updateMany({
      where: { userId: user.id },
      data: { isActive: false },
    });

    res.status(200).json({
      success: true,
      ok: true,
      message: "All device sessions have been revoked successfully.",
    });
  })
);

// ─── 7. MOBILE NOTIFICATIONS INBOX ──────────────────────────────────────────
/**
 * GET /api/v1/mobile/notifications
 * Cursor-paginated (?cursor=&limit=20) notifications feed + unreadCount.
 */
mobileRouter.get(
  "/notifications",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const limit = Math.min(parseInt((req.query.limit as string) || "20", 10), 50);
    const cursor = req.query.cursor as string | undefined;

    const [items, unreadCount] = await Promise.all([
      db.notification.findMany({
        where: { userId: user.id },
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        orderBy: { createdAt: "desc" },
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
        where: { userId: user.id, isRead: false },
      }),
    ]);

    let nextCursor: string | null = null;
    let paginatedItems = items;
    if (items.length > limit) {
      const nextItem = items.pop();
      nextCursor = items[items.length - 1]?.id || null;
    }

    res.status(200).json({
      success: true,
      ok: true,
      data: {
        items: paginatedItems,
        nextCursor,
        unreadCount,
      },
    });
  })
);

/**
 * PATCH /api/v1/mobile/notifications/read-all
 * Marks all notifications read in 1 query.
 */
mobileRouter.patch(
  "/notifications/read-all",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const now = new Date();

    const result = await db.notification.updateMany({
      where: {
        userId: user.id,
        isRead: false,
      },
      data: {
        isRead: true,
        readAt: now,
      },
    });

    res.status(200).json({
      success: true,
      ok: true,
      message: "All notifications marked as read.",
      count: result.count,
    });
  })
);

// ─── 8. MOBILE SYNC METADATA (GET /api/v1/mobile/sync/meta) ─────────────────
/**
 * Lightweight sync metadata endpoint returning latest timestamps.
 * The mobile app checks this to only re-fetch modules that have new data.
 */
mobileRouter.get(
  "/sync/meta",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;

    const [latestNotification, latestMessage, latestTask] = await Promise.all([
      db.notification.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      db.teamMessage.findFirst({
        where: {
          conversation: {
            participants: {
              some: { userId: user.id },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      db.task.findFirst({
        where: { userId: user.id },
        orderBy: { updatedAt: "desc" },
        select: { updatedAt: true },
      }),
    ]);

    res.status(200).json({
      success: true,
      ok: true,
      data: {
        lastNotificationAt: latestNotification?.createdAt || null,
        lastChatMessageAt: latestMessage?.createdAt || null,
        lastTaskUpdateAt: latestTask?.updatedAt || null,
        serverTime: new Date().toISOString(),
      },
    });
  })
);
