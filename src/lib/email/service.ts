import { randomUUID } from "node:crypto";
import { isDocumentMail, logType, sensitiveMail } from "./delivery";
import { db } from "@/lib/db";
import { getEmailConfig, isOutboundEmailConfigured, isEmailTestMode } from "./config";
import {
  deliverEmailMessage,
  verifyEmailTransport,
  DeliveryResult,
  type EmailAttachment,
} from "./transport";
import { renderEmailTemplate } from "./templates";

export interface SendTransactionalEmailOptions {
  to: string;
  templateKey: string;
  variables?: Record<string, any>;
  eventKey?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
  replyTo?: string;
  maxRetries?: number;
  fromQueue?: boolean;
  clientId?: string;
  projectId?: string;
  type?: any; // EmailType
  attachments?: EmailAttachment[];
}

export { isOutboundEmailConfigured, verifyEmailTransport };

/**
 * Primary Centralized Transactional Email Dispatcher for Axivon Technologies.
 * 
 * - Enforces idempotency to prevent duplicate emails from button double-clicks or retries.
 * - Records transactional delivery logs in EmailLog.
 * - Resolves a compatible transport for the current runtime.
 * - Automatic background retry for temporary network/server glitches.
 * - Non-blocking: failures are logged and retried; they never throw uncaught errors to caller.
 */
