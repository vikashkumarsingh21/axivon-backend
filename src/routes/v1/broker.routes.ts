import {
  computePartnerOnboardingState,
  getOrCreateBrokerProfile,
} from "../../lib/partners/onboarding";
import { Router, Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole } from "../../middleware/auth";
import { hashPassword, verifyPassword } from "../../lib/auth/password";
import { createRazorpayOrder, fetchRazorpayPayment, verifyRazorpayPaymentSignature } from "../../lib/payments/gateway";
import {
  resolveVerifiedSession,
  getSessionCookieOptions,
  signSession,
} from "../../lib/auth/session";
import {
  buildVaultKey,
  decodeBase64DataUrl,
  extractVaultKeyFromUrl,
  getVaultAccessUrl,
  putVaultObject,
} from "../../lib/storage/vault";
import { notifyAdminsInApp, recordEntityActivity } from "../../lib/activity/audit";
import { getCurrentCorrelationId } from "../../lib/observability";
import {
  decryptSensitiveField,
  encryptSensitiveField,
  maskAadhaar,
  maskAccountNumber,
} from "../../lib/security/encryption";

export const brokerRouter = Router();

// All broker endpoints require authentication and explicit partner/executive role
brokerRouter.use(requireAuth);
brokerRouter.use(requireRole("BUSINESS_PARTNER", "EXECUTIVE", "ADMIN", "FOUNDER", "CO_FOUNDER"));

// Onboarding stage enforcement is applied at the shared v1Router `/broker` mount point.

// ─── 1. DASHBOARD (GET /api/v1/broker/dashboard) ────────────────────────────
brokerRouter.get(
  "/dashboard",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const [profile, dbUser] = await Promise.all([
      getOrCreateBrokerProfile(user.id),
      db.user.findUnique({
        where: { id: user.id },
        select: { id: true, name: true, email: true, phone: true, avatarUrl: true, address: true, mustChangePassword: true, createdAt: true },
      }),
    ]);

    // Strict Tenant Isolation: filter by brokerProfileId
    const projects = await db.partnerProject.findMany({
      where: { brokerProfileId: profile.id },
      include: {
        milestones: { orderBy: { order: "asc" } },
        contract: true,
        payment: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const commissions = await db.commission.findMany({
      where: { brokerProfileId: profile.id },
      orderBy: { createdAt: "desc" },
    });

    // Earnings aggregation
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    let totalEarned = 0;
    let eligible = 0;
    let pending = 0;
    let requested = 0;
    let paid = 0;
    let thisMonth = 0;

    for (const c of commissions) {
      const amt = c.commissionAmount || 0;
      if (c.status === "PAID") {
        totalEarned += amt;
        paid += amt;
        if (c.paidAt && new Date(c.paidAt) >= startOfMonth) {
          thisMonth += amt;
        }
      } else if (c.status === "ELIGIBLE") {
        eligible += amt;
      } else if (c.status === "PENDING") {
        pending += amt;
      } else if (c.status === "PROCESSING" || c.status === "REQUESTED") {
        requested += amt;
      }
    }

    // Project counts by status
    const projectStats: Record<string, number> = {
      TOTAL: projects.length,
      PENDING_REVIEW: 0,
      IN_PROGRESS: 0,
      COMPLETED: 0,
    };

    for (const p of projects) {
      if (["PROJECT_REQUESTED", "REVIEWING", "DISCUSSION"].includes(p.status)) {
        projectStats.PENDING_REVIEW = (projectStats.PENDING_REVIEW || 0) + 1;
      } else if (["IN_PROGRESS", "APPROVED", "TECHNICAL_APPROVED"].includes(p.status)) {
        projectStats.IN_PROGRESS = (projectStats.IN_PROGRESS || 0) + 1;
      } else if (p.status === "COMPLETED") {
        projectStats.COMPLETED = (projectStats.COMPLETED || 0) + 1;
      }
    }

    // Leads stats
    const leadStats = {
      total: projects.length,
      active: projects.filter((p) => !["COMPLETED", "REJECTED", "CANCELLED"].includes(p.status)).length,
      converted: projects.filter((p) => p.status === "COMPLETED").length,
      TOTAL: projects.length,
      NEW: projects.filter((p) => p.status === "PROJECT_REQUESTED").length,
      QUALIFIED: projects.filter((p) => ["IN_PROGRESS", "APPROVED", "CONTRACT_SIGNED"].includes(p.status)).length,
    };

    // Pending Actions calculation
    const contractsToSignCount = projects.filter(
      (p) => p.contract && ["SENT", "DOWNLOADED"].includes(p.contract.status)
    ).length;
    const paymentProofsNeededCount = projects.filter(
      (p) => p.payment && p.payment.status === "PENDING"
    ).length;

    const unreadDocumentsCount = await db.partnerDocument.count({
      where: {
        OR: [{ brokerProfileId: profile.id }, { brokerProfileId: null }],
        isRead: false,
      },
    });

    const unreadNotificationsCount = await db.notification.count({
      where: { userId: user.id, isRead: false },
    });

    const [
      submittedLeadsCount,
      convertedLeadsCount,
      convertedDirectProjectsCount,
      payoutMethodsCount,
      withdrawalRows,
    ] = await Promise.all([
      db.lead.count({ where: { brokerProfileId: profile.id } }),
      db.lead.count({ where: { brokerProfileId: profile.id, status: "CONVERTED" } }),
      db.project.count({ where: { brokerProfileId: profile.id } }),
      db.brokerPayoutMethod.count({ where: { brokerProfileId: profile.id, isActive: true } }),
      db.brokerWithdrawalRequest.findMany({
        where: { brokerProfileId: profile.id },
        select: { amount: true, status: true },
      }),
    ]);

    let withdrawnPaid = 0;
    let requestedOrLocked = 0;
    for (const w of withdrawalRows) {
      if (w.status === "COMPLETED") withdrawnPaid += w.amount || 0;
      else if (["PENDING", "APPROVED", "PROCESSING"].includes(w.status)) {
        requestedOrLocked += w.amount || 0;
      }
    }
    const grossEarned = commissions.reduce((sum, c) => sum + (c.commissionAmount || 0), 0);
    const availableForWithdrawal = Math.max(0, grossEarned - withdrawnPaid - requestedOrLocked);

    // Upcoming Milestones
    const upcomingMilestones = projects
      .flatMap((p) =>
        p.milestones
          .filter((m) => m.status !== "COMPLETED")
          .map((m) => ({
            id: m.id,
            title: m.title,
            targetDate: m.targetDate ? m.targetDate.toISOString() : new Date().toISOString(),
            projectName: p.projectName,
            projectCode: p.projectCode,
            status: m.status,
            isCompleted: false,
          }))
      )
      .slice(0, 5);

    // Recent Activity
    const recentLogs = await db.auditLog.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 6,
    });

    const recentActivity = recentLogs.map((log) => ({
      id: log.id,
      action: log.action,
      resource: log.resource,
      details: log.details,
      createdAt: log.createdAt.toISOString(),
    }));

    const origin = process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in";
    const referralCode = profile.referralCode || "";

    res.status(200).json({
      success: true,
      data: {
        profile: {
          id: user.id,
          partnerId: profile.partnerId,
          name: dbUser?.name || user.name || "Partner",
          email: dbUser?.email || user.email || "",
          phone: dbUser?.phone || null,
          avatarUrl: dbUser?.avatarUrl || null,
          referralCode,
          onboardingComplete: profile.onboardingCompleted,
          missingOnboardingSteps: [],
        },
        readiness: {
          phoneConfigured: Boolean(dbUser?.phone),
          aadhaarSubmitted: Boolean(profile.aadhaarNumber && profile.aadhaarImageUrl),
          kycStatus: profile.kycStatus,
          payoutMethodConfigured: payoutMethodsCount > 0,
          onboardingCompleted: profile.onboardingCompleted,
        },
        stats: {
          leads: {
            ...leadStats,
            submittedCount: submittedLeadsCount,
            convertedCount: convertedLeadsCount,
          },
          projects: {
            ...projectStats,
            convertedProjectsCount: convertedDirectProjectsCount + projects.length,
          },
          earnings: {
            totalEarned: grossEarned || totalEarned,
            availableForWithdrawal,
            requestedOrLocked,
            withdrawnPaid,
            pending,
            eligible,
            requested,
            paid,
            thisMonth,
          },
        },
        pendingActions: {
          contractsToSignCount,
          paymentProofsNeededCount,
          unreadDocumentsCount,
          unreadNotificationsCount,
        },
        referral: {
          code: referralCode,
          referralCode,
          leadReferralUrl: referralCode ? `${origin}/lead/${referralCode}` : `${origin}/business-partner`,
          projectStartUrl: referralCode ? `${origin}/project/start/${referralCode}` : `${origin}/projects/new`,
          totalClicks: 0,
          totalLeads: projects.length,
          totalReferredLeads: projects.length,
          convertedProjects: projectStats.COMPLETED || 0,
          convertedReferredLeads: projectStats.COMPLETED || 0,
        },
        upcomingMilestones,
        recentActivity,
      },
    });
  })
);

