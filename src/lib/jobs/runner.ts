import { accepted, isDocumentMail, sensitiveMail } from "../email/delivery";
import { db } from "@/lib/db";
import { cleanupInactiveUsers } from "./cleanup-inactive-users";
import { Prisma } from "@prisma/client";

const mailTypes = ["EMAIL_RETRY", "SEND_EMAIL", "CONTRACT_DELIVERY"];
class PermanentJobFailure extends Error {}

export class JobRunner {
  static async enqueue(jobType: string, payload?: unknown, scheduledAt?: Date) {
    return db.backgroundJob.create({
      data: {
        jobType,
        payload: (payload as Prisma.InputJsonValue) ?? Prisma.JsonNull,
        scheduledAt: scheduledAt || new Date(),
        status: "PENDING",
      },
    });
  }

  static async processPending(mailOnly = false) {
    const now = new Date();
    // A terminated Worker cannot release its claim. Only recover stale mail claims.
    const stale = new Date(now.getTime() - 15 * 60_000);
    const eligible = {
      OR: [
        { status: "PENDING", scheduledAt: { lte: now } },
        { status: "PROCESSING", startedAt: { lt: stale }, jobType: { in: mailTypes } },
      ],
    };
    const pendingJobs = await db.backgroundJob.findMany({
      where: {
        ...eligible,
        ...(mailOnly ? { jobType: { in: mailTypes } } : {}),
      },
      orderBy: { scheduledAt: "asc" },
      take: mailOnly ? 5 : 20,
    });

    const results = [];
    for (const job of pendingJobs) {
      const claimed = await db.backgroundJob.updateMany({
        where: { id: job.id, attempts: job.attempts, ...eligible },
        data: { status: "PROCESSING", startedAt: new Date(), attempts: { increment: 1 } },
      });
      if (!claimed.count) continue;

      try {
        if (mailTypes.includes(job.jobType) && (job.attempts >= job.maxAttempts ||
            now.getTime() - job.createdAt.getTime() > 24 * 60 * 60_000)) {
          throw new PermanentJobFailure("Expired email job. Reissue from the original record.");
        }
        switch (job.jobType) {
          // ─── Existing ──────────────────────────────────────────────────
          case "INACTIVE_USER_CLEANUP":
            await cleanupInactiveUsers();
            break;

          // ─── Phase 6: Email dispatch & retry ───────────────────────────
          case "CONTRACT_DELIVERY": {
            const { id, sentAt, appUrl } = job.payload as { id: string; sentAt: string; appUrl: string };
            const { retryContractDelivery } = await import("../contracts/send");
            await retryContractDelivery(id, sentAt, appUrl);
            break;
          }

          case "SEND_EMAIL":
          case "EMAIL_RETRY": {
            const p = job.payload as any;
            if (typeof p?.to !== "string" || typeof p.templateKey !== "string" ||
                sensitiveMail(p.templateKey, p) || isDocumentMail(p.templateKey) || p.attachments) {
              throw new PermanentJobFailure("Invalid or sensitive legacy mail job. Reissue from the original record.");
            }
            const { sendTransactionalEmail } = await import("@/lib/email/service");
            const result = await sendTransactionalEmail({
              to: p.to, templateKey: p.templateKey, variables: p.variables, replyTo: p.replyTo,
              eventKey: p.idempotencyKey || p.eventKey || "job:" + job.id,
              metadata: { ...p.metadata, retried: true }, fromQueue: true,
            });
            if (!accepted(result)) {
              if (!result || !("retryable" in result && result.retryable)) {
                throw new PermanentJobFailure("Email rejected. Check the provider and send log.");
              }
              throw new Error("Transient email delivery failure.");
            }
            break;
          }

          // ─── Phase 6: Reminder check ────────────────────────────────────
          case "REMINDER_CHECK": {
            const now = new Date();
            const upcomingReminders = await db.reminder.findMany({
              where: {
                dueAt: { gte: now, lte: new Date(now.getTime() + 60 * 60_000) },
                status: "PENDING",
              },
              include: { user: true },
            });

            for (const reminder of upcomingReminders) {
              try {
                const { NotificationService } = await import("@/lib/events/bus");
                await NotificationService.create({
                  userId: reminder.userId,
                  type: "REMINDER",
                  title: `Reminder: ${reminder.title}`,
                  message: reminder.description || reminder.title,
                  entityType: "REMINDER",
                  entityId: reminder.id,
                  dedupKey: `REMINDER::${reminder.id}::${now.toISOString().slice(0, 13)}`,
                });
              } catch (e: unknown) {
                console.error(`[JobRunner] REMINDER_CHECK failed for ${reminder.id}:`, (e as Error).message);
              }
            }
            break;
          }

          // ─── Phase 6: Publish scheduled announcements ───────────────────
          case "ANNOUNCEMENT_PUBLISH": {
            const now = new Date();
            const toPublish = await db.announcement.findMany({
              where: {
                status: "SCHEDULED",
                publishAt: { lte: now },
              },
            });

            for (const ann of toPublish) {
              await db.announcement.update({
                where: { id: ann.id },
                data: { status: "PUBLISHED" },
              });
            }

            // Expire overdue announcements
            await db.announcement.updateMany({
              where: {
                status: "PUBLISHED",
                expiresAt: { not: null, lte: now },
              },
              data: { status: "EXPIRED" },
            });
            break;
          }

          // ─── Phase 6: Follow-up reminders ───────────────────────────────
          case "FOLLOWUP_REMINDER": {
            const now = new Date();
            const overdueFollowUps = await db.followUp.findMany({
              where: {
                dueAt: { lte: now },
                status: { in: ["UPCOMING", "DUE"] },
              },
              include: { assignedTo: true, lead: true },
            });

            for (const fu of overdueFollowUps) {
              if (!fu.assignedToId) continue;
              try {
                const { NotificationService } = await import("@/lib/events/bus");
                await NotificationService.create({
                  userId: fu.assignedToId,
                  type: "FOLLOW_UP_DUE",
                  title: `Follow-up Due: ${fu.type}`,
                  message: fu.lead
                    ? `Follow-up with ${fu.lead.name} is due.`
                    : "Your scheduled follow-up is now due.",
                  entityType: "FOLLOW_UP",
                  entityId: fu.id,
                  priority: "HIGH",
                  dedupKey: `FOLLOWUP::${fu.id}::${now.toISOString().slice(0, 10)}`,
                });
              } catch (e: unknown) {
                console.error(`[JobRunner] FOLLOWUP_REMINDER failed for ${fu.id}:`, (e as Error).message);
              }
            }
            break;
          }

          // ─── Attendance: EOD Incomplete Hours Reconciliation & Alerts ───
          case "ATTENDANCE_CUTOFF_CHECK": {
            const p = job.payload as any;
            const targetDate = p?.date ? new Date(p.date) : new Date();
            const { AttendanceService } = await import("@/lib/services/attendance.service");
            await AttendanceService.processCutoffAlerts(targetDate);
            break;
          }

          // ─── Task Deadline Reminders ────────────────────────────────────
          case "TASK_DEADLINE_CHECK": {
            const now = new Date();
            const next24h = new Date(now.getTime() + 24 * 60 * 60_000);
            const dueTasks = await db.task.findMany({
              where: {
                dueDate: { gte: now, lte: next24h },
                status: { in: ["TODO", "IN_PROGRESS", "BLOCKED"] },
              },
              include: { user: true, project: true },
            });

            for (const task of dueTasks) {
              if (!task.userId) continue;
              try {
                const { NotificationService } = await import("@/lib/events/bus");
                await NotificationService.create({
                  userId: task.userId,
                  type: "TASK_DEADLINE_APPROACHING",
                  title: `Task Due Soon: ${task.title}`,
                  message: `Task "${task.title}" is due on ${task.dueDate?.toLocaleDateString() || "today"}.`,
                  link: "/employee/tasks",
                  entityType: "TASK",
                  entityId: task.id,
                  priority: "HIGH",
                  dedupKey: `TASK_DUE::${task.id}::${now.toISOString().slice(0, 10)}`,
                });
              } catch (e: unknown) {
                console.error(`[JobRunner] TASK_DEADLINE_CHECK failed for task ${task.id}:`, (e as Error).message);
              }
            }
            break;
          }

          // ─── Milestone Deadline Reminders ────────────────────────────────
          case "MILESTONE_DEADLINE_CHECK": {
            const now = new Date();
            const next48h = new Date(now.getTime() + 48 * 60 * 60_000);
            const dueMilestones = await db.partnerProjectMilestone.findMany({
              where: {
                targetDate: { gte: now, lte: next48h },
                status: { in: ["NOT_STARTED", "IN_PROGRESS"] },
              },
              include: { partnerProject: true },
            });

            for (const m of dueMilestones) {
              try {
                const members = await db.partnerProjectMember.findMany({
                  where: { partnerProjectId: m.partnerProjectId },
                });
                const { NotificationService } = await import("@/lib/events/bus");
                for (const member of members) {
                  await NotificationService.create({
                    userId: member.userId,
                    type: "MILESTONE_DEADLINE_APPROACHING",
                    title: `Milestone Due Soon: ${m.title}`,
                    message: `Milestone "${m.title}" for ${m.partnerProject?.projectName || "project"} is due on ${m.targetDate?.toLocaleDateString() || "soon"}.`,
                    link: `/client/projects/${m.partnerProjectId}`,
                    entityType: "MILESTONE",
                    entityId: m.id,
                    priority: "HIGH",
                    dedupKey: `MILESTONE_DUE::${m.id}::${member.userId}::${now.toISOString().slice(0, 10)}`,
                  });
                }
              } catch (e: unknown) {
                console.error(`[JobRunner] MILESTONE_DEADLINE_CHECK failed for milestone ${m.id}:`, (e as Error).message);
              }
            }
            break;
          }

          default:
            console.warn(`[JobRunner] Unknown job type: ${job.jobType}`);
        }

        await db.backgroundJob.update({
          where: { id: job.id },
          data: { status: "COMPLETED", completedAt: new Date(), error: null },
        });
        results.push({ id: job.id, status: "COMPLETED", jobType: job.jobType });
      } catch (err: unknown) {
        const isFailed = err instanceof PermanentJobFailure || job.attempts + 1 >= job.maxAttempts;
        const msg = mailTypes.includes(job.jobType) && !(err instanceof PermanentJobFailure)
          ? "Mail job failed. Check the delivery log." : err instanceof Error ? err.message : String(err);
        await db.backgroundJob.update({
          where: { id: job.id },
          data: {
            status: isFailed ? "FAILED" : "PENDING",
            error: msg,
            scheduledAt: isFailed ? undefined : new Date(Date.now() + Math.min(60, 5 * 2 ** job.attempts) * 60_000),
          },
        });
        results.push({ id: job.id, status: isFailed ? "FAILED" : "RETRY", jobType: job.jobType, error: msg });
      }
    }
    return results;
  }
}
