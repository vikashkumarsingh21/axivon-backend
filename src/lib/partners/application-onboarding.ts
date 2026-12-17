import crypto from "crypto";
import { db } from "../db";
import { ApiError } from "../api-error";
import { websiteUrl } from "../../config/website-url";
import { hashPassword, generateStrongPassword } from "../auth/password";
import { normalizeRole } from "../auth/roles";
import { dispatchEmailWithStatus } from "../email/dispatch";
import { isOutboundEmailConfigured, isEmailTestMode } from "../email/config";

export type PartnerOnboardingMethod =
  | "ACTIVATION_LINK"
  | "GENERATED_PASSWORD"
  | "MANUAL_PASSWORD";

export type PartnerAccountStatus =
  | "NOT_CREATED"
  | "CREATION_PENDING"
  | "PASSWORD_CHANGE_REQUIRED"
  | "ACTIVE"
  | "DISABLED";

export interface LinkedPartnerRecord {
  id: string;
  email: string;
  name: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt?: Date | null;
  createdAt?: Date;
  brokerProfile?: {
    id: string;
    partnerId: string | null;
    referralCode: string | null;
    designation: string | null;
    passwordChangedAt: Date | null;
  } | null;
  userRoles?: Array<{ role: { name: string } }>;
}

const PARTNER_USER_SAFE_SELECT = {
  id: true,
  email: true,
  name: true,
  status: true,
  mustChangePassword: true,
  lastLoginAt: true,
  createdAt: true,
  brokerProfile: {
    select: {
      id: true,
      partnerId: true,
      referralCode: true,
      designation: true,
      passwordChangedAt: true,
    },
  },
  userRoles: {
    select: {
      role: { select: { name: true } },
    },
  },
} as const;

export function resolveCanonicalOnboardingMethod(
  mode?: string | null,
  explicitMethod?: string | null,
  userStatus?: string | null
): PartnerOnboardingMethod {
  const candidate = (explicitMethod || mode || "").trim().toUpperCase();
  if (candidate === "ACTIVATION_LINK") return "ACTIVATION_LINK";
  if (candidate === "MANUAL_PASSWORD" || candidate === "MANUAL") return "MANUAL_PASSWORD";
  if (candidate === "GENERATED_PASSWORD" || candidate === "GENERATE") return "GENERATED_PASSWORD";
  if (candidate === "DIRECT_PASSWORD") return "GENERATED_PASSWORD";
  return userStatus === "PENDING_ACTIVATION" ? "ACTIVATION_LINK" : "GENERATED_PASSWORD";
}

function isPartnerAccountUser(user: LinkedPartnerRecord | null | undefined): boolean {
  if (!user) return false;
  if (user.brokerProfile) return true;
  const roles = (user.userRoles || []).map((ur) => normalizeRole(ur.role.name));
  return roles.includes("BUSINESS_PARTNER") || roles.includes("BROKER");
}