// ─── 2. ANALYTICS EARNINGS (GET /api/v1/broker/analytics/earnings) ──────────
brokerRouter.get(
  "/analytics/earnings",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const commissions = await db.commission.findMany({
      where: { brokerProfileId: profile.id },
      orderBy: { createdAt: "asc" },
    });

    const projects = await db.partnerProject.findMany({
      where: { brokerProfileId: profile.id },
      select: { requiredService: true, status: true },
    });

    // 12-month earnings trend
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const monthlyMap = new Map<string, { paid: number; eligible: number; count: number }>();

    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${monthNames[d.getMonth()]} ${d.getFullYear().toString().slice(2)}`;
      monthlyMap.set(key, { paid: 0, eligible: 0, count: 0 });
    }

    for (const c of commissions) {
      const date = c.paidAt || c.createdAt;
      const key = `${monthNames[date.getMonth()]} ${date.getFullYear().toString().slice(2)}`;
      if (monthlyMap.has(key)) {
        const entry = monthlyMap.get(key)!;
        entry.count += 1;
        if (c.status === "PAID") entry.paid += c.commissionAmount || 0;
        if (c.status === "ELIGIBLE") entry.eligible += c.commissionAmount || 0;
      }
    }

    const monthlyEarnings = Array.from(monthlyMap.entries()).map(([month, data]) => ({
      month,
      paid: data.paid,
      eligible: data.eligible,
      count: data.count,
    }));

    // Funnel
    const totalProjects = projects.length;
    const requestedCount = projects.filter((p) => p.status === "PROJECT_REQUESTED").length;
    const reviewingCount = projects.filter((p) => ["REVIEWING", "DISCUSSION"].includes(p.status)).length;
    const contractCount = projects.filter((p) => ["CONTRACT_SENT", "CONTRACT_SIGNED", "APPROVED"].includes(p.status)).length;
    const inProgressCount = projects.filter((p) => ["IN_PROGRESS", "DELIVERED"].includes(p.status)).length;
    const completedCount = projects.filter((p) => p.status === "COMPLETED").length;

    const funnel = [
      { step: "INTAKE", label: "Project Requests", count: totalProjects, percentage: totalProjects > 0 ? 100 : 0 },
      { step: "SCOPING", label: "Under Review / Scoping", count: reviewingCount + contractCount + inProgressCount + completedCount, percentage: totalProjects > 0 ? Math.round(((reviewingCount + contractCount + inProgressCount + completedCount) / totalProjects) * 100) : 0 },
      { step: "CONTRACTED", label: "Contract Finalized", count: contractCount + inProgressCount + completedCount, percentage: totalProjects > 0 ? Math.round(((contractCount + inProgressCount + completedCount) / totalProjects) * 100) : 0 },
      { step: "DELIVERED", label: "Completed & Settled", count: completedCount, percentage: totalProjects > 0 ? Math.round((completedCount / totalProjects) * 100) : 0 },
    ];

    // Service types breakdown
    const serviceMap = new Map<string, { count: number; totalEarned: number }>();
    for (const p of projects) {
      const s = p.requiredService || "Custom Development";
      if (!serviceMap.has(s)) serviceMap.set(s, { count: 0, totalEarned: 0 });
      serviceMap.get(s)!.count += 1;
    }

    const serviceTypes = Array.from(serviceMap.entries()).map(([serviceType, data]) => ({
      serviceType,
      count: data.count,
      totalEarned: data.totalEarned,
    }));

    res.status(200).json({
      success: true,
      data: {
        monthlyEarnings,
        funnel,
        serviceTypes,
      },
    });
  })
);

// ─── 3. PROFILE (GET & PATCH /api/v1/broker/profile) ────────────────────────
brokerRouter.get(
  "/profile",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const [profile, dbUser, payoutMethods] = await Promise.all([
      getOrCreateBrokerProfile(user.id),
      db.user.findUnique({
        where: { id: user.id },
        select: { id: true, name: true, email: true, phone: true, avatarUrl: true, address: true, mustChangePassword: true, createdAt: true },
      }),
      db.brokerPayoutMethod.findMany({
        where: { brokerProfileId: (await getOrCreateBrokerProfile(user.id)).id, isActive: true },
      }),
    ]);

    const bankMethod = payoutMethods.find((m) => m.type === "BANK");
    const upiMethod = payoutMethods.find((m) => m.type === "UPI");
    const hasPayoutMethod = Boolean(bankMethod || upiMethod);
    const hasKyc = Boolean(profile.aadhaarNumber && profile.aadhaarImageUrl);
    const gate = computePartnerOnboardingState(dbUser, profile);
    const isCompleted = gate.isCompleted;

    const aadhaarMasked = maskAadhaar(profile.aadhaarNumber);

    res.status(200).json({
      success: true,
      data: {
        profile: {
          id: user.id,
          name: dbUser?.name || user.name || "Partner",
          email: dbUser?.email || user.email || "",
          phone: dbUser?.phone || "",
          address: dbUser?.address || "",
          avatarUrl: dbUser?.avatarUrl || "",
          createdAt: dbUser?.createdAt ? dbUser.createdAt.toISOString() : new Date().toISOString(),
          brokerProfile: {
            id: profile.id,
            partnerId: profile.partnerId,
            referralCode: profile.referralCode,
            companyName: profile.companyName,
            designation: profile.designation,
            whatsapp: profile.whatsapp,
            city: profile.city,
            state: profile.state,
            country: profile.country || "India",
            website: profile.website,
            aadhaarMasked,
            aadhaarImageUrl: profile.aadhaarImageUrl || "",
            kycStatus: profile.kycStatus || "PENDING",
            kycRemarks: profile.kycRemarks || "",
            onboardingCompleted: isCompleted,
            payoutMethod: bankMethod ? "BANK_TRANSFER" : upiMethod ? "UPI" : "BANK_TRANSFER",
            payoutDetails: {
              accountHolder: bankMethod?.accountHolderName || "",
              accountNumberMasked: bankMethod?.accountNumber ? `••••${bankMethod.accountNumber.slice(-4)}` : "",
              bankName: bankMethod?.bankName || "",
              ifsc: bankMethod?.ifscCode || "",
              upiIdMasked: upiMethod?.upiId ? `${upiMethod.upiId.slice(0, 3)}••••@${upiMethod.upiId.split("@")[1] || "upi"}` : "",
            },
            panNumberMasked: "••••••••••",
          },
          onboarding: {
            isCompleted,
            checklist: {
              profileDetails: Boolean(dbUser?.name && dbUser?.phone),
              payoutDetails: hasPayoutMethod,
              kycCompleted: hasKyc,
              termsAccepted: true,
              referralGenerated: Boolean(profile.referralCode),
            },
          },
        },
      },
    });
  })
);

brokerRouter.patch(
  "/profile",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const {
      name,
      phone,
      address,
      companyName,
      designation,
      whatsapp,
      city,
      state,
      country,
      website,
    } = req.body || {};

    if (name || phone || address) {
      await db.user.update({
        where: { id: user.id },
        data: {
          ...(name ? { name: String(name).trim() } : {}),
          ...(phone ? { phone: String(phone).trim() } : {}),
          ...(address ? { address: String(address).trim() } : {}),
        },
      });
    }

    const updatedProfile = await db.brokerProfile.update({
      where: { id: profile.id },
      data: {
        ...(companyName !== undefined ? { companyName: String(companyName).trim() } : {}),
        ...(designation !== undefined ? { designation: String(designation).trim() } : {}),
        ...(whatsapp !== undefined ? { whatsapp: String(whatsapp).trim() } : {}),
        ...(city !== undefined ? { city: String(city).trim() } : {}),
        ...(state !== undefined ? { state: String(state).trim() } : {}),
        ...(country !== undefined ? { country: String(country).trim() } : {}),
        ...(website !== undefined ? { website: String(website).trim() } : {}),
      },
    });

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "BROKER_PROFILE_UPDATED",
        resource: "BrokerProfile",
        details: { profileId: profile.id },
      },
    });

    res.status(200).json({
      success: true,
      message: "Partner profile updated successfully.",
      data: { profile: updatedProfile },
    });
  })
);

brokerRouter.post(
  "/profile/terms",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "PARTNER_TERMS_ACCEPTED",
        resource: "BrokerProfile",
        details: { acceptedAt: new Date().toISOString() },
      },
    });

    res.status(200).json({ success: true, message: "Partnership terms confirmed and recorded." });
  })
);

// ─── 3b. STRICT 3-STEP PARTNER ONBOARDING GATE ──────────────────────────────
brokerRouter.get(
  "/onboarding/status",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const [dbUser, profile] = await Promise.all([
      db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          mustChangePassword: true,
        },
      }),
      getOrCreateBrokerProfile(userId),
    ]);
    const gate = computePartnerOnboardingState(dbUser, profile);
    res.status(200).json({
      success: true,
      data: {
        ...gate,
        refundableRule:
          "₹499 onboarding fee is 100% refundable after bringing and completing 1 successful client/project with Axivon Technologies.",
        onboardingFeeAmount: profile.onboardingFeeAmount || 499,
        onboardingFeePaidAt: profile.onboardingFeePaidAt,
        onboardingFeeOrderId: profile.onboardingFeeOrderId,
        onboardingFeePaymentId: profile.onboardingFeePaymentId,
        kycStatus: profile.kycStatus,
        kycSubmittedAt: profile.kycSubmittedAt,
        agreementAcceptedAt: profile.agreementAcceptedAt,
        profile: {
          name: dbUser?.name || "",
          email: dbUser?.email || "",
          phone: dbUser?.phone || "",
          aadhaarImageUrl: profile.aadhaarImageUrl || "",
          aadhaarMasked: maskAadhaar(profile.aadhaarNumber),
        },
      },
    });
  }),
);

brokerRouter.post(
  "/onboarding/password",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const body = z
      .object({
        currentPassword: z.string().optional(),
        newPassword: z
          .string()
          .min(8, "New password must be at least 8 characters")
          .max(128),
      })
      .strict()
      .parse(req.body || {});

    const dbUser = await db.user.findUnique({
      where: { id: userId },
      select: { id: true, passwordHash: true, mustChangePassword: true },
    });
    if (!dbUser?.passwordHash) {
      throw new ApiError(400, "Account is not configured for password login.");
    }
    if (!body.currentPassword || !(await verifyPassword(body.currentPassword, dbUser.passwordHash))) {
      throw new ApiError(400, "Enter your current password.");
    }
    if (body.newPassword === body.currentPassword) {
      throw new ApiError(400, "Choose a different permanent password.");
    }
    const session = await resolveVerifiedSession(req);
    if (!session) throw new ApiError(401, "Sign in again.");
    const newHash = await hashPassword(body.newPassword);
    const profile = await getOrCreateBrokerProfile(userId);
    const sessionDays = 30;
    const newToken = await signSession({
      userId, role: req.user!.role, sessionId: crypto.randomUUID(), mustChangePassword: false,
    }, "30d");
    await db.$transaction([
      db.user.update({ where: { id: userId, passwordHash: dbUser.passwordHash }, data: { passwordHash: newHash, mustChangePassword: false } }),
      db.brokerProfile.update({ where: { id: profile.id }, data: { passwordChangedAt: new Date() } }),
      db.session.deleteMany({ where: { userId, token: { not: session.token } } }),
      db.refreshToken.deleteMany({ where: { userId } }),
      db.session.update({ where: { token: session.token }, data: { token: newToken, expiresAt: new Date(Date.now() + sessionDays * 86400000) } }),
    ]);
    res.cookie(
      "axivon_session",
      newToken,
      getSessionCookieOptions(req, sessionDays * 24 * 60 * 60 * 1000),
    );

    res.status(200).json({
      success: true,
      message: "Permanent password saved. Proceed to KYC & Agreement Checkout.",
    });
  }),
);

brokerRouter.post(
  "/onboarding/kyc",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const data = z
      .object({
        name: z.string().trim().min(2).max(120),
        phone: z.string().trim().min(7).max(20),
        email: z.string().trim().email().toLowerCase(),
        aadhaarNumber: z
          .string()
          .trim()
          .regex(/^\d{12}$/, "Enter a valid 12-digit Aadhaar number")
          .optional()
          .or(z.literal("")),
        aadhaarImageUrl: z.string().trim().min(5).max(2000),
        agreementAccepted: z.literal(true, {
          message: "You must accept the Partner Agreement Checkout to continue",
        }),
        agreementVersion: z.string().trim().max(32).default("1.0.0"),
      })
      .strict()
      .parse(req.body || {});

    const profile = await getOrCreateBrokerProfile(userId);
    if (req.user!.mustChangePassword || !profile.passwordChangedAt) throw new ApiError(403, "Set your permanent password first.");
    if (data.email !== req.user!.email.toLowerCase()) throw new ApiError(400, "Use your signed-in email address.");
    if (!profile.aadhaarVaultKey || data.aadhaarImageUrl !== getVaultAccessUrl(profile.aadhaarVaultKey)) {
      throw new ApiError(400, "Upload your Aadhaar image before submitting KYC.");
    }
    const encryptedAadhaar = data.aadhaarNumber
      ? encryptSensitiveField(data.aadhaarNumber)
      : profile.aadhaarNumber;
    const now = new Date();

    await db.$transaction([
      db.user.update({
        where: { id: userId },
        data: {
          name: data.name,
          phone: data.phone,
        },
      }),
      db.brokerProfile.update({
        where: { id: profile.id },
        data: {
          ...(encryptedAadhaar ? { aadhaarNumber: encryptedAadhaar } : {}),
          aadhaarImageUrl: data.aadhaarImageUrl,
          kycStatus: "SUBMITTED",
          kycSubmittedAt: now,
          agreementAcceptedAt: now,
          agreementVersion: data.agreementVersion,
        },
      }),
      db.auditLog.create({
        data: {
          userId,
          action: "BROKER_KYC_SUBMITTED",
          resource: "BrokerProfile",
          details: {
            profileId: profile.id,
            agreementVersion: data.agreementVersion,
            hasAadhaarImage: true,
          },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      message: "KYC & Partner Agreement saved. Proceed to ₹499 onboarding fee.",
    });
  }),
);

brokerRouter.post(
  "/onboarding/payment/order",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const profile = await getOrCreateBrokerProfile(userId);
    if (profile.onboardingFeePaidAt) {
      return res.status(200).json({
        success: true,
        alreadyPaid: true,
        data: {
          orderId: profile.onboardingFeeOrderId,
          amount: 49900,
          amountInr: 499,
          currency: "INR",
        },
      });
    }

    const gate = computePartnerOnboardingState(req.user!, profile);
    if (gate.currentStep !== "PAYMENT") throw new ApiError(403, "Complete password and KYC first.");
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    if (!keyId || !process.env.RAZORPAY_KEY_SECRET?.trim()) throw new ApiError(503, "Razorpay checkout is unavailable.");
    if (profile.onboardingFeeOrderId?.startsWith("order_") && !profile.onboardingFeeOrderId.startsWith("order_sim_")) {
      return res.json({ success: true, data: { orderId: profile.onboardingFeeOrderId, amount: 49900, currency: "INR", keyId } });
    }

    const order = await createRazorpayOrder({
      amount: 499,
      currency: "INR",
      receipt: `AXV-PRT-${profile.id.slice(-10)}-${Date.now().toString().slice(-6)}`,
      notes: {
        purpose: "PARTNER_ONBOARDING_FEE",
        userId,
        brokerProfileId: profile.id,
      },
    });

    if (order.isSimulated || !order.keyId) throw new ApiError(503, "Razorpay checkout is unavailable.");
    const saved = await db.brokerProfile.updateMany({
      where: { id: profile.id, onboardingFeeOrderId: profile.onboardingFeeOrderId, onboardingFeePaidAt: null },
      data: {
        onboardingFeeAmount: 499,
        onboardingFeeOrderId: order.orderId,
      },
    });

    if (!saved.count) throw new ApiError(409, "Checkout changed. Retry to resume the current order.");
    res.status(200).json({
      success: true,
      data: {
        ...order,
        amountInr: 499,
        refundableRule:
          "₹499 is 100% refundable after completing 1 successful client/project with Axivon Technologies.",
      },
    });
  }),
);

brokerRouter.post(
  "/onboarding/payment/verify",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const body = z
      .object({
        razorpay_order_id: z.string().trim().min(4).max(120),
        razorpay_payment_id: z.string().trim().min(4).max(120),
        razorpay_signature: z.string().trim().max(256).default(""),
      })
      .strict()
      .parse(req.body || {});

    const profile = await getOrCreateBrokerProfile(userId);
    const orderId = profile.onboardingFeeOrderId;
    if (!orderId || orderId !== body.razorpay_order_id ||
        !verifyRazorpayPaymentSignature(orderId, body.razorpay_payment_id, body.razorpay_signature)) {
      throw new ApiError(400, "Payment verification failed.");
    }
    if (profile.onboardingFeePaidAt && profile.onboardingFeePaymentId === body.razorpay_payment_id) {
      return res.json({ success: true, idempotent: true });
    }
    if (computePartnerOnboardingState(req.user!, profile).currentStep !== "PAYMENT") {
      throw new ApiError(409, "Refresh your onboarding status.");
    }
    const payment = await fetchRazorpayPayment(body.razorpay_payment_id);
    if (payment.order_id !== orderId || payment.status !== "captured" || payment.amount !== 49900 || payment.currency !== "INR") {
      throw new ApiError(409, "A captured ₹499 payment for this order is required.");
    }
    const result = await db.$transaction(async (tx) => {
      const updated = await tx.brokerProfile.updateMany({
        where: { id: profile.id, onboardingFeeOrderId: orderId, onboardingFeePaidAt: null },
        data: {
          onboardingFeePaidAt: new Date(),
          onboardingFeePaymentId: body.razorpay_payment_id,
          onboardingFeeSignature: body.razorpay_signature,
          onboardingCompleted: true,
        },
      });
      if (updated.count > 0) {
        await tx.auditLog.create({
          data: {
            userId,
            action: "BROKER_ONBOARDING_FEE_PAID",
            resource: "BrokerProfile",
            details: {
              profileId: profile.id,
              amountInr: 499,
              orderId,
              paymentId: body.razorpay_payment_id,
              correlationId: getCurrentCorrelationId() || (req as any).requestId || null,
            },
          },
        });
        return { idempotent: false };
      }

      const latest = await tx.brokerProfile.findUnique({
        where: { id: profile.id },
        select: {
          onboardingFeeOrderId: true,
          onboardingFeePaidAt: true,
          onboardingFeePaymentId: true,
        },
      });

      if (
        latest?.onboardingFeePaidAt &&
        latest.onboardingFeeOrderId === orderId &&
        latest.onboardingFeePaymentId === body.razorpay_payment_id
      ) {
        return { idempotent: true };
      }

      throw new ApiError(
        409,
        "Onboarding payment state changed concurrently. Please refresh your onboarding status.",
      );
    });

    res.status(200).json({
      success: true,
      ...(result.idempotent ? { idempotent: true } : {}),
      message: "₹499 onboarding payment verified.",
    });
  }),
);

brokerRouter.post(
  "/onboarding/welcome-dismiss",
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const profile = await getOrCreateBrokerProfile(userId);
    if (!computePartnerOnboardingState(req.user!, profile).isCompleted) throw new ApiError(403, "Finish onboarding first.");
    await db.brokerProfile.update({
      where: { id: profile.id },
      data: { welcomePopupDismissedAt: new Date() },
    });
    res.status(200).json({ success: true });
  }),
);

brokerRouter.post(
  "/profile/password",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const { currentPassword, newPassword } = req.body || {};

    if (!currentPassword || !newPassword || newPassword.length < 8) {
      throw new ApiError(400, "Current password and minimum 8-character new password required.");
    }

    const dbUser = await db.user.findUnique({ where: { id: user.id } });
    if (!dbUser?.passwordHash) {
      throw new ApiError(400, "User account not configured for password authentication.");
    }

    const valid = await verifyPassword(currentPassword, dbUser.passwordHash);
    if (!valid) {
      throw new ApiError(400, "Current password is incorrect.");
    }

    const newHash = await hashPassword(newPassword);
    await db.user.update({
      where: { id: user.id },
      data: { passwordHash: newHash },
    });

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "BROKER_PASSWORD_CHANGED",
        resource: "User",
      },
    });

    res.status(200).json({ success: true, message: "Password updated successfully." });
  })
);

brokerRouter.post(
  "/profile/avatar",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const { avatarUrl } = req.body || {};

    if (avatarUrl) {
      await db.user.update({
        where: { id: user.id },
        data: { avatarUrl: String(avatarUrl).trim() },
      });
    }

    res.status(200).json({ success: true, message: "Avatar updated successfully." });
  })
);

brokerRouter.post(
  "/referral/generate",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const randomCode = `AX-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const updated = await db.brokerProfile.update({
      where: { id: profile.id },
      data: { referralCode: randomCode },
    });

    res.status(200).json({
      success: true,
      data: { referralCode: updated.referralCode },
    });
  })
);

