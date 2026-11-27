import { sendTransactionalEmail, SendTransactionalEmailOptions } from "./service";
import { getEmailConfig } from "./config";
import { db } from "../db";

export type { SendTransactionalEmailOptions };

/**
 * Dispatches a transactional email directly and records execution status in EmailLog.
 * Never throws an uncaught error to the caller.
 */
export async function dispatchEmail(options: SendTransactionalEmailOptions) {
  try {
    return await sendTransactionalEmail(options);
  } catch (err: unknown) {
    const errorMsg =
      (err as Error)?.message || String(err) || "Unknown email dispatch failure";
    console.error(`[EmailDispatch] Failed to dispatch email to ${options?.to}:`, errorMsg);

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
            type: options?.type || (options?.metadata?.type as any) || null,
            clientId: options?.clientId || (options?.metadata?.clientId as string) || null,
            projectId: options?.projectId || (options?.metadata?.projectId as string) || null,
            metadata: {
              ...(options?.metadata || {}),
              eventKey: options?.eventKey,
              idempotencyKey: options?.idempotencyKey,
              dispatchError: errorMsg,
            },
          },
        });
      } catch (logErr) {
        console.error("[EmailDispatch] Fallback EmailLog write failed:", logErr);
      }
    }
    return null;
  }
}

/**
 * Dispatches a transactional email asynchronously after the HTTP response has been delivered.
 * Uses Node.js non-blocking setImmediate() so email transport delays NEVER block the client.
 */
export function dispatchEmailAfterResponse(options: SendTransactionalEmailOptions): void {
  setImmediate(async () => {
    try {
      await dispatchEmail(options);
    } catch (err) {
      console.error("[EmailDispatch] Background dispatch error:", err);
    }
  });
}

/**
 * Dispatches multiple transactional emails in parallel after the HTTP response has been delivered.
 */
export function dispatchEmailsAfterResponse(emails: SendTransactionalEmailOptions[]): void {
  if (!emails || emails.length === 0) return;

  setImmediate(async () => {
    try {
      await Promise.allSettled(emails.map((opts) => dispatchEmail(opts)));
    } catch (err) {
      console.error("[EmailDispatch] Batch background dispatch error:", err);
    }
  });
}

export { getEmailConfig };
