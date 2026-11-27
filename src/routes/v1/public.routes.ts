import { Router, Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { createClientFromPublicInquiry, mapToServiceType } from "../../lib/clients/client-service";
import { getPublishedPolicyBySlug, getAllPublishedPolicies } from "../../lib/legal/legal-db";

export const publicRouter = Router();

// ─── 1. REVIEWS (GET & POST /api/v1/public/reviews) ─────────────────────────
publicRouter.get(
  "/reviews",
  asyncHandler(async (req: Request, res: Response) => {
    const featured = req.query.featured === "true";
    const service = req.query.service as string | undefined;
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "12"), 10)));
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {
      status: "APPROVED",
    };

    if (featured) {
      where.isFeatured = true;
    }
    if (service) {
      where.service = service;
    }

    const [reviews, total] = await Promise.all([
      db.clientReview.findMany({
        where,
        orderBy: [{ isFeatured: "desc" }, { createdAt: "desc" }],
        skip,
        take: limit,
        select: {
          id: true,
          rating: true,
          reviewText: true,
          reviewerName: true,
          companyName: true,
          designation: true,
          service: true,
          photoUrl: true,
          isFeatured: true,
          createdAt: true,
        },
      }),
      db.clientReview.count({ where }),
    ]);

    const approvedWhere = { status: "APPROVED" as const };
    const agg = await db.clientReview.aggregate({
      where: approvedWhere,
      _avg: { rating: true },
      _count: { id: true },
    });

    const averageRating = agg._avg.rating ? Math.round(agg._avg.rating * 10) / 10 : 5.0;
    const totalReviews = agg._count.id;

    res.status(200).json({
      success: true,
      reviews,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      stats: {
        averageRating,
        totalReviews,
      },
    });
  })
);

const reviewSchema = z.object({
  reviewerName: z.string().min(2, "Name must be at least 2 characters").max(100),
  reviewerEmail: z.string().email("Invalid email address").optional().nullable(),
  email: z.string().email("Invalid email address").optional().nullable(),
  companyName: z.string().max(100).optional().nullable(),
  designation: z.string().max(100).optional().nullable(),
  rating: z.number().int().min(1, "Rating must be between 1 and 5").max(5),
  reviewText: z.string().min(10, "Review must be at least 10 characters").max(2000),
  service: z.string().max(100).optional().nullable(),
});

publicRouter.post(
  "/reviews",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = reviewSchema.parse(req.body);
    const resolvedEmail = (parsed.reviewerEmail || parsed.email || `guest-${Date.now()}@inquiry.axivontech.in`).trim().toLowerCase();

    const review = await db.clientReview.create({
      data: {
        reviewerName: parsed.reviewerName.trim(),
        email: resolvedEmail,
        companyName: parsed.companyName ? parsed.companyName.trim() : null,
        designation: parsed.designation ? parsed.designation.trim() : null,
        rating: parsed.rating,
        reviewText: parsed.reviewText.trim(),
        service: parsed.service ? parsed.service.trim() : null,
        status: "PENDING",
      },
    });

    res.status(201).json({
      success: true,
      review: {
        id: review.id,
        reviewerName: review.reviewerName,
        rating: review.rating,
        status: review.status,
      },
      message: "Thank you for your feedback! Your review will be published after moderation.",
    });
  })
);