// ─── 4. LEADS (GET & POST /api/v1/broker/leads) ─────────────────────────────
brokerRouter.get(
  "/leads",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "15"), 10)));
    const search = String(req.query.search || "").trim();
    const status = String(req.query.status || "").trim();

    const where: any = { brokerProfileId: profile.id };
    if (status && status !== "ALL") {
      where.status = status;
    }
    if (search) {
      where.OR = [
        { clientName: { contains: search, mode: "insensitive" } },
        { companyName: { contains: search, mode: "insensitive" } },
        { projectName: { contains: search, mode: "insensitive" } },
        { projectCode: { contains: search, mode: "insensitive" } },
      ];
    }

    const [total, leads] = await Promise.all([
      db.partnerProject.count({ where }),
      db.partnerProject.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    // Format for frontend
    const formatted = leads.map((l) => ({
      id: l.id,
      leadCode: l.projectCode,
      name: l.clientName,
      email: l.clientEmail,
      phone: l.clientPhone,
      whatsapp: l.clientWhatsapp,
      companyName: l.companyName,
      designation: l.clientDesignation,
      industry: l.industry,
      city: l.city,
      serviceInterest: l.requiredService,
      budget: l.projectBudget,
      timeline: l.expectedTimeline,
      message: l.detailedRequirement,
      status: l.status === "PROJECT_REQUESTED" ? "NEW" : l.status === "COMPLETED" ? "CONVERTED" : "QUALIFIED",
      createdAt: l.createdAt.toISOString(),
      updatedAt: l.updatedAt.toISOString(),
    }));

    res.status(200).json({
      success: true,
      data: formatted,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  })
);

brokerRouter.post(
  ["/leads", "/leads/create"],
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const {
      name,
      email,
      phone,
      whatsapp,
      companyName,
      designation,
      industry,
      city,
      state,
      country,
      serviceInterest,
      budget,
      timeline,
      message,
    } = req.body || {};

    if (!name || !email || !companyName) {
      throw new ApiError(400, "Prospect Name, Email, and Company Name are required.");
    }

    const projectCode = `PRJ-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const project = await db.partnerProject.create({
      data: {
        projectCode,
        brokerProfileId: profile.id,
        clientName: String(name).trim(),
        clientEmail: String(email).trim().toLowerCase(),
        clientPhone: String(phone || "Not provided").trim(),
        clientWhatsapp: whatsapp ? String(whatsapp).trim() : null,
        clientDesignation: designation ? String(designation).trim() : null,
        companyName: String(companyName).trim(),
        industry: String(industry || "Technology").trim(),
        city: String(city || "Mumbai").trim(),
        state: String(state || "Maharashtra").trim(),
        country: String(country || "India").trim(),
        projectName: `${companyName} ${serviceInterest || "System"}`,
        requiredService: String(serviceInterest || "Custom Engineering").trim(),
        detailedRequirement: String(message || "Inquiry submitted via Partner Portal").trim(),
        expectedTimeline: String(timeline || "4-8 weeks").trim(),
        projectBudget: String(budget || "₹2,50,000 - ₹5,00,000").trim(),
        status: "PROJECT_REQUESTED",
      },
    });

    const leadCount = await db.lead.count();
    const leadCode = `LD-${String(leadCount + 1).padStart(4, "0")}`;
    await db.lead.create({
      data: {
        leadCode,
        name: String(name).trim(),
        email: String(email).trim().toLowerCase(),
        phone: phone ? String(phone).trim() : null,
        whatsapp: whatsapp ? String(whatsapp).trim() : null,
        companyName: String(companyName).trim(),
        designation: designation ? String(designation).trim() : null,
        industry: industry ? String(industry).trim() : null,
        city: city ? String(city).trim() : null,
        state: state ? String(state).trim() : null,
        country: country ? String(country).trim() : "India",
        serviceInterest: String(serviceInterest || "Custom Engineering").trim(),
        timeline: timeline ? String(timeline).trim() : null,
        message: message ? String(message).trim() : null,
        source: "BROKER",
        brokerProfileId: profile.id,
        status: "NEW",
      },
    }).catch(() => {});

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "BROKER_LEAD_SUBMITTED",
        resource: "PartnerProject",
        details: { projectCode, clientEmail: email },
      },
    });

    res.status(201).json({
      success: true,
      leadCode: project.projectCode,
      message: "Lead created and credited to your partner account.",
      data: project,
    });
  })
);

// ─── 5. PROJECTS (GET /api/v1/broker/projects & /:id) ───────────────────────
brokerRouter.get(
  "/projects",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "15"), 10)));
    const search = String(req.query.search || "").trim();
    const status = String(req.query.status || "").trim();

    const where: any = { brokerProfileId: profile.id };
    if (status && status !== "ALL") where.status = status;
    if (search) {
      where.OR = [
        { projectName: { contains: search, mode: "insensitive" } },
        { projectCode: { contains: search, mode: "insensitive" } },
        { companyName: { contains: search, mode: "insensitive" } },
      ];
    }

    const [total, projects] = await Promise.all([
      db.partnerProject.count({ where }),
      db.partnerProject.findMany({
        where,
        include: {
          contract: true,
          payment: true,
          commission: true,
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    res.status(200).json({
      success: true,
      data: projects,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  })
);

brokerRouter.get(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const project = await db.partnerProject.findFirst({
      where: {
        id: req.params.id,
        brokerProfileId: profile.id,
      },
      include: {
        milestones: { orderBy: { order: "asc" } },
        documents: { orderBy: { createdAt: "desc" } },
        contract: { include: { versions: { orderBy: { versionNumber: "desc" } } } },
        payment: true,
        commission: true,
      },
    });

    if (!project) {
      throw new ApiError(404, "Project not found or access denied.");
    }

    res.status(200).json({
      success: true,
      data: project,
    });
  })
);

// ─── 6. COMMISSIONS (GET & POST /api/v1/broker/commissions) ─────────────────
brokerRouter.get(
  "/commissions",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "15"), 10)));
    const search = String(req.query.search || "").trim();
    const status = String(req.query.status || "").trim();

    const where: any = { brokerProfileId: profile.id };
    if (status && status !== "ALL") where.status = status;
    if (search) {
      where.partnerProject = {
        OR: [
          { projectName: { contains: search, mode: "insensitive" } },
          { projectCode: { contains: search, mode: "insensitive" } },
          { companyName: { contains: search, mode: "insensitive" } },
        ],
      };
    }

    const [total, commissions, allCommissions] = await Promise.all([
      db.commission.count({ where }),
      db.commission.findMany({
        where,
        include: {
          partnerProject: {
            select: {
              projectCode: true,
              projectName: true,
              clientName: true,
              companyName: true,
              status: true,
            },
          },
          commissionRule: {
            select: {
              name: true,
              type: true,
              value: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      db.commission.findMany({
        where: { brokerProfileId: profile.id },
        select: { commissionAmount: true, status: true, paidAt: true },
      }),
    ]);

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    let totalEarned = 0;
    let pending = 0;
    let eligible = 0;
    let requested = 0;
    let processing = 0;
    let paid = 0;
    let thisMonth = 0;

    for (const c of allCommissions) {
      const amt = c.commissionAmount || 0;
      if (c.status === "PAID") {
        totalEarned += amt;
        paid += amt;
        if (c.paidAt && new Date(c.paidAt) >= startOfMonth) thisMonth += amt;
      } else if (c.status === "ELIGIBLE") {
        eligible += amt;
      } else if (c.status === "PENDING") {
        pending += amt;
      } else if (c.status === "PROCESSING") {
        processing += amt;
        requested += amt;
      }
    }

    res.status(200).json({
      success: true,
      data: {
        commissions,
        summary: {
          totalEarned,
          pending,
          eligible,
          requested,
          processing,
          paid,
          thisMonth,
        },
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit) || 1,
        },
      },
    });
  })
);

brokerRouter.post(
  "/commissions/estimate",
  asyncHandler(async (req: Request, res: Response) => {
    const { projectValue, commissionRate } = req.body || {};
    const val = parseFloat(String(projectValue || 0));
    const rate = parseFloat(String(commissionRate || 10));

    const gross = (val * rate) / 100;
    const tds = gross * 0.1; // 10% TDS statutory deduction in India
    const net = gross - tds;

    res.status(200).json({
      success: true,
      data: {
        projectValue: val,
        commissionRate: rate,
        grossCommission: Math.round(gross),
        tdsDeduction: Math.round(tds),
        netPayout: Math.round(net),
      },
    });
  })
);

brokerRouter.post(
  "/commissions/payout-request",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const { commissionId, payoutMethod, details, notes } = req.body || {};

    const where: any = {
      brokerProfileId: profile.id,
      status: "ELIGIBLE",
    };
    if (commissionId) where.id = commissionId;

    const count = await db.commission.count({ where });
    if (count === 0) {
      throw new ApiError(400, "No eligible commissions found for payout request.");
    }

    const ref = `PAYOUT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    await db.commission.updateMany({
      where,
      data: {
        status: "PROCESSING",
        payoutRequestedAt: new Date(),
        payoutMethod: payoutMethod || "BANK_TRANSFER",
        payoutDetails: details || null,
        payoutNotes: notes || null,
        payoutReference: ref,
      },
    });

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "BROKER_PAYOUT_REQUESTED",
        resource: "Commission",
        details: { payoutReference: ref, method: payoutMethod },
      },
    });

    res.status(200).json({
      success: true,
      message: `Payout request ${ref} submitted for verification and bank settlement.`,
      payoutReference: ref,
    });
  })
);

