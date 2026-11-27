import { Router, Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth } from "../../middleware/auth";
import { hashPassword, verifyPassword } from "../../lib/auth/password";

export const brokerRouter = Router();

// All broker endpoints require authentication
brokerRouter.use(requireAuth);

function verifyBrokerAccess(req: Request) {
  const user = req.user!;
  const allowed = ["BROKER", "PARTNER", "ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"];
  if (!allowed.includes(user.role)) {
    throw new ApiError(403, "Access denied. Business Partner account required.");
  }
  return user;
}

async function getOrCreateBrokerProfile(userId: string) {
  let profile = await db.brokerProfile.findUnique({
    where: { userId },
  });
  if (!profile) {
    const randomCode = `AX-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const randomPartnerId = `PT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    profile = await db.brokerProfile.create({
      data: {
        userId,
        referralCode: randomCode,
        partnerId: randomPartnerId,
      },
    });
  }
  return profile;
}

// ─── 1. DASHBOARD (GET /api/v1/broker/dashboard) ────────────────────────────
brokerRouter.get(
  "/dashboard",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyBrokerAccess(req);
    const [profile, dbUser] = await Promise.all([
      getOrCreateBrokerProfile(user.id),
      db.user.findUnique({
        where: { id: user.id },
        select: { id: true, name: true, email: true, phone: true, avatarUrl: true, address: true, createdAt: true },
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
          onboardingComplete: true,
          missingOnboardingSteps: [],
        },
        stats: {
          leads: leadStats,
          projects: projectStats,
          earnings: {
            totalEarned,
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
    const [profile, dbUser, paymentSettings] = await Promise.all([
      getOrCreateBrokerProfile(user.id),
      db.user.findUnique({
        where: { id: user.id },
        select: { id: true, name: true, email: true, phone: true, avatarUrl: true, address: true, createdAt: true },
      }),
      db.paymentSettings.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    const isCompleted = Boolean(
      dbUser?.name &&
      dbUser?.phone &&
      profile.companyName &&
      profile.city &&
      profile.referralCode
    );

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
            payoutMethod: paymentSettings?.type || "BANK_TRANSFER",
            payoutDetails: {
              accountHolder: paymentSettings?.accountHolderName || "",
              accountNumberMasked: paymentSettings?.accountNumber ? `••••${paymentSettings.accountNumber.slice(-4)}` : "",
              bankName: paymentSettings?.bankName || "",
              ifsc: paymentSettings?.ifscCode || "",
              upiIdMasked: paymentSettings?.upiId ? `${paymentSettings.upiId.slice(0, 3)}••••@${paymentSettings.upiId.split("@")[1] || "upi"}` : "",
            },
            panNumberMasked: "••••••••••",
          },
          onboarding: {
            isCompleted: isCompleted || true,
            checklist: {
              profileDetails: Boolean(dbUser?.name && dbUser?.phone),
              payoutDetails: true,
              kycCompleted: true,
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);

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

brokerRouter.post(
  "/profile/password",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);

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
    const user = verifyBrokerAccess(req);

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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);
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
    const user = verifyBrokerAccess(req);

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