export function computePartnerOnboardingStatus(
  application: any,
  linkedUser: LinkedPartnerRecord | null | undefined
) {
  const safeUser = linkedUser || null;
  const hasStoredLink = Boolean(
    safeUser || application?.loginCreatedAt || application?.provisionedUserId || application?.onboardingMethod
  );

  if (!safeUser) {
    return {
      loginCreated: hasStoredLink,
      onboardingMethod: application?.onboardingMethod
        ? resolveCanonicalOnboardingMethod(application.onboardingMethod)
        : null,
      loginCreatedAt: application?.loginCreatedAt || null,
      lastOnboardingEmailSentAt: application?.lastOnboardingEmailSentAt || null,
      onboardingEmailCount: application?.onboardingEmailCount ?? 0,
      hasLoggedIn: false,
      hasSetPassword: false,
      onboardingCompleted: false,
      canResendOnboarding: false,
      hasUsableLogin: false,
      accountStatus: (hasStoredLink ? "DISABLED" : "NOT_CREATED") as PartnerAccountStatus,
      linkedUser: null,
      linkedBroker: null,
    };
  }

  const onboardingMethod = resolveCanonicalOnboardingMethod(
    application?.onboardingMethod,
    undefined,
    safeUser.status
  );
  const isDisabled = safeUser.status === "SUSPENDED" || safeUser.status === "INACTIVE";
  const isPendingActivation = safeUser.status === "PENDING_ACTIVATION";
  const hasLoggedIn = Boolean(safeUser.lastLoginAt);
  const hasSetPassword =
    !isPendingActivation &&
    (Boolean(safeUser.brokerProfile?.passwordChangedAt) || !safeUser.mustChangePassword);

  const onboardingCompleted =
    onboardingMethod === "ACTIVATION_LINK"
      ? !isPendingActivation && (hasLoggedIn || hasSetPassword)
      : hasLoggedIn || hasSetPassword;

  const canResendOnboarding = !isDisabled && !onboardingCompleted;
  const accountStatus: PartnerAccountStatus = isDisabled
    ? "DISABLED"
    : isPendingActivation
      ? "CREATION_PENDING"
      : !onboardingCompleted
        ? "PASSWORD_CHANGE_REQUIRED"
        : "ACTIVE";

  const loginCreatedAt = application?.loginCreatedAt || safeUser.createdAt || null;
  const isLegacyRecord = !application?.onboardingMethod;
  const lastOnboardingEmailSentAt =
    application?.lastOnboardingEmailSentAt || (isLegacyRecord ? loginCreatedAt : null);
  const onboardingEmailCount =
    typeof application?.onboardingEmailCount === "number" && application.onboardingEmailCount > 0
      ? application.onboardingEmailCount
      : isLegacyRecord
        ? 1
        : 0;

  return {
    loginCreated: true,
    onboardingMethod,
    loginCreatedAt,
    lastOnboardingEmailSentAt,
    onboardingEmailCount,
    hasLoggedIn,
    hasSetPassword,
    onboardingCompleted,
    canResendOnboarding,
    hasUsableLogin: !isDisabled,
    accountStatus,
    linkedUser: {
      id: safeUser.id,
      email: safeUser.email,
      name: safeUser.name,
      status: safeUser.status,
      mustChangePassword: Boolean(safeUser.mustChangePassword),
      lastLoginAt: safeUser.lastLoginAt || null,
      brokerProfileId: safeUser.brokerProfile?.id || null,
    },
    linkedBroker: safeUser.brokerProfile
      ? {
          id: safeUser.brokerProfile.id,
          partnerId: safeUser.brokerProfile.partnerId,
          referralCode: safeUser.brokerProfile.referralCode,
          designation: safeUser.brokerProfile.designation,
          passwordChangedAt: safeUser.brokerProfile.passwordChangedAt,
        }
      : null,
  };
}

export async function enrichPartnerApplications<T extends Record<string, any>>(
  applications: T[]
): Promise<Array<T & ReturnType<typeof computePartnerOnboardingStatus>>> {
  if (!applications.length || typeof (db as any).user?.findMany !== "function") {
    return applications.map((app) => ({ ...app, ...computePartnerOnboardingStatus(app, null) }));
  }

  const userIds = new Set<string>();
  const normalizedEmails = new Set<string>();
  const appIdsMissingUserId: string[] = [];

  for (const app of applications) {
    if (app.provisionedUserId) userIds.add(String(app.provisionedUserId));
    else if (app.applicationId) appIdsMissingUserId.push(String(app.applicationId));
    if (app.email) normalizedEmails.add(String(app.email).trim().toLowerCase());
  }

  const legacyAuditUserByAppId = new Map<string, string>();
  if (appIdsMissingUserId.length > 0 && typeof (db as any).auditLog?.findMany === "function") {
    try {
      const logs = await db.auditLog.findMany({
        where: { action: "ADMIN_CREATE_PARTNER_ACCOUNT" },
        orderBy: { createdAt: "desc" },
        take: 250,
        select: { details: true },
      });
      for (const entry of logs) {
        const d = (entry.details || {}) as Record<string, unknown>;
        const appId = typeof d.applicationId === "string" ? d.applicationId : "";
        const partnerUserId = typeof d.partnerUserId === "string" ? d.partnerUserId : "";
        if (appId && partnerUserId && appIdsMissingUserId.includes(appId) && !legacyAuditUserByAppId.has(appId)) {
          legacyAuditUserByAppId.set(appId, partnerUserId);
          userIds.add(partnerUserId);
        }
      }
    } catch {
      // Non-fatal in minimal test environments
    }
  }

  const candidateUsers = (await db.user.findMany({
    where: {
      OR: [
        ...(userIds.size > 0 ? [{ id: { in: Array.from(userIds) } }] : []),
        ...(normalizedEmails.size > 0
          ? [{ email: { in: Array.from(normalizedEmails), mode: "insensitive" as const } }]
          : []),
      ],
    },
    select: PARTNER_USER_SAFE_SELECT,
  })) as LinkedPartnerRecord[];

  const usersById = new Map<string, LinkedPartnerRecord>();
  const partnerUsersByEmail = new Map<string, LinkedPartnerRecord>();
  for (const user of candidateUsers) {
    usersById.set(user.id, user);
    if (isPartnerAccountUser(user)) {
      partnerUsersByEmail.set(user.email.trim().toLowerCase(), user);
    }
  }

  return applications.map((app) => {
    const byId = app.provisionedUserId ? usersById.get(String(app.provisionedUserId)) : undefined;
    const byAudit = !byId && app.applicationId ? usersById.get(legacyAuditUserByAppId.get(app.applicationId) || "") : undefined;
    const byEmail = !byId && !byAudit && app.email ? partnerUsersByEmail.get(String(app.email).trim().toLowerCase()) : undefined;
    const linked = byId || byAudit || byEmail || null;
    return {
      ...app,
      ...computePartnerOnboardingStatus(app, linked),
    };
  });
}