brokerRouter.get(
  "/commissions/export",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const commissions = await db.commission.findMany({
      where: { brokerProfileId: profile.id },
      include: { partnerProject: true },
      orderBy: { createdAt: "desc" },
    });

    let csv = "ID,Project Code,Project Name,Amount,Status,Payout Ref,Date\n";
    for (const c of commissions) {
      csv += `"${c.id}","${c.partnerProject?.projectCode || ""}","${c.partnerProject?.projectName || ""}",${c.commissionAmount},"${c.status}","${c.payoutReference || ""}","${c.createdAt.toISOString()}"\n`;
    }

    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=commissions-ledger.csv");
    res.status(200).send(csv);
  })
);

// ─── 7. DOCUMENTS (GET & POST /api/v1/broker/documents) ─────────────────────
brokerRouter.get(
  "/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const category = String(req.query.category || "").trim();
    const search = String(req.query.search || "").trim();

    const where: any = {
      OR: [{ brokerProfileId: profile.id }, { brokerProfileId: null }],
    };
    if (category && category !== "ALL") where.category = category;
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { description: { contains: search, mode: "insensitive" } },
      ];
    }

    const docs = await db.partnerDocument.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });

    const unreadCount = docs.filter((d) => !d.isRead).length;
    const categories = Array.from(new Set(docs.map((d) => d.category)));

    res.status(200).json({
      success: true,
      data: {
        documents: docs,
        categories,
        unreadCount,
      },
    });
  })
);