// ─── 2. LEADS (POST /api/v1/public/leads) ───────────────────────────────────
publicRouter.post(
  "/leads",
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body || {};

    const rawName = body.name || body.fullName || body.contactName;
    const rawEmail = body.email;
    const rawPhone = body.phone || body.mobile;
    const rawCompany = body.companyName || body.company;
    const rawService = body.serviceInterest || body.service || body.subject;
    const demoProject = body.demoProject || body.demo || body.project || null;
    const landingPage = body.landingPage || body.sourcePage || null;
    const rawWebsite = body.website || body.websiteUrl || null;

    const {
      whatsapp,
      designation,
      industry,
      city,
      state,
      country,
      companySize,
      message,
      budget,
      timeline,
      notes,
      source,
      campaign,
    } = body;

    if (body.honeypot || body._gotcha || body.website_trap) {
      res.status(200).json({ success: true, leadCode: "LD-SPAM-PREVENTED" });
      return;
    }

    if (!rawName || typeof rawName !== "string" || rawName.trim().length === 0) {
      throw new ApiError(400, "Name is required.");
    }
    if (!rawEmail || typeof rawEmail !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail.trim())) {
      throw new ApiError(400, "A valid email address is required.");
    }
    if (rawName.length > 150) throw new ApiError(400, "Name exceeds maximum length of 150 characters.");
    if (rawEmail.length > 150) throw new ApiError(400, "Email exceeds maximum length of 150 characters.");
    if (message && message.length > 3000) throw new ApiError(400, "Message exceeds maximum length of 3000 characters.");

    const normalizedName = rawName.trim();
    const normalizedEmail = rawEmail.trim().toLowerCase();
    const mappedService = mapToServiceType(rawService);

    const inquiryResult = await db.$transaction(async (tx) => {
      const clientResult = await createClientFromPublicInquiry(tx, {
        name: normalizedName,
        email: normalizedEmail,
        phone: rawPhone ? String(rawPhone).trim() : null,
        companyName: rawCompany ? String(rawCompany).trim() : null,
        service: mappedService,
        budget: budget ? String(budget).trim() : null,
        message: message ? String(message).trim() : null,
        sourcePage: landingPage ? String(landingPage).trim() : null,
      });

      const leadCount = await tx.lead.count();
      const leadCode = `LD-${String(leadCount + 1).padStart(4, "0")}`;

      let parsedBudget: number | null = null;
      if (budget && typeof budget === "string") {
        const bStr = budget.replace(/[^0-9]/g, "");
        if (bStr) parsedBudget = parseInt(bStr, 10);
      } else if (typeof budget === "number") {
        parsedBudget = budget;
      }

      const createdLead = await tx.lead.create({
        data: {
          leadCode,
          name: normalizedName,
          email: normalizedEmail,
          phone: rawPhone ? String(rawPhone).trim() : null,
          whatsapp: whatsapp ? String(whatsapp).trim() : null,
          companyName: rawCompany ? String(rawCompany).trim() : null,
          designation: designation ? String(designation).trim() : null,
          serviceInterest: rawService ? String(rawService).trim() : "Custom Software Development",
          industry: industry ? String(industry).trim() : null,
          city: city ? String(city).trim() : null,
          state: state ? String(state).trim() : null,
          country: country ? String(country).trim() : "India",
          companySize: companySize ? String(companySize).trim() : null,
          website: rawWebsite ? String(rawWebsite).trim() : null,
          budget: parsedBudget,
          timeline: timeline ? String(timeline).trim() : null,
          message: message ? String(message).trim() : null,
          businessNeed: notes ? String(notes).trim() : null,
          source: source ? String(source).trim() : "WEBSITE_CONTACT",
          campaign: campaign ? String(campaign).trim() : null,
        },
      });

      return { client: clientResult.client, lead: createdLead };
    });

    const { lead } = inquiryResult;

    res.status(201).json({
      success: true,
      leadCode: lead.leadCode,
      message: "Lead inquiry received successfully. Our team will contact you shortly.",
    });
  })
);

// ─── 3. PROJECT REQUESTS (POST /api/v1/public/project-requests) ──────────────
publicRouter.post(
  "/project-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body || {};
    const {
      clientName,
      clientEmail,
      clientPhone,
      companyName,
      projectName,
      requiredService,
      detailedRequirement,
      expectedTimeline,
      projectBudget,
      referralCode,
    } = body;

    if (!clientName?.trim()) throw new ApiError(400, "Full Name is required.");
    if (!clientEmail?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail.trim())) {
      throw new ApiError(400, "A valid email address is required.");
    }
    if (!companyName?.trim()) throw new ApiError(400, "Company Name is required.");

    const leadCount = await db.lead.count();
    const leadCode = `PR-${String(leadCount + 1).padStart(4, "0")}`;

    let parsedBudget: number | null = null;
    if (projectBudget && typeof projectBudget === "string") {
      const bStr = projectBudget.replace(/[^0-9]/g, "");
      if (bStr) parsedBudget = parseInt(bStr, 10);
    } else if (typeof projectBudget === "number") {
      parsedBudget = projectBudget;
    }

    const lead = await db.lead.create({
      data: {
        leadCode,
        name: clientName.trim(),
        email: clientEmail.trim().toLowerCase(),
        phone: clientPhone ? String(clientPhone).trim() : null,
        companyName: companyName.trim(),
        serviceInterest: requiredService || "Custom Software Development",
        budget: parsedBudget,
        timeline: expectedTimeline ? String(expectedTimeline).trim() : null,
        message: detailedRequirement ? String(detailedRequirement).trim() : null,
        businessNeed: projectName ? `Project Title: ${projectName}` : null,
        source: referralCode ? "REFERRAL" : "PROJECT_REQUEST",
        status: "NEW",
      },
    });

    res.status(201).json({
      success: true,
      leadCode: lead.leadCode,
      message: "Project request submitted successfully. Our engineering team will review and respond promptly.",
    });
  })
);

