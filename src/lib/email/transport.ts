import { createHash } from "node:crypto";
import nodemailer, { type Transporter } from "nodemailer";
import { getEmailConfig, isOutboundEmailConfigured, isEmailTestMode } from "./config";

export interface EmailAttachment {
  filename: string;
  contentBase64: string;
  contentType?: string;
}

export interface OutboundMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  eventKey?: string;
  metadata?: Record<string, unknown>;
  attachments?: EmailAttachment[];
}

export interface DeliveryResult {
  success: boolean;
  messageId?: string;
  provider: string;
  recipientUsed: string;
  isTestMode: boolean;
  error?: string;
  retryable?: boolean;
}

let cachedTransporter: Transporter | null = null;

export function resetSmtpTransporter(): void {
  cachedTransporter = null;
}

export function getSmtpTransporter(): Transporter {
  if (cachedTransporter) return cachedTransporter;

  const config = getEmailConfig();
  cachedTransporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure, // false for 587 STARTTLS
    auth: {
      user: config.smtpUser,
      pass: config.smtpAppPassword,
    },
    tls: {
      rejectUnauthorized: true,
    },
    pool: true,
    maxConnections: 5,
    maxMessages: 100,
    connectionTimeout: 10000, // 10s connection timeout for Vercel lambdas
    greetingTimeout: 10000,   // 10s greeting timeout
    socketTimeout: 15000,     // 15s socket timeout
  });

  return cachedTransporter;
}

// Presence of a binding is not proof of acceptance or delivery.
export async function verifyEmailTransport() {
  const { provider, senderEmail, emailMode } = getEmailConfig();
  const configured = isOutboundEmailConfigured();
  const state = { configured, provider, senderEmail, emailMode, verified: false };
  if (!configured) return { ...state, message: provider === "console"
    ? "Sending is disabled by EMAIL_PROVIDER=console."
    : "No usable mail transport. Configure RESEND_API_KEY, BREVO_API_KEY or an HTTPS mail webhook for the Worker." };
  if (provider === "gmail-smtp") {
    try {
      await getSmtpTransporter().verify();
      return { ...state, verified: true, message: "SMTP authentication succeeded." };
    } catch {
      return { ...state, message: "SMTP authentication or connection failed. Check the account, port and TLS settings." };
    }
  }
  return { ...state, message: "Provider configured. Send a test to check acceptance, then confirm receipt in the inbox." };
}

function providerFailure(provider: string, status: number) {
  const hint = status === 401 ? "Check the provider credential."
    : status === 403 ? "Check sending permissions, verified domain and recipient restrictions."
    : status === 429 ? "Sending limit reached."
    : status === 413 ? "The message or attachments exceed the provider limit."
    : status >= 500 ? "Provider temporarily unavailable."
    : "Review the sender, recipient and message in the provider dashboard.";
  return `${provider} HTTP ${status}. ${hint}`;
}