export async function sendTransactionalEmail(options: SendTransactionalEmailOptions) {
  const {
    to,
    templateKey,
    variables = {},
    eventKey,
    idempotencyKey = eventKey || (typeof options.metadata?.idempotencyKey === "string" ? options.metadata.idempotencyKey : randomUUID()),
    metadata = {},
    replyTo,
  } = options;

  const config = getEmailConfig();
  const normalizedTo = to.trim().toLowerCase();

  if (!normalizedTo || !normalizedTo.includes("@")) return null;
  const confidential = sensitiveMail(templateKey, variables) || sensitiveMail("", metadata);
  const testing = isEmailTestMode();

  // 2. Idempotency Check: Prevent duplicate email dispatch for same business event within 24h
  if (!testing && idempotencyKey && db?.emailLog?.findFirst) {
    try {
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const existing = await db.emailLog.findFirst({
        where: {
          toEmail: normalizedTo,
          templateKey,
          sentAt: { gte: oneDayAgo },
          status: "SENT",
          // Another contract may have been delivered between an initial send and a broker retry.
          metadata: { path: ["idempotencyKey"], equals: idempotencyKey },
        },
        orderBy: { sentAt: "desc" },
      });

      if (existing && existing.metadata && typeof existing.metadata === "object") {
        const meta = existing.metadata as Record<string, unknown>;
        if (!meta.isTestMode && (meta.idempotencyKey === idempotencyKey || meta.eventKey === idempotencyKey)) {

          return existing;
        }
      }
    } catch {
      // Non-fatal if query check fails
    }
  }

  // 3. Render Template (Check custom DB communicationTemplate / emailTemplate first)
  let subject: string;
  let html: string;
  let text: string | undefined;

  let dbTemplate: any = null;
  if (templateKey !== "MAIL_DIAGNOSTIC" && db?.communicationTemplate?.findFirst) {
    try {
      dbTemplate = await db.communicationTemplate.findFirst({
        where: { key: templateKey, isActive: true },
      });
    } catch {
      // ignore
    }
  }
  if (templateKey !== "MAIL_DIAGNOSTIC" && !dbTemplate && db?.emailTemplate?.findUnique) {
    try {
      dbTemplate = await db.emailTemplate.findUnique({
        where: { key: templateKey },
      });
    } catch {
      // ignore
    }
  }

  if (dbTemplate && dbTemplate.subject && (dbTemplate.content || dbTemplate.body)) {
    const rawSubject = dbTemplate.subject;
    const rawContent = dbTemplate.content || dbTemplate.body || "";
    const vars: Record<string, any> = { ...variables, to: normalizedTo };
    subject = rawSubject.replace(/\{\{\s*(\w+)\s*\}\}/g, (_: string, k: string) => (vars[k] !== undefined ? String(vars[k]) : ""));
    html = rawContent.replace(/\{\{\s*(\w+)\s*\}\}/g, (_: string, k: string) => (vars[k] !== undefined ? String(vars[k]) : ""));
    text = html.replace(/<[^>]+>/g, "").trim();
  } else {
    const rendered = renderEmailTemplate(templateKey, {
      ...variables,
      to: normalizedTo,
    });
    subject = rendered.subject;
    html = rendered.html;
    text = rendered.text;
  }

  // 4. Attempt Outbound Delivery
  let deliveryResult: DeliveryResult;
  const blocked = testing && !metadata.testRun && (confidential || options.attachments?.length);
  if (blocked) {
    deliveryResult = { success: false, provider: config.provider, recipientUsed: normalizedTo,
      isTestMode: true, error: "Credentials and attachments cannot be redirected in test mode." };
  } else {
    const send = () => deliverEmailMessage({
      to: normalizedTo, subject, html, text, replyTo, eventKey: idempotencyKey,
      metadata, attachments: options.attachments,
    });
    deliveryResult = await send();
    // Keep credentials and files out of the queue. Retry a temporary rejection in memory.
    if (deliveryResult.retryable && !options.fromQueue && !testing && !metadata.testRun &&
        (confidential || options.attachments?.length) && deliveryResult.provider === "resend" &&
        !deliveryResult.error?.includes("429")) {
      await new Promise(resolve => setTimeout(resolve, 350));
      deliveryResult = await send();
    }
  }

  const sent = deliveryResult.success && !deliveryResult.isTestMode;
  const status = sent ? "SENT" : deliveryResult.success ? "TEST" : "FAILED";
  const failure = deliveryResult.error ?? (deliveryResult.isTestMode ? "Test mode does not deliver to the requested recipient." : null);
  if (!deliveryResult.success) console.warn("[Mail]", deliveryResult.provider, failure);

  // 5. Record Transactional Outbox Log
  let logRecord = null;
  if (db?.emailLog?.create) {
    try {
      const sanitizedError = deliveryResult.error
        ? deliveryResult.error.replace(/(password|token|secret|key)=[^\s&]+/gi, "$1=[REDACTED]")
        : null;

      logRecord = await db.emailLog.create({
        data: {
          toEmail: normalizedTo,
          recipientEmail: normalizedTo,
          templateKey,
          type: logType(options.type ?? metadata?.type),
          clientId: options.clientId || (metadata?.clientId as string) || null,
          projectId: options.projectId || (metadata?.projectId as string) || null,
          providerMessageId: deliveryResult.messageId || null,
          subject,
          status,
          error: sanitizedError,
          metadata: {
            ...(sensitiveMail("", metadata) ? {} : metadata),
            idempotencyKey,
            eventKey,
            provider: deliveryResult.provider,
            messageId: deliveryResult.messageId,
            recipientUsed: deliveryResult.recipientUsed,
            isTestMode: deliveryResult.isTestMode,
            attempts: 1,
          },
        },
      });
    } catch (dbErr: unknown) {
      console.error("[EmailService] Could not record the email delivery status.");
    }
  }

  // 6. Enqueue Background Retry if delivery failed
  // Document routes own the verified attachment and dispatch state. A generic
  // retry job only carries template variables and would send a letter without its PDF.
  if (!deliveryResult.success && deliveryResult.retryable && !options.fromQueue && !testing && !metadata.testRun &&
      !confidential && !isDocumentMail(templateKey) && !options.attachments?.length && options.maxRetries !== 0) {
    try {
      const { JobRunner } = await import("@/lib/jobs/runner");
      await JobRunner.enqueue(
        "EMAIL_RETRY",
        {
          to: normalizedTo,
          templateKey,
          variables,
          idempotencyKey,
          metadata: { ...metadata, logId: logRecord?.id },
          replyTo,
        },
        new Date(Date.now() + 5 * 60 * 1000) // 5 minutes backoff
      );
    } catch {
      console.error("[Mail] Could not schedule the email retry.");
    }
  }

  return logRecord
    ? {
        ...logRecord,
        emailSent: sent,
        retryable: deliveryResult.retryable ?? false,
        emailProvider: deliveryResult.provider,
        emailError: failure,
      }
    : {
        id: null,
        status,
        emailSent: sent,
        retryable: deliveryResult.retryable ?? false,
        emailProvider: deliveryResult.provider,
        emailError: failure,
      };
}

/**
 * Backward compatibility class for existing code that invokes EmailService.send().
 */
export class EmailService {
  static async send(options: {
    to: string;
    templateKey: string;
    variables?: Record<string, any>;
    metadata?: unknown;
    eventKey?: string;
  }) {
    const logRecord = await sendTransactionalEmail({
      to: options.to,
      templateKey: options.templateKey,
      variables: options.variables,
      eventKey: options.eventKey,
      metadata: (options.metadata as Record<string, unknown>) || undefined,
    });

    if (!logRecord || logRecord.status !== "SENT") {
      throw new Error("The email provider did not accept the message for its intended recipient.");
    }
    return logRecord;
  }
}