brokerRouter.post(
  "/documents/:id/read",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    await db.partnerDocument.updateMany({
      where: {
        id: req.params.id,
        OR: [{ brokerProfileId: profile.id }, { brokerProfileId: null }],
      },
      data: {
        isRead: true,
        readAt: new Date(),
      },
    });

    res.status(200).json({ success: true, message: "Document marked as read." });
  })
);

// ─── 8. SUPPORT TICKETS (GET & POST /api/v1/broker/support) ─────────────────
brokerRouter.get(
  "/support",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;

    const issues = await db.qaIssue.findMany({
      where: { reporterId: user.id },
      orderBy: { createdAt: "desc" },
    });

    const formatted = issues.map((i) => ({
      id: i.id,
      ticketCode: `TKT-${i.id.slice(-6).toUpperCase()}`,
      subject: i.title,
      category: "GENERAL",
      priority: i.severity,
      status: i.status === "CLOSED" || i.status === "RESOLVED" ? "RESOLVED" : i.status === "IN_PROGRESS" ? "IN_PROGRESS" : "OPEN",
      createdAt: i.createdAt.toISOString(),
      updatedAt: i.updatedAt.toISOString(),
      messages: [
        {
          id: `msg-${i.id}`,
          sender: "partner",
          senderName: user.name,
          message: i.description,
          createdAt: i.createdAt.toISOString(),
        },
      ],
    }));

    res.status(200).json({
      success: true,
      data: { tickets: formatted },
    });
  })
);

