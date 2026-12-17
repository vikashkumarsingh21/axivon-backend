import { Request } from "express";
import { isRateLimited, RateLimitOptions } from "../rate-limit";
import { getPublishedPolicyBySlug } from "../legal/legal-db";

export interface FormProtectionOptions {
  action?: string | string[];
  expectedHostname?: string;
  rateLimitKey?: string;
  rateLimitPreset?: RateLimitOptions;
  checkHoneypot?: boolean;
  requirePolicyAcknowledgement?: boolean;
  policySlug?: string;
  expectedPolicyVersion?: string;
  requireTermsAcknowledgement?: boolean;
  requireCaptcha?: boolean;
}

export interface FormProtectionResult {
  success: boolean;
  statusCode?: number;
  errorPayload?: {
    error: string;
    code: string;
    remaining?: number;
    resetMs?: number;
  };
  policyAudit?: {
    policySlug: string;
    policyVersion: string;
    acknowledgedAt: string;
    ip: string;
  };
}

export async function verifyFormProtection(
  req: Request | any,
  body: Record<string, any>,
  options: FormProtectionOptions = {}
): Promise<FormProtectionResult> {
  const {
    rateLimitKey,
    rateLimitPreset,
    checkHoneypot = true,
    requirePolicyAcknowledgement = false,
    policySlug = "privacy-policy",
    expectedPolicyVersion,
    requireTermsAcknowledgement = false,
  } = options;

  // Extract client IP safely
  const rawForwarded = req?.headers?.["x-forwarded-for"] || (typeof req?.headers?.get === "function" ? req.headers.get("x-forwarded-for") : undefined);
  const ip = typeof rawForwarded === "string" ? rawForwarded.split(",")[0].trim() : req?.ip || "127.0.0.1";

  // 1. Honeypot traps
  if (checkHoneypot) {
    const honeypotKeys = ["website_url_hp", "fax_number", "confirm_email_address", "company_website_trap"];
    for (const key of honeypotKeys) {
      if (body[key] && String(body[key]).trim().length > 0) {
        return {
          success: false,
          statusCode: 400,
          errorPayload: {
            error: "Form submission rejected due to bot trap detection.",
            code: "HONEYPOT_TRIGGERED",
          },
        };
      }
    }
  }

  // 2. Rate limiting
  if (rateLimitKey && rateLimitPreset) {
    const rateCheck = isRateLimited(rateLimitKey, rateLimitPreset);
    if (rateCheck.limited) {
      return {
        success: false,
        statusCode: 429,
        errorPayload: {
          error: "Rate limit exceeded. Please wait a few moments and try again.",
          code: "RATE_LIMIT_EXCEEDED",
          remaining: 0,
          resetMs: rateCheck.resetMs,
        },
      };
    }
  }

  // 3. Privacy Policy Acknowledgement
  if (requirePolicyAcknowledgement) {
    const policyAccepted = body.privacyPolicyAccepted === true || body.acceptPrivacyPolicy === true;
    if (!policyAccepted) {
      return {
        success: false,
        statusCode: 400,
        errorPayload: {
          error: "You must review and accept the Privacy Policy before proceeding.",
          code: "POLICY_NOT_ACCEPTED",
        },
      };
    }

    if (expectedPolicyVersion) {
      try {
        const policyRecord = await getPublishedPolicyBySlug(policySlug);
        if (policyRecord && policyRecord.version !== expectedPolicyVersion) {
          return {
            success: false,
            statusCode: 409,
            errorPayload: {
              error: `The Privacy Policy has been updated to v${policyRecord.version}. Please review and re-accept the latest terms.`,
              code: "POLICY_VERSION_STALE",
            },
          };
        }
      } catch {
        // Fallback gracefully if database policy check fails
      }
    }
  }

  // 4. Terms of Service Acknowledgement
  if (requireTermsAcknowledgement) {
    const termsAccepted = body.termsAccepted === true || body.acceptTerms === true;
    if (!termsAccepted) {
      return {
        success: false,
        statusCode: 400,
        errorPayload: {
          error: "You must accept the Terms and Conditions before proceeding.",
          code: "TERMS_NOT_ACCEPTED",
        },
      };
    }
  }

  return {
    success: true,
    policyAudit: {
      policySlug,
      policyVersion: body.policyVersion || "1.0.0",
      acknowledgedAt: new Date().toISOString(),
      ip,
    },
  };
}
