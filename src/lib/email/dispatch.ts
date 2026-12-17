import { accepted, logType } from "./delivery";
import { sendTransactionalEmail, SendTransactionalEmailOptions } from "./service";
import { getEmailConfig } from "./config";
import { db, registerBackgroundTask } from "../db";
import { getCurrentCorrelationId, logStructured } from "../observability";

export type { SendTransactionalEmailOptions };

/**
 * Dispatches a transactional email directly and records execution status in EmailLog.
 * Never throws an uncaught error to the caller.
 */
export async function dispatchEmail(options: SendTransactionalEmailOptions) {
  const correlationId = getCurrentCorrelationId();
  const enrichedOptions: SendTransactionalEmailOptions = correlationId
    ? {
        ...options,
        metadata: {
          ...(options?.metadata || {}),
          correlationId: (options?.metadata as Record<string, unknown> | undefined)?.correlationId || correlationId,
        },
      }
    : options;

  try {
    return await sendTransactionalEmail(enrichedOptions);
  } catch (err: unknown) {
    const errorMsg = "Email rendering or dispatch failed.";
    logStructured("error", "email.dispatch_failed", {
      templateKey: options?.templateKey || "UNKNOWN_TEMPLATE",
      correlationId,
      message: errorMsg.replace(/(password|token|secret|key)=[^\s&]+/gi, "$1=[REDACTED]"),
    });

    if (db?.emailLog?.create) {
      try {
        const normalizedTo = options?.to ? options.to.trim().toLowerCase() : "unknown@axivontech.in";
        await db.emailLog.create({
          data: {
            toEmail: normalizedTo,
            recipientEmail: normalizedTo,
            templateKey: options?.templateKey || "UNKNOWN_TEMPLATE",
            subject: options?.templateKey || "Email Delivery Failure",
            status: "FAILED",
            error: errorMsg.replace(/(password|token|secret|key)=[^\s&]+/gi, "$1=[REDACTED]"),
            type: logType(options?.type ?? options?.metadata?.type),
            clientId: options?.clientId || (options?.metadata?.clientId as string) || null,
            projectId: options?.projectId || (options?.metadata?.projectId as string) || null,
            metadata: {

              correlationId,
              eventKey: options?.eventKey,
              idempotencyKey: options?.idempotencyKey,
              dispatchError: errorMsg,
            },
          },
        });
      } catch (logErr) {
        console.error("[EmailDispatch] Fallback EmailLog write failed.");
      }
    }
    return null;
  }
}

export async function dispatchEmailWithStatus(options: SendTransactionalEmailOptions): Promise<{
  emailSent: boolean;
  emailProvider: string;
  emailError: string | null;
}> {
  const res: any = await dispatchEmail(options);
  if (!res) {
    return {
      emailSent: false,
      emailProvider: getEmailConfig().provider || "unknown",
      emailError: "Email dispatch failed.",
    };
  }
  return {
    emailSent: accepted(res),
    emailProvider: res.emailProvider || res.metadata?.provider || "unknown",
    emailError: res.emailError ?? res.error ?? null,
  };
}

/** Keeps the request database available while the Worker finishes sending. */
export function dispatchEmailAfterResponse(options: SendTransactionalEmailOptions): void {
  registerBackgroundTask(dispatchEmail(options));
}

export function dispatchEmailsAfterResponse(emails: SendTransactionalEmailOptions[]): void {
  for (const email of emails) dispatchEmailAfterResponse(email);
}

export { getEmailConfig };