brokerRouter.get(
  "/support/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;

    const issue = await db.qaIssue.findFirst({
      where: { id: req.params.id, reporterId: user.id },
    });

    if (!issue) throw new ApiError(404, "Ticket not found or access denied.");

    const formatted = {
      id: issue.id,
      ticketCode: `TKT-${issue.id.slice(-6).toUpperCase()}`,
      subject: issue.title,
      category: "GENERAL",
      priority: issue.severity,
      status: issue.status === "CLOSED" ? "RESOLVED" : "OPEN",
      createdAt: issue.createdAt.toISOString(),
      updatedAt: issue.updatedAt.toISOString(),
      messages: [
        {
          id: `msg-${issue.id}`,
          sender: "partner",
          senderName: user.name,
          message: issue.description,
          createdAt: issue.createdAt.toISOString(),
        },
      ],
    };

    res.status(200).json({
      success: true,
      data: { ticket: formatted },
    });
  })
);

brokerRouter.post(
  "/support",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const { subject, message, priority } = req.body || {};

    if (!subject || !message) {
      throw new ApiError(400, "Subject and message are required.");
    }

    const issue = await db.qaIssue.create({
      data: {
        title: String(subject).trim(),
        description: String(message).trim(),
        reporterId: user.id,
        severity: priority || "MEDIUM",
        status: "OPEN",
      },
    });

    res.status(201).json({
      success: true,
      message: "Support ticket created successfully.",
      data: { ticket: issue },
    });
  })
);

brokerRouter.post(
  "/support/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const { message } = req.body || {};

    if (!message) throw new ApiError(400, "Reply message required.");

    const issue = await db.qaIssue.findFirst({
      where: { id: req.params.id, reporterId: user.id },
    });
    if (!issue) throw new ApiError(404, "Ticket not found.");

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "BROKER_SUPPORT_REPLY",
        resource: "QaIssue",
        details: { ticketId: issue.id, reply: message },
      },
    });

    res.status(200).json({ success: true, message: "Reply posted to support desk." });
  })
);

// ─── 9. NOTIFICATIONS (GET /api/v1/broker/notifications) ────────────────────
brokerRouter.get(
  "/notifications",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;

    const notifications = await db.notification.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 20,
    });

    res.status(200).json({
      success: true,
      data: notifications,
    });
  })
);

// ─── 10. SINGLE-SLOT PAYOUT DESTINATIONS (BANK & UPI/QR) ─────────────────────
const bankSlotSchema = z.object({
  accountHolderName: z.string().min(2, "Account holder name is required").max(120),
  bankName: z.string().min(2, "Bank name is required").max(120),
  accountNumber: z.string().min(6, "Valid account number is required").max(32),
  ifscCode: z.string().min(4, "Valid IFSC code is required").max(20),
  branch: z.string().max(120).optional().nullable(),
  accountType: z.enum(["SAVINGS", "CURRENT"]).default("SAVINGS"),
});

const upiSlotSchema = z.object({
  upiId: z.string().min(3, "Valid UPI ID is required").max(120).optional().nullable(),
  upiName: z.string().max(120).optional().nullable(),
  qrCodeUrl: z.string().max(2_800_000).optional().nullable(),
});

brokerRouter.get(
  "/payout-methods",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const methods = await db.brokerPayoutMethod.findMany({
      where: { brokerProfileId: profile.id, isActive: true },
    });

    const bank = methods.find((m) => m.type === "BANK") || null;
    const upi = methods.find((m) => m.type === "UPI") || null;

    res.status(200).json({
      success: true,
      data: {
        bank: bank
          ? {
              id: bank.id,
              type: bank.type,
              isActive: bank.isActive,
              accountHolderName: bank.accountHolderName,
              bankName: bank.bankName,
              ifscCode: bank.ifscCode,
              branch: bank.branch,
              accountType: bank.accountType,
              accountNumberMasked: maskAccountNumber(bank.accountNumber),
              createdAt: bank.createdAt,
              updatedAt: bank.updatedAt,
            }
          : null,
        upi,
      },
    });
  })
);

brokerRouter.put(
  "/payout-methods/bank",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const parsed = bankSlotSchema.parse(req.body);

    const saved = await db.$transaction(async (tx) => {
      await tx.brokerPayoutMethod.deleteMany({
        where: { brokerProfileId: profile.id, type: "BANK" },
      });
      return tx.brokerPayoutMethod.create({
        data: {
          brokerProfileId: profile.id,
          type: "BANK",
          isActive: true,
          accountHolderName: parsed.accountHolderName.trim(),
          bankName: parsed.bankName.trim(),
          accountNumber: encryptSensitiveField(parsed.accountNumber.trim()),
          ifscCode: parsed.ifscCode.trim().toUpperCase(),
          branch: parsed.branch ? parsed.branch.trim() : null,
          accountType: parsed.accountType,
        },
      });
    });

    res.status(200).json({
      success: true,
      message: "Bank account saved. Any previous bank account was replaced.",
      data: {
        id: saved.id,
        type: saved.type,
        isActive: saved.isActive,
        accountHolderName: saved.accountHolderName,
        bankName: saved.bankName,
        ifscCode: saved.ifscCode,
        branch: saved.branch,
        accountType: saved.accountType,
        accountNumberMasked: maskAccountNumber(saved.accountNumber),
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
      },
    });
  })
);

brokerRouter.put(
  "/payout-methods/upi",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const parsed = upiSlotSchema.parse(req.body);

    if (!parsed.upiId?.trim() && !parsed.qrCodeUrl?.trim()) {
      throw new ApiError(400, "Provide a UPI ID or QR code image.");
    }

    let finalQrUrl: string | null = parsed.qrCodeUrl ? parsed.qrCodeUrl.trim() : null;
    let qrVaultKey: string | null = extractVaultKeyFromUrl(finalQrUrl);
    let qrMimeType: string | null = null;
    let qrFileSize: number | null = null;

    if (finalQrUrl && /^data:image\//i.test(finalQrUrl)) {
      const { buffer, mimeType } = decodeBase64DataUrl(finalQrUrl);
      const key = buildVaultKey("kyc/upi-qr", profile.id, mimeType);
      const stored = await putVaultObject({
        key,
        body: buffer,
        contentType: mimeType,
        originalName: "upi-qr",
        uploadedBy: user.id,
      });
      qrVaultKey = stored.key;
      qrMimeType = stored.contentType;
      qrFileSize = stored.size;
      finalQrUrl = getVaultAccessUrl(stored.key);
    }

    const saved = await db.$transaction(async (tx) => {
      await tx.brokerPayoutMethod.deleteMany({
        where: { brokerProfileId: profile.id, type: "UPI" },
      });
      return tx.brokerPayoutMethod.create({
        data: {
          brokerProfileId: profile.id,
          type: "UPI",
          isActive: true,
          upiId: parsed.upiId ? parsed.upiId.trim() : null,
          upiName: parsed.upiName ? parsed.upiName.trim() : null,
          qrCodeUrl: finalQrUrl,
          qrVaultKey,
          ...(qrMimeType ? { qrMimeType } : {}),
          ...(qrFileSize ? { qrFileSize } : {}),
        },
      });
    });

    res.status(200).json({
      success: true,
      message: "UPI / QR payout method saved. Any previous UPI/QR was replaced.",
      data: saved,
    });
  })
);

