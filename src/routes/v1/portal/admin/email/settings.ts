import type { Request } from "express";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth/permissions";
import { getEmailConfig } from "@/lib/email/config";
import { verifyEmailTransport } from "@/lib/email/transport";

export async function GET(req: Request) {
  const adminId = req.user!.id;
  if (!adminId) throw new ApiError(401, "Unauthorized");
  await requirePermission(adminId, "admin:access");

  const config = getEmailConfig();
  const transportHealth = await verifyEmailTransport();

  // Query Delivery Metrics from db.emailLog
  const [totalSent, totalFailed, recentLogs, queuedCount] = await Promise.all([
    db.emailLog.count({ where: { status: "SENT" } }),
    db.emailLog.count({ where: { status: "FAILED" } }),
    db.emailLog.findMany({
      take: 30,
      orderBy: { sentAt: "desc" },
      select: {
        id: true,
        toEmail: true,
        templateKey: true,
        status: true,
        error: true,
        metadata: true,
        sentAt: true,
      },
    }),
    db.backgroundJob.count({
      where: {
        jobType: { in: ["SEND_EMAIL", "EMAIL_RETRY", "CONTRACT_DELIVERY"] },
        status: { in: ["PENDING", "PROCESSING"] },
      },
    }),
  ]);

  // Mask sensitive recipient patterns while preserving safe provider HTTP & transport details
  const SAFE_MAIL_ERROR_RE =
    /^(?:(?:resend|brevo|webhook)\s+(?:HTTP\s+\d{3}|request\s+(?:failed|timed out))|HTTP\s+\d{3}:|RESEND_API_KEY is not configured|SMTP|Provider did not|No usable mail|Sending is disabled|Credentials and attachments|Invalid email recipient|Missing or invalid email attachment)/i;
  const sanitizedLogs = recentLogs.map((log) => {
    const meta = (log.metadata as Record<string, unknown>) || {};
    const cleanedError = log.error
      ? log.error.replace(/(password|token|secret|key|Bearer)=?\s*[^\s&]+/gi, "[REDACTED]")
      : null;
    return {
      id: log.id,
      toEmail: log.toEmail,
      templateKey: log.templateKey,
      status: log.status,
      error: cleanedError && SAFE_MAIL_ERROR_RE.test(cleanedError)
        ? cleanedError
        : cleanedError
          ? "Review the provider delivery log."
          : null,
      sentAt: log.sentAt,
      provider: meta.provider || "default",
      isTestMode: !!meta.isTestMode,
    };
  });

  return Response.json({
    success: true,
    settings: {
      provider: config.provider,
      senderName: config.senderName,
      senderEmail: config.senderEmail,
      replyTo: config.replyTo,
      internalNotificationRecipient: config.internalNotificationEmail,
      emailMode: config.emailMode,
      testRecipient: config.testRecipient,
      timezone: config.timezone,
    },
    health: transportHealth,
    metrics: {
      totalSent,
      totalFailed,
      totalQueued: queuedCount,
    },
    recentLogs: sanitizedLogs,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