export async function resolveLinkedPartnerForApplication(application: any): Promise<LinkedPartnerRecord | null> {
  if (application?.provisionedUserId && typeof (db as any).user?.findUnique === "function") {
    const byId = (await db.user.findUnique({
      where: { id: application.provisionedUserId },
      select: PARTNER_USER_SAFE_SELECT,
    })) as LinkedPartnerRecord | null;
    if (byId) return byId;
  }

  if (application?.applicationId && typeof (db as any).auditLog?.findFirst === "function") {
    try {
      const log = await db.auditLog.findFirst({
        where: {
          action: "ADMIN_CREATE_PARTNER_ACCOUNT",
          details: { path: ["applicationId"], equals: application.applicationId },
        },
        orderBy: { createdAt: "desc" },
        select: { details: true },
      });
      const partnerUserId =
        log?.details && typeof (log.details as any).partnerUserId === "string"
          ? (log.details as any).partnerUserId
          : null;
      if (partnerUserId && typeof (db as any).user?.findUnique === "function") {
        const byAudit = (await db.user.findUnique({
          where: { id: partnerUserId },
          select: PARTNER_USER_SAFE_SELECT,
        })) as LinkedPartnerRecord | null;
        if (byAudit) return byAudit;
      }
    } catch {
      // Non-fatal fallback to email match
    }
  }

  const normalizedEmail = String(application?.email || "").trim().toLowerCase();
  if (!normalizedEmail || typeof (db as any).user?.findUnique !== "function") return null;

  const byEmail = (await db.user.findUnique({
    where: { email: normalizedEmail },
    select: PARTNER_USER_SAFE_SELECT,
  })) as LinkedPartnerRecord | null;

  return isPartnerAccountUser(byEmail) ? byEmail : null;
}