brokerRouter.delete(
  "/payout-methods/:type",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const type = String(req.params.type || "").toUpperCase();
    if (type !== "BANK" && type !== "UPI") {
      throw new ApiError(400, "Invalid payout method type. Expected BANK or UPI.");
    }

    await db.brokerPayoutMethod.deleteMany({
      where: { brokerProfileId: profile.id, type },
    });

    res.status(200).json({
      success: true,
      message: `${type} payout destination removed.`,
    });
  })
);

// ─── 11. BROKER WITHDRAWAL REQUESTS (48-HOUR SLA) ────────────────────────────
async function computeBrokerCommissionBalances(brokerProfileId: string) {
  const [commissions, withdrawals] = await Promise.all([
    db.commission.findMany({
      where: { brokerProfileId, status: { notIn: ["CANCELLED", "REJECTED"] } },
      select: { commissionAmount: true, status: true },
    }),
    db.brokerWithdrawalRequest.findMany({
      where: { brokerProfileId },
      orderBy: { requestedAt: "desc" },
    }),
  ]);

  let totalEarned = 0;
  for (const c of commissions) {
    totalEarned += c.commissionAmount || 0;
  }

  let lockedPending = 0;
  let totalWithdrawn = 0;
  for (const w of withdrawals) {
    if (w.status === "PENDING" || w.status === "APPROVED") {
      lockedPending += w.amount;
    } else if (w.status === "COMPLETED") {
      totalWithdrawn += w.amount;
    }
  }

  const availableBalance = Math.max(0, totalEarned - lockedPending - totalWithdrawn);
  return {
    totalEarned,
    lockedPending,
    totalWithdrawn,
    availableBalance,
    withdrawals,
  };
}

brokerRouter.get(
  "/withdrawals",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const balances = await computeBrokerCommissionBalances(profile.id);

    res.status(200).json({
      success: true,
      data: {
        ...balances,
        slaHours: 48,
      },
    });
  })
);

const withdrawalCreateSchema = z.object({
  amount: z.number().positive("Withdrawal amount must be greater than 0"),
  payoutMethodType: z.enum(["BANK", "UPI"]),
});

