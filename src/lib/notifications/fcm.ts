import { db } from "../db";

export interface FcmPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
  imageUrl?: string;
}

export interface FcmSendResult {
  success: boolean;
  successCount: number;
  failureCount: number;
  warning?: string;
}

/**
 * Robust non-blocking Firebase Cloud Messaging (FCM) push notification dispatcher.
 * Gracefully no-ops with a warning if FIREBASE_SERVICE_ACCOUNT_JSON or credentials are not yet set,
 * guaranteeing the server never crashes or hangs on mobile push dispatches.
 */
class FcmNotificationService {
  private isConfigured: boolean = false;
  private hasWarned: boolean = false;

  constructor() {
    this.checkConfiguration();
  }

  private checkConfiguration() {
    const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const projectId = process.env.FIREBASE_PROJECT_ID;
    this.isConfigured = !!(serviceAccount || (projectId && process.env.FIREBASE_CLIENT_EMAIL));
  }

  /**
   * Dispatch push notification to a specific user's active devices.
   */
  async sendToUser(userId: string, payload: FcmPayload): Promise<FcmSendResult> {
    try {
      const activeTokens = await db.deviceToken.findMany({
        where: {
          userId,
          isActive: true,
        },
        select: {
          id: true,
          token: true,
          platform: true,
        },
      });

      if (!activeTokens || activeTokens.length === 0) {
        return { success: true, successCount: 0, failureCount: 0 };
      }

      return this.sendToTokens(
        activeTokens.map((t) => t.token),
        payload
      );
    } catch (error) {
      console.error("[FCM] Error fetching device tokens for user:", userId, error);
      return { success: false, successCount: 0, failureCount: 0, warning: String(error) };
    }
  }

  /**
   * Send push notification to multiple device push tokens.
   */
  async sendToTokens(tokens: string[], payload: FcmPayload): Promise<FcmSendResult> {
    if (!tokens || tokens.length === 0) {
      return { success: true, successCount: 0, failureCount: 0 };
    }

    if (!this.isConfigured) {
      if (!this.hasWarned) {
        console.warn(
          "[FCM Push] Warning: FIREBASE_SERVICE_ACCOUNT_JSON is not configured. Push notification suppressed gracefully."
        );
        this.hasWarned = true;
      }
      return {
        success: true,
        successCount: 0,
        failureCount: 0,
        warning: "FCM not configured, notification recorded in database.",
      };
    }

    try {
      const { sendFcmHttpV1 } = await import("./fcm-v1");
      const result = await sendFcmHttpV1(tokens, {
        title: payload.title,
        body: payload.body,
        target_role: payload.data?.target_role || "ALL",
        channel_type: payload.data?.channel_type || "ENTERPRISE_ALERTS",
        deep_link: payload.data?.link || "",
        data: payload.data,
        imageUrl: payload.imageUrl,
      });

      return {
        success: result.success,
        successCount: result.sentCount,
        failureCount: result.failedCount,
        warning: result.errors?.join("; "),
      };
    } catch (err) {
      console.error("[FCM Push] Failed to deliver push notification:", err);
      return {
        success: false,
        successCount: 0,
        failureCount: tokens.length,
        warning: String(err),
      };
    }
  }

  /**
   * Helper to create a database notification and trigger background FCM dispatch.
   */
  async createAndSend(
    userId: string,
    params: {
      type: string;
      title: string;
      message: string;
      link?: string;
      entityType?: string;
      entityId?: string;
      priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
      data?: Record<string, string>;
    }
  ) {
    try {
      const notification = await db.notification.create({
        data: {
          userId,
          type: params.type,
          title: params.title,
          message: params.message,
          link: params.link,
          entityType: params.entityType,
          entityId: params.entityId,
          priority: params.priority || "NORMAL",
        },
      });

      // Non-blocking push notification trigger
      this.sendToUser(userId, {
        title: params.title,
        body: params.message,
        data: {
          notificationId: notification.id,
          type: params.type,
          entityType: params.entityType || "",
          entityId: params.entityId || "",
          link: params.link || "",
          ...(params.data || {}),
        },
      }).catch((err) => {
        console.error("[FCM Non-blocking Error]:", err);
      });

      return notification;
    } catch (err) {
      console.error("[FCM createAndSend Error]:", err);
      return null;
    }
  }
}

export const fcmService = new FcmNotificationService();