// ─── 4. REFERRAL VALIDATION (GET /api/v1/public/referral/validate) ──────────
publicRouter.get(
  "/referral/validate",
  asyncHandler(async (req: Request, res: Response) => {
    const code = String(req.query.code || "").trim();
    if (!code) {
      res.status(400).json({ valid: false, message: "Referral code parameter is required." });
      return;
    }

    const brokerProfile = await db.brokerProfile.findUnique({
      where: { referralCode: code },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            status: true,
          },
        },
      },
    });

    if (!brokerProfile || !brokerProfile.user) {
      res.status(404).json({ valid: false, message: "Invalid or inactive referral code." });
      return;
    }

    if (brokerProfile.user.status !== "ACTIVE") {
      res.status(400).json({ valid: false, message: "This referral code is inactive or no longer valid." });
      return;
    }

    res.status(200).json({
      valid: true,
      partner: {
        code: brokerProfile.referralCode,
        name: brokerProfile.user.name,
      },
    });
  })
);

// ─── 5. LOGIN POSTERS (GET /api/v1/public/login-posters) ─────────────────────
publicRouter.get(
  "/login-posters",
  asyncHandler(async (_req: Request, res: Response) => {
    const now = new Date();
    const posters = await db.loginPagePoster.findMany({
      where: {
        status: "ACTIVE",
        OR: [{ startsAt: null }, { startsAt: { lte: now } }],
        AND: [{ OR: [{ endsAt: null }, { endsAt: { gte: now } }] }],
      },
      select: {
        id: true,
        title: true,
        subtitle: true,
        imageUrl: true,
        altText: true,
        ctaLabel: true,
        ctaUrl: true,
        displayOrder: true,
      },
      orderBy: { displayOrder: "asc" },
      take: 10,
    });

    res.status(200).json({ success: true, posters });
  })
);

// ─── 6. PRIVACY REQUESTS (POST /api/v1/public/privacy-requests) ─────────────
const privacyRequestSchema = z.object({
  fullName: z.string().min(2, "Full Name is required").max(100),
  email: z.string().email("Invalid email address"),
  phone: z.string().optional().nullable(),
  category: z.enum(["ACCESS", "CORRECTION", "ERASURE", "WITHDRAW_CONSENT", "GRIEVANCE"]).default("ACCESS"),
  details: z.string().min(10, "Please provide sufficient details").max(2000),
});

publicRouter.post(
  "/privacy-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const body = privacyRequestSchema.parse(req.body);
    const referenceId = `PR-${Date.now().toString(36).toUpperCase()}`;

    const request = await db.privacyRequest.create({
      data: {
        referenceId,
        category: body.category,
        requesterName: body.fullName.trim(),
        requesterEmail: body.email.trim().toLowerCase(),
        requesterPhone: body.phone ? body.phone.trim() : null,
        requestDetails: body.details.trim(),
        status: "PENDING",
      },
    });

    res.status(201).json({
      success: true,
      referenceId: request.referenceId,
      message: "Your privacy request has been logged. Our Data Protection Officer will review and respond within 30 days.",
    });
  })
);

// ─── 7. LEGAL POLICIES (GET /api/v1/public/legal/policies) ──────────────────
publicRouter.get(
  "/legal/policies",
  asyncHandler(async (_req: Request, res: Response) => {
    const policies = await getAllPublishedPolicies();
    res.status(200).json({ success: true, policies });
  })
);

publicRouter.get(
  "/legal/policies/:slug",
  asyncHandler(async (req: Request, res: Response) => {
    const slug = req.params.slug;
    const policy = await getPublishedPolicyBySlug(slug);
    if (!policy) {
      throw new ApiError(404, `Policy with slug '${slug}' not found.`);
    }
    res.status(200).json({ success: true, policy });
  })
);

// ─── 8. CONSENT (POST /api/v1/public/consent) ───────────────────────────────
publicRouter.post(
  "/consent",
  asyncHandler(async (req: Request, res: Response) => {
    const { consentType, accepted } = req.body || {};
    if (!consentType) {
      throw new ApiError(400, "consentType is required.");
    }
    const ip = req.ip || req.headers["x-forwarded-for"] || "127.0.0.1";

    res.status(200).json({
      success: true,
      recordedAt: new Date().toISOString(),
      consentType,
      accepted,
      ip,
    });
  })
);

// ─── 9. CONTENT FAQS (GET /api/v1/public/content/faqs) ──────────────────────
publicRouter.get(
  "/content/faqs",
  asyncHandler(async (req: Request, res: Response) => {
    const category = req.query.category as string | undefined;
    const where: Record<string, any> = { status: "PUBLISHED" };
    if (category) where.category = category;

    const faqs = await db.websiteFaq.findMany({
      where,
      orderBy: { displayOrder: "asc" },
    });

    res.status(200).json({ success: true, faqs });
  })
);

// ─── 10. CAREERS (GET /api/v1/public/careers/*) ─────────────────────────────
publicRouter.get(
  "/careers/jobs",
  asyncHandler(async (_req: Request, res: Response) => {
    const jobs = await db.jobPosting.findMany({
      where: { status: "PUBLISHED" },
      orderBy: { publishedAt: "desc" },
    });
    res.status(200).json({ success: true, jobs });
  })
);