brokerRouter.post(
  "/withdrawals",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const parsed = withdrawalCreateSchema.parse(req.body);

    const [balances, method] = await Promise.all([
      computeBrokerCommissionBalances(profile.id),
      db.brokerPayoutMethod.findUnique({
        where: {
          brokerProfileId_type: {
            brokerProfileId: profile.id,
            type: parsed.payoutMethodType,
          },
        },
      }),
    ]);

    if (!method || !method.isActive) {
      throw new ApiError(
        400,
        `No active ${parsed.payoutMethodType} destination configured. Please save it in Settings first.`
      );
    }

    if (parsed.amount > balances.availableBalance) {
      throw new ApiError(
        400,
        `Requested amount (INR ${parsed.amount.toLocaleString("en-IN")}) exceeds available commission balance (INR ${balances.availableBalance.toLocaleString("en-IN")}).`
      );
    }

    const now = new Date();
    const slaDueAt = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    const referenceCode = `WD-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const snapshot =
      parsed.payoutMethodType === "BANK"
        ? {
            type: "BANK",
            accountHolderName: method.accountHolderName,
            bankName: method.bankName,
            accountNumberMasked: maskAccountNumber(method.accountNumber),
            ifscCode: method.ifscCode,
            accountType: method.accountType,
          }
        : {
            type: "UPI",
            upiId: method.upiId,
            upiName: method.upiName,
            qrCodeUrl: method.qrCodeUrl,
          };

    const withdrawal = await db.brokerWithdrawalRequest.create({
      data: {
        referenceCode,
        brokerProfileId: profile.id,
        amount: parsed.amount,
        currency: "INR",
        payoutMethodType: parsed.payoutMethodType,
        payoutSnapshot: snapshot,
        status: "PENDING",
        slaDueAt,
        requestedAt: now,
      },
    });

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "BROKER_WITHDRAWAL_REQUESTED",
        resource: "BrokerWithdrawalRequest",
        details: {
          referenceCode,
          amount: parsed.amount,
          payoutMethodType: parsed.payoutMethodType,
          slaDueAt: slaDueAt.toISOString(),
        },
      },
    });

    void recordEntityActivity({
      actorId: user.id,
      action: "WITHDRAWAL_REQUESTED",
      entityType: "BROKER_PAYOUT",
      entityId: profile.id,
      summary: `Withdrawal ${referenceCode} requested for INR ${parsed.amount.toLocaleString("en-IN")} (${parsed.payoutMethodType})`,
      metadata: { referenceCode, amount: parsed.amount, withdrawalId: withdrawal.id },
    });

    const adminRoles = await db.userRole.findMany({
      where: { role: { name: { in: ["ADMIN", "FOUNDER", "CO_FOUNDER"] } } },
      select: { userId: true },
    }).catch(() => []);
    const adminIds = Array.from(new Set(adminRoles.map((r) => r.userId)));
    if (adminIds.length > 0) {
      await db.notification.createMany({
        data: adminIds.map((adminId) => ({
          userId: adminId,
          type: "SYSTEM_EVENT",
          title: `Broker Withdrawal Request: ₹${parsed.amount.toLocaleString("en-IN")}`,
          message: `Ref ${referenceCode} via ${parsed.payoutMethodType} (48h SLA due ${slaDueAt.toISOString().split("T")[0]}).`,
          link: "/admin/crm/commissions",
          priority: "HIGH",
        })),
      }).catch(() => {});
    }

    res.status(201).json({
      success: true,
      message: `Withdrawal request ${referenceCode} submitted. Payout will be processed within 48 hours.`,
      data: withdrawal,
    });
  })
);

// ─── 12. MANDATORY FIRST-TIME ACCOUNT & KYC SETUP ────────────────────────────
const kycSetupSchema = z.object({
  phone: z.string().min(7, "Valid phone number is required").max(20),
  aadhaarNumber: z
    .string()
    .transform((v) => v.replace(/[\s-]+/g, ""))
    .refine((v) => /^\d{12}$/.test(v), "Aadhaar number must be exactly 12 digits."),
  aadhaarImageUrl: z
    .string()
    .min(10, "Aadhaar card image is required")
    .max(2_800_000, "Aadhaar image exceeds size limit")
    .refine(
      (v) =>
        /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(v) ||
        /^\/api\/v1\/vault\//i.test(v) ||
        /^https?:\/\//i.test(v),
      "Aadhaar image must be a valid PNG, JPG, or WEBP image."
    ),
  bank: z
    .object({
      accountHolderName: z.string().min(2).max(120),
      bankName: z.string().min(2).max(120),
      accountNumber: z.string().min(6).max(32),
      ifscCode: z
        .string()
        .trim()
        .toUpperCase()
        .refine((v) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v), "Invalid IFSC code (e.g. HDFC0001234)."),
      accountType: z.enum(["SAVINGS", "CURRENT"]).default("SAVINGS"),
    })
    .optional()
    .nullable(),
  upi: z
    .object({
      upiId: z.string().max(120).optional().nullable(),
      upiName: z.string().max(120).optional().nullable(),
      qrCodeUrl: z.string().max(2_000_000).optional().nullable(),
    })
    .optional()
    .nullable(),
});

brokerRouter.post(
  "/kyc-setup",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);
    const parsed = kycSetupSchema.parse(req.body);

    const hasBankInput = Boolean(parsed.bank && parsed.bank.accountNumber);
    const hasUpiInput = Boolean(
      parsed.upi && (parsed.upi.upiId?.trim() || parsed.upi.qrCodeUrl?.trim())
    );

    if (!hasBankInput && !hasUpiInput) {
      const existingMethods = await db.brokerPayoutMethod.count({
        where: { brokerProfileId: profile.id, isActive: true },
      });
      if (existingMethods === 0) {
        throw new ApiError(400, "Please configure at least one payout method (Bank Account or UPI/QR).");
      }
    }

    let finalAadhaarUrl = parsed.aadhaarImageUrl.trim();
    let aadhaarVaultKey = extractVaultKeyFromUrl(finalAadhaarUrl);
    let aadhaarMimeType: string | null = null;
    let aadhaarFileSize: number | null = null;

    if (/^data:image\//i.test(finalAadhaarUrl)) {
      const { buffer, mimeType } = decodeBase64DataUrl(finalAadhaarUrl);
      const key = buildVaultKey("kyc/aadhaar", profile.id, mimeType);
      const stored = await putVaultObject({
        key,
        body: buffer,
        contentType: mimeType,
        originalName: "aadhaar-kyc",
        uploadedBy: user.id,
      });
      aadhaarVaultKey = stored.key;
      aadhaarMimeType = stored.contentType;
      aadhaarFileSize = stored.size;
      finalAadhaarUrl = getVaultAccessUrl(stored.key);
    }

    let finalQrUrl: string | null = parsed.upi?.qrCodeUrl ? parsed.upi.qrCodeUrl.trim() : null;
    let qrVaultKey: string | null = extractVaultKeyFromUrl(finalQrUrl);
    let qrMimeType: string | null = null;
    let qrFileSize: number | null = null;

    if (finalQrUrl && /^data:image\//i.test(finalQrUrl)) {
      const { buffer, mimeType } = decodeBase64DataUrl(finalQrUrl);
      const key = buildVaultKey("kyc/upi-qr", profile.id, mimeType);
      const stored = await putVaultObject({
        key,
        body: buffer,
        contentType: mimeType,
        originalName: "upi-qr",
        uploadedBy: user.id,
      });
      qrVaultKey = stored.key;
      qrMimeType = stored.contentType;
      qrFileSize = stored.size;
      finalQrUrl = getVaultAccessUrl(stored.key);
    }

    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { phone: parsed.phone.trim() },
      });

      await tx.brokerProfile.update({
        where: { id: profile.id },
        data: {
          aadhaarNumber: encryptSensitiveField(parsed.aadhaarNumber),
          aadhaarImageUrl: finalAadhaarUrl,
          ...(aadhaarVaultKey ? { aadhaarVaultKey } : {}),
          ...(aadhaarMimeType ? { aadhaarMimeType } : {}),
          ...(aadhaarFileSize ? { aadhaarFileSize } : {}),
          kycStatus: "SUBMITTED",
          onboardingCompleted: true,
        },
      });

      if (hasBankInput && parsed.bank) {
        await tx.brokerPayoutMethod.deleteMany({
          where: { brokerProfileId: profile.id, type: "BANK" },
        });
        await tx.brokerPayoutMethod.create({
          data: {
            brokerProfileId: profile.id,
            type: "BANK",
            isActive: true,
            accountHolderName: parsed.bank.accountHolderName.trim(),
            bankName: parsed.bank.bankName.trim(),
            accountNumber: encryptSensitiveField(parsed.bank.accountNumber.trim()),
            ifscCode: parsed.bank.ifscCode,
            accountType: parsed.bank.accountType,
          },
        });
      }

      if (hasUpiInput && parsed.upi) {
        await tx.brokerPayoutMethod.deleteMany({
          where: { brokerProfileId: profile.id, type: "UPI" },
        });
        await tx.brokerPayoutMethod.create({
          data: {
            brokerProfileId: profile.id,
            type: "UPI",
            isActive: true,
            upiId: parsed.upi.upiId ? parsed.upi.upiId.trim() : null,
            upiName: parsed.upi.upiName ? parsed.upi.upiName.trim() : null,
            qrCodeUrl: finalQrUrl,
            ...(qrVaultKey ? { qrVaultKey } : {}),
            ...(qrMimeType ? { qrMimeType } : {}),
            ...(qrFileSize ? { qrFileSize } : {}),
          },
        });
      }
    });

    res.status(200).json({
      success: true,
      message: "Account & KYC setup saved. You can now submit client leads.",
      data: {
        aadhaarMasked: `XXXX-XXXX-${parsed.aadhaarNumber.slice(-4)}`,
        kycStatus: "SUBMITTED",
        onboardingCompleted: true,
      },
    });
  })
);

// ─── 13. SIMPLE CLIENT LEAD SUBMISSION (POST-KYC GATE) ───────────────────────
const simpleBrokerLeadSchema = z.object({
  clientName: z.string().min(2, "Client name is required").max(120),
  clientPhone: z.string().min(7, "Client phone is required").max(25),
  clientEmail: z.string().email("Invalid email").max(150).optional().or(z.literal("")),
  businessName: z.string().max(150).optional().nullable(),
  serviceType: z.string().min(2, "Project/service type is required").max(150),
  requirementNote: z.string().max(2000).optional().nullable(),
});

brokerRouter.get(
  "/leads/simple",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    const leads = await db.lead.findMany({
      where: { brokerProfileId: profile.id },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        leadCode: true,
        name: true,
        phone: true,
        email: true,
        companyName: true,
        serviceInterest: true,
        message: true,
        status: true,
        convertedDirectProjectId: true,
        createdAt: true,
      },
    });

    const projectIds = leads
      .map((l) => l.convertedDirectProjectId)
      .filter((id): id is string => Boolean(id));

    const commissions = projectIds.length
      ? await db.commission.findMany({
          where: { brokerProfileId: profile.id, projectId: { in: projectIds } },
          select: { projectId: true, commissionRate: true, commissionAmount: true, status: true },
        })
      : [];

    const commByProject = new Map(commissions.map((c) => [c.projectId, c]));

    res.status(200).json({
      success: true,
      data: leads.map((l) => ({
        ...l,
        commission: l.convertedDirectProjectId
          ? commByProject.get(l.convertedDirectProjectId) || null
          : null,
      })),
    });
  })
);

brokerRouter.post(
  "/leads/simple",
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user!;
    const profile = await getOrCreateBrokerProfile(user.id);

    if (!profile.onboardingCompleted) {
      throw new ApiError(
        403,
        "Please complete your Account & KYC Setup before submitting client leads."
      );
    }

    const parsed = simpleBrokerLeadSchema.parse(req.body);
    const leadCount = await db.lead.count();
    const leadCode = `LD-${String(leadCount + 1).padStart(4, "0")}`;

    const lead = await db.lead.create({
      data: {
        leadCode,
        name: parsed.clientName.trim(),
        phone: parsed.clientPhone.trim(),
        email: parsed.clientEmail ? parsed.clientEmail.trim().toLowerCase() : "",
        companyName: parsed.businessName ? parsed.businessName.trim() : null,
        serviceInterest: parsed.serviceType.trim(),
        message: parsed.requirementNote ? parsed.requirementNote.trim() : null,
        source: "BROKER",
        brokerProfileId: profile.id,
        status: "NEW",
      },
    });

    void recordEntityActivity({
      actorId: user.id,
      action: "LEAD_CREATED",
      entityType: "LEAD",
      entityId: lead.id,
      summary: `Broker ${user.name || "Partner"} submitted client lead ${leadCode} (${lead.name})`,
      metadata: { source: "BROKER", brokerProfileId: profile.id, serviceInterest: lead.serviceInterest },
    });
    void notifyAdminsInApp({
      type: "NEW_LEAD",
      title: `New Broker Lead: ${lead.name}`,
      message: `${leadCode} referred by ${user.name || "Partner"} (${parsed.serviceType.trim()}).`,
      link: `/admin/crm/leads/${lead.id}`,
      entityType: "LEAD",
      entityId: lead.id,
      priority: "HIGH",
      dedupKey: `new_lead_${lead.id}`,
    });

    res.status(201).json({
      success: true,
      message: `Client lead ${leadCode} submitted to Axivon team.`,
      data: lead,
    });
  })
);