export async function deliverEmailMessage(message: OutboundMessage): Promise<DeliveryResult> {
  const config = getEmailConfig();
  const { provider, senderEmail, senderName } = config;
  const test = isEmailTestMode();
  const to = (test ? config.testRecipient : message.to).trim().toLowerCase();
  const base = { provider, recipientUsed: to, isTestMode: test };
  const failed = (error: string, retryable = false): DeliveryResult => ({ ...base, success: false, error, retryable });
  if (!isOutboundEmailConfigured()) return failed((await verifyEmailTransport()).message);
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to)) return failed("Invalid email recipient.");
  if (message.attachments?.some(file => !file.contentBase64 || !file.filename || /[\r\n]/.test(file.filename))) {
    return failed("Missing or invalid email attachment.");
  }
  const replyTo = message.replyTo || config.replyTo;
  const from = `"${senderName}" <${senderEmail}>`;
  const subject = (test ? "[TEST] " : "") + message.subject.replace(/[\r\n]+/g, " ");
  const html = message.html;
  const text = message.text || html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const attachments = message.attachments?.length ? message.attachments : undefined;
  const eventId = message.eventKey && createHash("sha256")
    .update(JSON.stringify([to, message.eventKey, config.emailMode])).digest("hex");

  if (provider === "gmail-smtp") {
    try {
      const info = await getSmtpTransporter().sendMail({
        from, to, replyTo, subject, html, text,
        attachments: attachments?.map(a => ({
          filename: a.filename, content: Buffer.from(a.contentBase64, "base64"), contentType: a.contentType,
        })),
      });
      if (!info.accepted?.length) return failed("SMTP refused the recipient.");
      return { ...base, success: true, messageId: info.messageId };
    } catch (err) {
      const { responseCode, code } = err as { responseCode?: number; code?: string };
      const auth = code === "EAUTH";
      return failed(auth ? "SMTP authentication failed." : "SMTP connection or delivery failed.",
        !auth && (!responseCode || responseCode < 500));
    }
  }

  const sanitizeEmailError = (raw: string): string => {
    let cleaned = raw;
    for (const secretVal of [config.resendApiKey, config.brevoApiKey, config.webhookSecret]) {
      if (secretVal && secretVal.trim().length >= 3) {
        cleaned = cleaned.split(secretVal.trim()).join("[REDACTED]");
      }
    }
    return cleaned
      .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
      .replace(/\bre_[A-Za-z0-9_]{8,}\b/g, "re_[REDACTED]")
      .replace(/(api[-_]?key|token|secret|password)=\S+/gi, "$1=[REDACTED]")
      .slice(0, 400);
  };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "axivon-worker/1.0",
  };
  let url: string;
  let payload: unknown;
  if (provider === "resend") {
    const resendApiKey = config.resendApiKey?.trim();
    if (!resendApiKey) return failed("RESEND_API_KEY is not configured.");
    url = "https://api.resend.com/emails";
    headers.Authorization = `Bearer ${resendApiKey}`;
    if (eventId) headers["Idempotency-Key"] = eventId;
    payload = { from, to: [to], reply_to: replyTo, subject, html, text,
      attachments: attachments?.map(a => ({ filename: a.filename, content: a.contentBase64 })) };
  } else if (provider === "brevo") {
    url = "https://api.brevo.com/v3/smtp/email";
    headers["api-key"] = config.brevoApiKey!;
    payload = { sender: { name: senderName, email: senderEmail }, to: [{ email: to }], replyTo: { email: replyTo },
      subject, htmlContent: html, textContent: text,
      attachment: attachments?.map(a => ({ name: a.filename, content: a.contentBase64 })) };
  } else if (provider === "webhook" && config.webhookUrl) {
    url = config.webhookUrl;
    if (config.webhookSecret) headers.Authorization = "Bearer " + config.webhookSecret;
    payload = { from, to, replyTo, subject, html, text, attachments, eventKey: eventId };
  } else {
    return failed("No usable email transport.");
  }

  // Do not replay an ambiguously accepted message through another provider.
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      return failed(`${provider} HTTP ${response.status}: unexpected redirect`, false);
    }
    if (!response.ok) {
      const status = response.status;
      const rawBody = await response.text().catch(() => "");
      let detail = rawBody.trim();
      try {
        const parsed = JSON.parse(rawBody) as { message?: string; name?: string; error?: string };
        detail = parsed?.message || parsed?.error || parsed?.name || detail;
      } catch {
        // Keep raw text detail when body is not JSON
      }
      const safeDetail = detail ? sanitizeEmailError(detail) : providerFailure(provider, status);
      return failed(
        `HTTP ${status}: ${safeDetail}`,
        status === 408 || status === 429 || status >= 500,
      );
    }
    const data = await response.json().catch(() => null) as { id?: string; messageId?: string; success?: boolean } | null;
    const messageId = data?.id || data?.messageId;
    if (data?.success === false || (provider !== "webhook" && !messageId)) {
      return failed("Provider did not acknowledge the message. Check the delivery log before resending.");
    }
    return { ...base, success: true, messageId };
  } catch (err: unknown) {
    const errObj = err as { name?: string; message?: string; cause?: { message?: string; code?: string } };
    const name = errObj?.name || "FetchError";
    const msg = errObj?.message || String(err || "Unknown network error");
    const causeDetail = errObj?.cause?.code || errObj?.cause?.message || "";
    const detail = sanitizeEmailError(causeDetail ? `${name}: ${msg} (${causeDetail})` : `${name}: ${msg}`);
    return failed(`${provider} request failed (${detail})`, true);
  }
}