export async function sendPartnerOnboardingReminder(params: {
  application: any;
  hostname?: string;
  adminUserId: string;
}) {
  const { application, hostname, adminUserId } = params;
  const linkedUser = await resolveLinkedPartnerForApplication(application);
  const state = computePartnerOnboardingStatus(application, linkedUser);

  if (!linkedUser || !state.loginCreated) {
    throw new ApiError(
      409,
      "No login account has been created for this application yet. Create the partner login first.",
      undefined,
      "LOGIN_NOT_CREATED"
    );
  }

  if (state.accountStatus === "DISABLED") {
    throw new ApiError(
      409,
      "Partner account is suspended or inactive. Reactivate it before sending onboarding reminders.",
      undefined,
      "ACCOUNT_DISABLED"
    );
  }

  if (state.onboardingCompleted) {
    throw new ApiError(
      409,
      "Onboarding is already complete for this partner (first login / password setup finished). Reminder emails are disabled.",
      undefined,
      "ONBOARDING_ALREADY_COMPLETED"
    );
  }

  const emailConfigured = isOutboundEmailConfigured() && !isEmailTestMode();
  if (!emailConfigured) {
    throw new ApiError(
      503,
      "Outbound email transport is not configured. Configure Resend before sending onboarding reminders.",
      undefined,
      "EMAIL_NOT_CONFIGURED"
    );
  }

  const onboardingMethod = state.onboardingMethod || "GENERATED_PASSWORD";
  const appUrl = websiteUrl(hostname || "");
  const loginUrl = `${appUrl}/login`;
  const designation =
    linkedUser.brokerProfile?.designation || application.occupation || "Business Partner";
  const partnerId = linkedUser.brokerProfile?.partnerId || "AXP-NEW";
  const referralCode = linkedUser.brokerProfile?.referralCode || "PENDING";

  let emailVariables: Record<string, unknown>;
  let activationExpiresAt: string | null = null;

  if (onboardingMethod === "ACTIVATION_LINK") {
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenDigest = crypto.createHash("sha256").update(rawToken).digest("hex");
    const expiresAtMs = Date.now() + 48 * 60 * 60 * 1000;
    activationExpiresAt = new Date(expiresAtMs).toISOString();

    await db.user.update({
      where: { id: linkedUser.id },
      data: {
        status: "PENDING_ACTIVATION",
        mustChangePassword: true,
        activationToken: `partner_act:${tokenDigest}:${expiresAtMs}`,
      },
    });

    const activationLink = `${appUrl}/business-partner/activate?token=${rawToken}`;
    emailVariables = {
      name: linkedUser.name,
      email: linkedUser.email,
      designation,
      partnerId,
      referralCode,
      onboardingMethod,
      loginUrl,
      activationLink,
    };
  } else {
    // Passwords are stored bcrypt-hashed only, so we issue a fresh temporary password and never store or log it in plaintext.
    const freshTemporaryPassword = generateStrongPassword(14);
    const passwordHash = await hashPassword(freshTemporaryPassword);

    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: linkedUser.id },
        data: {
          passwordHash,
          mustChangePassword: true,
          activationToken: null,
        },
      });
      if (linkedUser.brokerProfile?.id && typeof (tx as any).brokerProfile?.update === "function") {
        await tx.brokerProfile.update({
          where: { id: linkedUser.brokerProfile.id },
          data: { passwordChangedAt: null },
        });
      }
      if (typeof (tx as any).session?.deleteMany === "function") {
        await tx.session.deleteMany({ where: { userId: linkedUser.id } });
      }
      if (typeof (tx as any).refreshToken?.deleteMany === "function") {
        await tx.refreshToken.deleteMany({ where: { userId: linkedUser.id } });
      }
    });

    emailVariables = {
      name: linkedUser.name,
      email: linkedUser.email,
      designation,
      partnerId,
      referralCode,
      onboardingMethod,
      loginUrl,
      temporaryPassword: freshTemporaryPassword,
    };
  }

  const delivery = await dispatchEmailWithStatus({
    to: linkedUser.email,
    templateKey: "PARTNER_ONBOARDING_REMINDER",
    eventKey: `PARTNER_ONBOARDING_REMINDER:${linkedUser.id}:${Date.now()}:${crypto.randomBytes(4).toString("hex")}`,
    variables: emailVariables,
    metadata: {
      applicationId: application.applicationId,
      partnerId,
      onboardingMethod,
      reminder: true,
    },
  });

  if (!delivery.emailSent) {
    if (typeof (db as any).auditLog?.create === "function") {
      await db.auditLog
        .create({
          data: {
            userId: adminUserId,
            action: "ADMIN_RESEND_PARTNER_ONBOARDING_FAILED",
            resource: "BusinessPartnerApplication",
            details: {
              applicationId: application.applicationId,
              partnerId,
              onboardingMethod,
              provider: delivery.emailProvider,
              reason: delivery.emailError || "Email provider rejected reminder",
            },
          },
        })
        .catch(() => {});
    }

    throw new ApiError(
      502,
      delivery.emailError || "Could not deliver onboarding reminder email via Resend."
    );
  }

  const sentAt = new Date();
  const nextCount = (application.onboardingEmailCount ?? (state.onboardingEmailCount || 0)) + 1;

  if (typeof (db as any).businessPartnerApplication?.update === "function") {
    await db.businessPartnerApplication.update({
      where: { id: application.id },
      data: {
        onboardingMethod: application.onboardingMethod || onboardingMethod,
        loginCreatedAt: application.loginCreatedAt || state.loginCreatedAt || sentAt,
        provisionedUserId: application.provisionedUserId || linkedUser.id,
        lastOnboardingEmailSentAt: sentAt,
        onboardingEmailCount: nextCount,
      },
    });
  }

  if (typeof (db as any).auditLog?.create === "function") {
    await db.auditLog
      .create({
        data: {
          userId: adminUserId,
          action: "ADMIN_RESEND_PARTNER_ONBOARDING",
          resource: "BusinessPartnerApplication",
          details: {
            applicationId: application.applicationId,
            partnerUserId: linkedUser.id,
            partnerId,
            onboardingMethod,
            onboardingEmailCount: nextCount,
            provider: delivery.emailProvider,
          },
        },
      })
      .catch(() => {});
  }

  const modeLabel =
    onboardingMethod === "ACTIVATION_LINK"
      ? "Activation Link"
      : onboardingMethod === "MANUAL_PASSWORD"
        ? "Manual Password reminder (fresh temporary password)"
        : "Generated Password reminder (fresh temporary password)";

  return {
    email: linkedUser.email,
    name: linkedUser.name,
    partnerId,
    referralCode,
    applicationId: application.applicationId,
    onboardingMethod,
    activationExpiresAt,
    lastOnboardingEmailSentAt: sentAt.toISOString(),
    onboardingEmailCount: nextCount,
    emailConfigured: true,
    emailSent: true,
    emailProvider: delivery.emailProvider,
    emailError: null,
    message: `Onboarding reminder (${modeLabel}) accepted for ${linkedUser.email} via ${delivery.emailProvider}.`,
  };
}
