import crypto from "crypto";
import type { NextFunction, Request, Response } from "express";
import { db } from "../db";
import { isBusinessPartnerRole } from "../auth/roles";
import { asyncHandler } from "../../middleware/error";

const ONBOARDING_EXEMPT_PATHS = new Set([
  "GET /onboarding/status",
  "POST /onboarding/password",
  "POST /onboarding/kyc",
  "POST /onboarding/payment/order",
  "POST /onboarding/payment/verify",
  "POST /onboarding/welcome-dismiss",
]);

export async function getOrCreateBrokerProfile(userId: string) {
  return db.brokerProfile.upsert({
    where: { userId },
    update: {},
    create: {
      userId,
      referralCode: `AX-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
      partnerId: `PT-${crypto.randomBytes(6).toString("hex").toUpperCase()}`,
    },
  });
}

export const guardPartnerOnboarding = asyncHandler(
  async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !isBusinessPartnerRole(req.user.role)) {
      return next();
    }

    const normalizedPath = (req.path || "/").replace(/\/+$/, "") || "/";
    if (
      ONBOARDING_EXEMPT_PATHS.has(req.method.toUpperCase() + " " + normalizedPath) ||
      (normalizedPath === "/profile" && req.method.toUpperCase() === "GET")
    ) {
      return next();
    }

    const [dbUser, profile] = await Promise.all([
      db.user.findUnique({
        where: { id: req.user.id },
        select: { mustChangePassword: true, phone: true, name: true, email: true },
      }),
      getOrCreateBrokerProfile(req.user.id),
    ]);

    const state = computePartnerOnboardingState(dbUser, profile);
    if (state.currentStep !== "COMPLETED") {
      res.status(403).json({
        success: false,
        code: "ONBOARDING_INCOMPLETE",
        currentStep: state.currentStep,
        message: "Complete mandatory partner onboarding before accessing the dashboard.",
      });
      return;
    }

    next();
  },
);

export function computePartnerOnboardingState(
  dbUser: { mustChangePassword?: boolean | null; phone?: string | null; name?: string | null; email?: string | null } | null,
  profile: {
    kycStatus?: string | null;
    passwordChangedAt?: Date | null;
    kycSubmittedAt?: Date | null;
    aadhaarImageUrl?: string | null;
    agreementAcceptedAt?: Date | null;
    onboardingFeePaidAt?: Date | null;
    welcomePopupDismissedAt?: Date | null;
  },
) {
  const step1PasswordDone =
    !dbUser?.mustChangePassword &&
    Boolean(profile.passwordChangedAt);
  const step2KycDone =
    profile.kycStatus !== "REJECTED" && Boolean(profile.kycSubmittedAt) &&
      Boolean(profile.aadhaarImageUrl) &&
      Boolean(profile.agreementAcceptedAt);
  const step3PaymentDone =
    Boolean(profile.onboardingFeePaidAt);
  const isCompleted = step1PasswordDone && step2KycDone && step3PaymentDone;
  const welcomeDismissed = Boolean(profile.welcomePopupDismissedAt);

  const currentStep = !step1PasswordDone
    ? "PASSWORD"
    : !step2KycDone
      ? "KYC"
      : !step3PaymentDone
        ? "PAYMENT"
        : !welcomeDismissed
          ? "WELCOME_POPUP"
          : "COMPLETED";

  return {
    step1PasswordDone,
    step2KycDone,
    step3PaymentDone,
    isCompleted,
    welcomeDismissed,
    currentStep,
  };
}

export async function getPartnerOnboardingSummary() {
  const step2KycWhere = {
    kycStatus: { not: "REJECTED" },
    kycSubmittedAt: { not: null },
    AND: [{ aadhaarImageUrl: { not: null } }, { aadhaarImageUrl: { not: "" } }],
    agreementAcceptedAt: { not: null },
  };

  const [
    totalPartners,
    passwordChangedCount,
    kycSubmittedCount,
    feePaidCount,
    activeAccountsCount,
  ] = await Promise.all([
    db.brokerProfile.count(),
    db.brokerProfile.count({
      where: {
        passwordChangedAt: { not: null },
        user: { mustChangePassword: false },
      },
    }),
    db.brokerProfile.count({
      where: step2KycWhere,
    }),
    db.brokerProfile.count({
      where: {
        onboardingFeePaidAt: { not: null },
      },
    }),
    db.brokerProfile.count({
      where: {
        passwordChangedAt: { not: null },
        ...step2KycWhere,
        onboardingFeePaidAt: { not: null },
        user: {
          status: "ACTIVE",
          mustChangePassword: false,
        },
      },
    }),
  ]);

  return {
    totalPartners,
    passwordChangedCount,
    pendingPasswordCount: totalPartners - passwordChangedCount,
    kycSubmittedCount,
    pendingKycCount: totalPartners - kycSubmittedCount,
    feePaidCount,
    pendingFeeCount: totalPartners - feePaidCount,
    activeAccountsCount,
    onboardingPendingCount: totalPartners - activeAccountsCount,
  };
}
