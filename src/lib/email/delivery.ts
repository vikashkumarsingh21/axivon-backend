import { EmailType } from "@prisma/client";

// The enum only covers business events. Security/HR event labels belong in metadata.
export function logType(value: unknown): EmailType | null {
  return typeof value === "string" && Object.values(EmailType).includes(value as EmailType)
    ? value as EmailType : null;
}

export function sensitiveMail(template: string, variables: unknown) {
  return /PASSWORD|ACTIVAT|ONBOARDING|ACCOUNT_CREATION|CREDENTIAL|VERIFICATION|OTP|INVITATION/.test(template) ||
    /password|secret|token|resetlink|activationlink|verificationcode|signurl|\/(pay|contracts|reset-password|activate)\/|[?&]code=/i
      .test(JSON.stringify(variables ?? {}));
}

export function isDocumentMail(template: string) {
  return ["CONTRACT_SENT", "CONTRACT_BROKER_COPY", "CONTRACT_SIGNED", "INTERNSHIP_OFFER_LETTER", "PAYMENT_RECEIVED"].includes(template);
}

export function accepted(result: { status?: string; emailSent?: boolean; metadata?: unknown } | null | undefined) {
  if (!result || (result.metadata as { isTestMode?: boolean } | null)?.isTestMode) return false;
  return result.emailSent ?? result.status === "SENT";
}
