/**
 * Axivon Technologies — Centralized Email Configuration
 * 
 * Official Sender Identity:
 * - Sender Name: Axivon Technologies
 * - Sender Email: info@axivontech.in
 * - Reply-To: info@axivontech.in
 * - Internal Business Notification Recipient: info@axivontech.in
 */

export interface EmailConfiguration {
  provider: "unconfigured" | "gmail-smtp" | "resend" | "brevo" | "webhook" | "console";
  senderName: string;
  senderEmail: string;
  replyTo: string;
  internalNotificationEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpAppPassword?: string;
  resendApiKey?: string;
  brevoApiKey?: string;
  webhookUrl?: string;
  webhookSecret?: string;
  emailMode: "production" | "test" | "sandbox";
  testRecipient: string;
  companyName: string;
  companyWebsite: string;
  companyPhone: string;
  timezone: string;
}

function parseFromHeader(rawFrom?: string): { name?: string; email?: string } {
  const val = (rawFrom || "").trim();
  if (!val) return {};
  const match = /^"?([^"<]+)"?\s*<([^>]+)>$/.exec(val);
  if (match) {
    return { name: match[1].trim(), email: match[2].trim() };
  }
  if (val.includes("@")) {
    return { email: val };
  }
  return {};
}

export function getEmailConfig(): EmailConfiguration {
  const requested = (process.env.EMAIL_PROVIDER || "auto").trim().toLowerCase();
  const mode = process.env.EMAIL_MODE?.trim().toLowerCase();
  const live = mode === "production" || mode === "live" || (!mode && process.env.NODE_ENV === "production");
  const emailMode = mode === "sandbox" ? "sandbox" :
    live && process.env.EMAIL_TEST_MODE !== "true" ? "production" : "test";
  const parsedFrom = parseFromHeader(process.env.EMAIL_FROM);

  const config: EmailConfiguration = {
    provider: "unconfigured",
    senderName: process.env.EMAIL_FROM_NAME || parsedFrom.name || "Axivon Technologies",
    senderEmail:
      process.env.EMAIL_FROM_ADDRESS ||
      parsedFrom.email ||
      "info@axivontech.in",
    replyTo: process.env.EMAIL_REPLY_TO || "info@axivontech.in",
    internalNotificationEmail: process.env.EMAIL_INTERNAL_NOTIFICATION_TO || process.env.INTERNAL_NOTIFICATION_EMAIL || "info@axivontech.in",
    smtpHost: process.env.SMTP_HOST || process.env.EMAIL_SERVER_HOST || "smtp.gmail.com",
    smtpPort: parseInt(process.env.SMTP_PORT || process.env.EMAIL_SERVER_PORT || "587", 10),
    smtpSecure: process.env.SMTP_SECURE === "true" || process.env.EMAIL_SERVER_SECURE === "true",
    smtpUser: process.env.SMTP_USER || process.env.EMAIL_SERVER_USER || "",
    smtpAppPassword:
      process.env.SMTP_APP_PASSWORD ||
      process.env.SMTP_PASS ||
      process.env.EMAIL_SERVER_PASSWORD ||
      process.env.GMAIL_APP_PASSWORD ||
      undefined,
    resendApiKey: process.env.RESEND_API_KEY?.trim() || undefined,
    brevoApiKey: process.env.BREVO_API_KEY?.trim() || undefined,
    webhookUrl: process.env.EMAIL_WEBHOOK_URL?.trim() || undefined,
    webhookSecret: process.env.EMAIL_WEBHOOK_SECRET?.trim() || undefined,
    emailMode,
    testRecipient: process.env.EMAIL_TEST_RECIPIENT || process.env.EMAIL_INTERNAL_NOTIFICATION_TO || "info@axivontech.in",
    companyName: "Axivon Technologies",
    companyWebsite: process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in",
    companyPhone: process.env.AXIVON_SUPPORT_PHONE || "+91 91572 26367",
    timezone: "Asia/Kolkata",
  };

  const available: EmailConfiguration["provider"][] = [];
  if (config.resendApiKey) available.push("resend");
  if (config.brevoApiKey) available.push("brevo");
  if (config.webhookUrl?.startsWith("https://")) available.push("webhook");
  if (!isWorker() && config.smtpUser && config.smtpAppPassword?.trim()) available.push("gmail-smtp");

  // Never select Node's pooled Nodemailer transport inside the Worker.
  const preference = requested === "smtp" ? "gmail-smtp" : requested;
  config.provider = preference === "console" ? "console"
    : available.find(provider => provider === preference) ?? available[0] ?? "unconfigured";
  return config;
}

export function isWorker() {
  return "WebSocketPair" in globalThis || globalThis.navigator?.userAgent === "Cloudflare-Workers";
}

export function isOutboundEmailConfigured(): boolean {
  const provider = getEmailConfig().provider;
  return provider !== "unconfigured" && provider !== "console";
}

export function isEmailTestMode(): boolean {
  return getEmailConfig().emailMode !== "production";
}
