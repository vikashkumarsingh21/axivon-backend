import type { Request } from "express";
import { z } from "zod";
import { ApiError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth/permissions";
import { sendTransactionalEmail } from "@/lib/email/service";
import { getEmailConfig, isEmailTestMode } from "@/lib/email/config";
import { verifyEmailTransport } from "@/lib/email/transport";

export async function POST(req: Request) {
  if (!req.user?.id) throw new ApiError(401, "Unauthorized");
  await requirePermission(req.user.id, "admin:access");
  const config = getEmailConfig();
  const health = await verifyEmailTransport();
  if (!health.configured) return Response.json({ success: false, message: health.message }, { status: 503 });
  const test = isEmailTestMode();
  const recipient = z.string().trim().email().parse(
    test ? config.testRecipient : req.body?.recipient || config.internalNotificationEmail,
  );
  const record = await sendTransactionalEmail({
    to: recipient,
    templateKey: "MAIL_DIAGNOSTIC",
    variables: {
      title: "Axivon email delivery check",
      message: "This is a delivery test from Axivon Technologies. No action is required. Sent " + new Date().toISOString(),
    },
    metadata: { initiatedBy: req.user.id, testRun: true },
    maxRetries: 0,
  });
  const ok = record?.status === "SENT" || record?.status === "TEST";
  const error = record && "emailError" in record ? record.emailError : null;
  return Response.json({
    success: ok,
    message: ok
      ? `${health.provider} accepted a ${test ? "redirected " : ""}test for ${recipient}. Check the inbox and spam folder to confirm receipt.`
      : error || "The provider did not accept the test.",
    delivery: { recipientUsed: recipient, status: record?.status ?? "FAILED", provider: health.provider, isTestMode: test },
  }, { status: ok ? 200 : 502, headers: { "Cache-Control": "no-store" } });
}