publicRouter.get(
  "/careers/jobs/:slug",
  asyncHandler(async (req: Request, res: Response) => {
    const job = await db.jobPosting.findFirst({
      where: { slug: req.params.slug, status: "PUBLISHED" },
    });
    if (!job) {
      throw new ApiError(404, "Job posting not found.");
    }
    res.status(200).json({ success: true, job });
  })
);

publicRouter.get(
  "/careers/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    const setting = await db.careersPageSetting.findUnique({
      where: { id: "default" },
    });
    res.status(200).json({ success: true, setting });
  })
);

// ─── 11. BUSINESS PARTNER APPLICATIONS ──────────────────────────────────────
const applicationSchema = z.object({
  fullName: z.string().min(2, "Full name must be at least 2 characters").max(100).trim(),
  email: z.string().email("Invalid email address").toLowerCase().trim(),
  phone: z.string().min(7, "Phone number is too short").max(20).trim(),
  country: z.string().min(2, "Country is required").max(100),
  state: z.string().max(100).optional(),
  city: z.string().min(2, "City is required").max(100),
  occupation: z.string().min(2, "Occupation is required").max(100),
  currentWork: z.string().max(200).optional(),
  yearsOfExperience: z.number().int().nonnegative().max(60).optional().nullable(),
  relevantExperience: z.string().max(3000).optional(),
  clientNetwork: z.string().max(3000).optional(),
  education10th: z.any().optional(),
  education12th: z.any().optional(),
  educationUndergrad: z.any().optional(),
  motivation: z.string().max(2000).optional(),
  contribution: z.string().max(2000).optional(),
  additionalInfo: z.string().max(2000).optional(),
});

publicRouter.post(
  "/business-partner/applications",
  asyncHandler(async (req: Request, res: Response) => {
    const body = applicationSchema.parse(req.body);

    const existingApp = await db.businessPartnerApplication.findFirst({
      where: { email: body.email, status: { in: ["SUBMITTED", "UNDER_REVIEW"] } },
    });

    if (existingApp) {
      throw new ApiError(409, "An active business partner application with this email already exists.");
    }

    const count = await db.businessPartnerApplication.count();
    const applicationId = `BPA-${String(count + 1).padStart(4, "0")}`;
    const verificationToken = crypto.randomBytes(32).toString("hex");

    const application = await db.businessPartnerApplication.create({
      data: {
        applicationId,
        fullName: body.fullName,
        email: body.email,
        phone: body.phone,
        country: body.country,
        state: body.state || null,
        city: body.city,
        occupation: body.occupation,
        currentWork: body.currentWork || null,
        yearsOfExperience: body.yearsOfExperience || null,
        relevantExperience: body.relevantExperience || null,
        clientNetwork: body.clientNetwork || null,
        education10th: body.education10th || null,
        education12th: body.education12th || null,
        educationUndergrad: body.educationUndergrad || null,
        motivation: body.motivation || null,
        contribution: body.contribution || null,
        additionalInfo: body.additionalInfo || null,
        verificationToken,
        status: "SUBMITTED",
      },
    });

    res.status(201).json({
      success: true,
      applicationId: application.applicationId,
      message: "Partner application submitted successfully. Check your email for verification.",
    });
  })
);

publicRouter.get(
  "/business-partner/applications/status",
  asyncHandler(async (req: Request, res: Response) => {
    const email = String(req.query.email || "").trim().toLowerCase();
    const appId = String(req.query.applicationId || "").trim();

    if (!email && !appId) {
      throw new ApiError(400, "Please provide an email or application ID.");
    }

    const application = await db.businessPartnerApplication.findFirst({
      where: appId ? { applicationId: appId } : { email },
      select: {
        applicationId: true,
        fullName: true,
        email: true,
        status: true,
        createdAt: true,
      },
    });

    if (!application) {
      throw new ApiError(404, "No application found matching your criteria.");
    }

    res.status(200).json({ success: true, application });
  })
);

publicRouter.get(
  "/business-partner/applications/verify",
  asyncHandler(async (req: Request, res: Response) => {
    const token = String(req.query.token || "").trim();
    if (!token) throw new ApiError(400, "Verification token is required.");

    const appRecord = await db.businessPartnerApplication.findFirst({
      where: { verificationToken: token },
    });

    if (!appRecord) {
      throw new ApiError(400, "Invalid or expired verification link.");
    }

    await db.businessPartnerApplication.update({
      where: { id: appRecord.id },
      data: { emailVerifiedAt: new Date(), verificationToken: null },
    });

    res.status(200).json({
      success: true,
      message: "Email verified successfully! Our leadership team will review your application.",
    });
  })
);
