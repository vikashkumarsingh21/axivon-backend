import { db } from "../db";
import { logStructured } from "../observability";

export type AuditEntityType =
  | "LEAD"
  | "PROJECT"
  | "CONTRACT"
  | "PAYMENT"
  | "BROKER_KYC"
  | "BROKER_COMMISSION"
  | "BROKER_PAYOUT";

export interface RecordActivityInput {
  actorId?: string | null;
  action: string;
  entityType: AuditEntityType | string;
  entityId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

/**
 * Records a structured business event into `Activity` for entity timelines.
 * Best-effort so secondary logging never breaks primary mutations.
 */
export async function recordEntityActivity(input: RecordActivityInput): Promise<void> {
  try {
    await db.activity.create({
      data: {
        actorId: input.actorId || null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId || null,
        summary: input.summary,
        metadata: (input.metadata || {}) as any,
      },
    });
  } catch (err) {
    logStructured("warn", "activity.record_failed", {
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface CreateInAppNotificationInput {
  userId: string;
  type: string;
  title: string;
  message: string;
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  priority?: "LOW" | "NORMAL" | "HIGH" | "URGENT";
  dedupKey?: string | null;
}

/**
 * Creates a database-backed in-app notification for a specific user.
 */
export async function createInAppNotification(
  input: CreateInAppNotificationInput
): Promise<void> {
  try {
    if (input.dedupKey) {
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const existing = await db.notification.findFirst({
        where: {
          userId: input.userId,
          dedupKey: input.dedupKey,
          createdAt: { gte: oneDayAgo },
        },
        select: { id: true },
      });
      if (existing) return;
    }

    await db.notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link || null,
        entityType: input.entityType || null,
        entityId: input.entityId || null,
        priority: input.priority || "NORMAL",
        dedupKey: input.dedupKey || null,
      },
    });
  } catch (err) {
    logStructured("warn", "notification.create_failed", {
      userId: input.userId,
      type: input.type,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Notifies active Admin / Founder / Co-Founder / Executive users in-app.
 */
export async function notifyAdminsInApp(
  input: Omit<CreateInAppNotificationInput, "userId">
): Promise<void> {
  try {
    const admins = await db.user.findMany({
      where: {
        status: "ACTIVE",
        userRoles: {
          some: {
            role: {
              name: { in: ["ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"] },
            },
          },
        },
      },
      select: { id: true },
      take: 15,
    });

    if (admins.length === 0) return;

    await Promise.all(
      admins.map((admin) =>
        createInAppNotification({
          ...input,
          userId: admin.id,
          dedupKey: input.dedupKey ? `${input.dedupKey}:${admin.id}` : null,
        })
      )
    );
  } catch (err) {
    logStructured("warn", "notification.notify_admins_failed", {
      type: input.type,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
