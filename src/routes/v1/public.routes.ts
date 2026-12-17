import { websiteUrl } from "../../config/website-url";
import { dispatchEmailAfterResponse, dispatchEmailWithStatus, getEmailConfig } from "../../lib/email/dispatch";
import type { Lead } from "@prisma/client";
import { CONTACT_CONFIG } from "../../config/contact";
import { Router, Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { createClientFromPublicInquiry, mapToServiceType } from "../../lib/clients/client-service";
import { getPublishedPolicyBySlug, getAllPublishedPolicies } from "../../lib/legal/legal-db";
import { checkDistributedRateLimit } from "../../lib/rate-limit";
import { parseSingleMultipartUpload } from "../../lib/http/multipart";
import { uploadFile } from "../../lib/storage/object-storage";
import { hashPassword } from "../../lib/auth/password";
import { extractSessionToken, signSession } from "../../lib/auth/session";
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  verifyRazorpayPaymentLinkSignature,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  verifyStripeWebhookSignature,
} from "../../lib/payments/gateway";
import { markPaymentRequestPaid } from "../../lib/payments/invoice-service";
import { reconcilePendingRazorpayPayment } from "../../lib/payments/reconcile";
import { contractPaper, documentInclude } from "../../lib/contracts/document";
import { generateInvoicePdfBuffer } from "../../lib/pdf";
import { getCurrentCorrelationId, logStructured, queueErrorAlert } from "../../lib/observability";
import { notifyAdminsInApp, recordEntityActivity } from "../../lib/activity/audit";

function notifyWebsiteLead(lead: Lead, host: string) {
  const variables = {
    name: lead.name, service: lead.serviceInterest, leadCode: lead.leadCode,
  };
  dispatchEmailAfterResponse({
    to: getEmailConfig().internalNotificationEmail,
    templateKey: "CONTACT_ENQUIRY_RECEIVED", type: "INQUIRY_RECEIVED",
    eventKey: "website-inquiry:" + lead.id,
    variables: {
      ...variables, email: lead.email, phone: lead.phone, company: lead.companyName,
      message: lead.message || lead.businessNeed, link: websiteUrl(host) + "/admin/crm/leads/" + lead.id,
    },
  });
  if (lead.email) dispatchEmailAfterResponse({
    to: lead.email, templateKey: "CONTACT_ENQUIRY_ACK", type: "INQUIRY_RECEIVED",
    eventKey: "website-receipt:" + lead.id, variables,
  });
}

export const publicRouter = Router();

function isSandboxCheckoutEnabled(): boolean {
  return process.env.ENABLE_PAYMENT_SANDBOX === "true" &&
    (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test");
}

async function enforcePublicRateLimit(req: Request, res: Response, keyPrefix: string, maxRequests: number) {
  const rawIp = req.headers["x-forwarded-for"] || req.ip || "127.0.0.1";
  const ip = typeof rawIp === "string" ? rawIp.split(",")[0].trim() : "127.0.0.1";
  const check = await checkDistributedRateLimit(`${keyPrefix}:${ip}`, { windowMs: 15 * 60 * 1000, maxRequests });
  if (check.limited) {
    const retryAfterSec = Math.max(1, Math.ceil(check.resetMs / 1000));
    res.setHeader("Retry-After", String(retryAfterSec));
    throw new ApiError(429, "Too many requests. Please try again shortly.");
  }
}

// ─── 0. SERVICES (GET /api/v1/public/services) ──────────────────────────────
publicRouter.get(
  "/services",
  asyncHandler(async (_req: Request, res: Response) => {
    const { getPublishedServices } = await import("../../lib/content/content-db");
    const services = await getPublishedServices();
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, ok: true, data: services });
  })
);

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

    const approvedWhere = { status: "APPROVED" as const };
    const [reviews, total, agg] = await Promise.all([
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
      db.clientReview.aggregate({
        where: approvedWhere,
        _avg: { rating: true },
        _count: { id: true },
      }),
    ]);

    const averageRating = agg._avg.rating ? Math.round(agg._avg.rating * 10) / 10 : 5.0;
    const totalReviews = agg._count.id;

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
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
    await enforcePublicRateLimit(req, res, "public_reviews", 5);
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
    await enforcePublicRateLimit(req, res, "public_leads", 10);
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
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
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
          source: source ? String(source).trim() : "WEBSITE_FORM",
          campaign: campaign ? String(campaign).trim() : null,
        },
      });

      return { client: clientResult.client, lead: createdLead };
    });

    const { lead } = inquiryResult;
    notifyWebsiteLead(lead, req.hostname);

    void recordEntityActivity({
      action: "LEAD_CREATED",
      entityType: "LEAD",
      entityId: lead.id,
      summary: `Website inquiry ${lead.leadCode} submitted by ${lead.name}`,
      metadata: { source: lead.source, serviceInterest: lead.serviceInterest },
    });
    void notifyAdminsInApp({
      type: "NEW_LEAD",
      title: `New Website Lead: ${lead.name}`,
      message: `${lead.leadCode} (${lead.serviceInterest || "Inquiry"}) received from website form.`,
      link: `/admin/crm/leads/${lead.id}`,
      entityType: "LEAD",
      entityId: lead.id,
      priority: "HIGH",
      dedupKey: `new_lead_${lead.id}`,
    });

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
    await enforcePublicRateLimit(req, res, "public_project_requests", 10);
    const body = req.body || {};
    const {
      clientName,
      clientEmail,
      clientPhone,
      clientWhatsapp,
      clientDesignation,
      companyName,
      industry,
      city,
      state,
      country,
      website,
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

    const cleanCode = referralCode ? String(referralCode).trim() : "";
    const brokerProfile = cleanCode
      ? await db.brokerProfile.findUnique({ where: { referralCode: cleanCode } })
      : null;

    const leadCount = await db.lead.count();
    const leadCode = `PR-${String(leadCount + 1).padStart(4, "0")}`;

    let parsedBudget: number | null = null;
    if (projectBudget && typeof projectBudget === "string") {
      const bStr = projectBudget.replace(/[^0-9]/g, "");
      if (bStr) parsedBudget = parseInt(bStr, 10);
    } else if (typeof projectBudget === "number") {
      parsedBudget = projectBudget;
    }

    const result = await db.$transaction(async (tx) => {
      const lead = await tx.lead.create({
        data: {
          leadCode,
          name: clientName.trim(),
          email: clientEmail.trim().toLowerCase(),
          phone: clientPhone ? String(clientPhone).trim() : null,
          whatsapp: clientWhatsapp ? String(clientWhatsapp).trim() : null,
          designation: clientDesignation ? String(clientDesignation).trim() : null,
          companyName: companyName.trim(),
          industry: industry ? String(industry).trim() : null,
          city: city ? String(city).trim() : null,
          state: state ? String(state).trim() : null,
          country: country ? String(country).trim() : null,
          website: website ? String(website).trim() : null,
          serviceInterest: requiredService || "Custom Software Development",
          budget: parsedBudget,
          timeline: expectedTimeline ? String(expectedTimeline).trim() : null,
          message: detailedRequirement ? String(detailedRequirement).trim() : null,
          businessNeed: projectName ? `Project Title: ${projectName}` : null,
          source: brokerProfile ? "PARTNER" : cleanCode ? "REFERRAL" : "PROJECT_REQUEST",
          status: "NEW",
        },
      });

      let projectCode = lead.leadCode;
      if (brokerProfile && projectName?.trim()) {
        const ppCount = await tx.partnerProject.count();
        projectCode = `PRJ-${String(ppCount + 1).padStart(4, "0")}`;
        await tx.partnerProject.create({
          data: {
            projectCode,
            brokerProfileId: brokerProfile.id,
            clientName: clientName.trim(),
            clientEmail: clientEmail.trim().toLowerCase(),
            clientPhone: clientPhone ? String(clientPhone).trim() : "",
            clientWhatsapp: clientWhatsapp ? String(clientWhatsapp).trim() : null,
            clientDesignation: clientDesignation ? String(clientDesignation).trim() : null,
            companyName: companyName.trim(),
            industry: industry ? String(industry).trim() : "Technology",
            city: city ? String(city).trim() : "Remote",
            state: state ? String(state).trim() : "India",
            country: country ? String(country).trim() : "India",
            website: website ? String(website).trim() : null,
            projectName: String(projectName).trim(),
            requiredService: requiredService ? String(requiredService).trim() : "Custom Software Development",
            detailedRequirement: detailedRequirement ? String(detailedRequirement).trim() : "Project onboarding request",
            expectedTimeline: expectedTimeline ? String(expectedTimeline).trim() : "Flexible",
            projectBudget: projectBudget ? String(projectBudget).trim() : "To be discussed",
            status: "PROJECT_REQUESTED",
          },
        });
      }

      return { lead, projectCode };
    });

    notifyWebsiteLead(result.lead, req.hostname);
    res.status(201).json({
      success: true,
      leadCode: result.lead.leadCode,
      projectCode: result.projectCode,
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

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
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

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, posters });
  })
);

// ─── 6. PRIVACY REQUESTS (GET & POST /api/v1/public/privacy-requests) ────────
const privacyRequestSchema = z
  .object({
    fullName: z.string().min(2).max(100).optional(),
    requesterName: z.string().min(2).max(100).optional(),
    email: z.string().email().optional(),
    requesterEmail: z.string().email().optional(),
    phone: z.string().optional().nullable(),
    requesterPhone: z.string().optional().nullable(),
    category: z.enum(["ACCESS", "CORRECTION", "ERASURE", "WITHDRAW_CONSENT", "GRIEVANCE"]).default("ACCESS"),
    details: z.string().min(10).max(2000).optional(),
    requestDetails: z.string().min(10).max(2000).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.fullName && !data.requesterName) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Full Name is required", path: ["fullName"] });
    }
    if (!data.email && !data.requesterEmail) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Valid email address is required", path: ["email"] });
    }
    if (!data.details && !data.requestDetails) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Please provide sufficient details", path: ["details"] });
    }
  });

publicRouter.get(
  "/privacy-requests",
  asyncHandler(async (req: Request, res: Response) => {
    await enforcePublicRateLimit(req, res, "public_privacy_lookup", 20);
    const referenceId = String(req.query.referenceId || "").trim();
    const email = String(req.query.email || "").trim().toLowerCase();

    if (!referenceId || !email) {
      throw new ApiError(400, "Both referenceId and email are required to track a privacy request.");
    }

    const request = await db.privacyRequest.findFirst({
      where: {
        referenceId,
        requesterEmail: email,
      },
      select: {
        referenceId: true,
        category: true,
        status: true,
        createdAt: true,
        resolvedAt: true,
        resolutionNotes: true,
      },
    });

    if (!request) {
      throw new ApiError(404, "No privacy request found matching that Reference ID and email.");
    }

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, request });
  })
);

publicRouter.post(
  "/privacy-requests",
  asyncHandler(async (req: Request, res: Response) => {
    await enforcePublicRateLimit(req, res, "public_privacy_submit", 10);
    const body = privacyRequestSchema.parse(req.body);
    const resolvedName = (body.fullName || body.requesterName || "").trim();
    const resolvedEmail = (body.email || body.requesterEmail || "").trim().toLowerCase();
    const resolvedPhone = (body.phone ?? body.requesterPhone)?.trim() || null;
    const resolvedDetails = (body.details || body.requestDetails || "").trim();
    const referenceId = `PR-${Date.now().toString(36).toUpperCase()}`;

    const request = await db.privacyRequest.create({
      data: {
        referenceId,
        category: body.category,
        requesterName: resolvedName,
        requesterEmail: resolvedEmail,
        requesterPhone: resolvedPhone,
        requestDetails: resolvedDetails,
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
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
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
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, policy });
  })
);

const consentSchema = z.object({
  consentType: z.string().min(1).max(64).trim().optional().default("cookie_banner"),
  accepted: z.boolean().optional(),
  categories: z
    .object({
      necessary: z.boolean().optional(),
      preferences: z.boolean().optional(),
      analytics: z.boolean().optional(),
      marketing: z.boolean().optional(),
      timestamp: z.string().optional(),
      version: z.string().optional(),
    })
    .optional(),
});

// ─── 8. CONSENT (POST /api/v1/public/consent) ───────────────────────────────
publicRouter.post(
  "/consent",
  asyncHandler(async (req: Request, res: Response) => {
    await enforcePublicRateLimit(req, res, "public_consent", 30);
    const { consentType, accepted, categories } = consentSchema.parse(req.body || {});
    const ip = req.ip || req.headers["x-forwarded-for"] || "127.0.0.1";

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({
      success: true,
      recordedAt: new Date().toISOString(),
      consentType,
      accepted: accepted ?? Boolean(categories?.necessary ?? true),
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

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, faqs });
  })
);

// ─── 10. CAREERS (GET & POST /api/v1/public/careers/*) ──────────────────────
const ALLOWED_RESUME_MIMES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

publicRouter.get(
  "/careers/jobs",
  asyncHandler(async (_req: Request, res: Response) => {
    const jobs = await db.jobPosting.findMany({
      where: { status: "PUBLISHED" },
      orderBy: { publishedAt: "desc" },
    });
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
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
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, job });
  })
);

publicRouter.get(
  "/careers/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    const setting = await db.careersPageSetting.findUnique({
      where: { id: "default" },
    });
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, setting: setting && { ...setting, ctaEmail: CONTACT_CONFIG.email } });
  })
);

/*
 * TEMPORARILY DISABLED: Direct resume file upload (Google Drive link only for now).
 * Uncomment this route to re-enable direct PDF/DOC/DOCX uploads to R2/storage.
 *
publicRouter.post(
  "/careers/upload-resume",
  asyncHandler(async (req: Request, res: Response) => {
    await enforcePublicRateLimit(req, res, "public_resume_upload", 10);
    const parsed = await parseSingleMultipartUpload(req, {
      maxBytes: 5 * 1024 * 1024,
      fieldName: "file",
    });

    if (!ALLOWED_RESUME_MIMES.has(parsed.mimeType)) {
      throw new ApiError(400, "Only PDF, DOC, and DOCX resume files are accepted.");
    }

    const ext =
      parsed.mimeType === "application/pdf"
        ? "pdf"
        : parsed.mimeType === "application/msword"
        ? "doc"
        : "docx";
    const safeName = parsed.filename.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 80) || `resume.${ext}`;
    const key = `public/resumes/${Date.now()}-${crypto.randomUUID()}-${safeName}`;

    const uploaded = await uploadFile({
      key,
      buffer: parsed.buffer,
      contentType: parsed.mimeType,
      isPublic: true,
    });

    res.status(201).json({
      success: true,
      url: uploaded.url,
      filename: parsed.filename,
      size: parsed.size,
    });
  })
);
*/

const careerApplicationSchema = z.object({
  fullName: z.string().min(2, "Full name must be at least 2 characters").max(120).trim(),
  email: z.string().email("Invalid email address").toLowerCase().trim(),
  phone: z.string().max(30).optional().nullable(),
  position: z.string().min(2).max(150).trim().optional(),
  jobTitle: z.string().min(2).max(150).trim().optional(),
  jobId: z.string().optional().nullable(),
  location: z.string().max(150).optional().nullable(),
  experience: z.string().max(100).optional().nullable(),
  linkedin: z.string().max(300).optional().nullable(),
  github: z.string().max(300).optional().nullable(),
  portfolio: z.string().max(300).optional().nullable(),
  resumeUrl: z
    .string()
    .trim()
    .min(4, "Google Drive resume link is required")
    .max(1000)
    .url("Please enter a valid Google Drive URL")
    .refine(
      (u) => /^https:\/\/(drive|docs)\.google\.com\//i.test(u),
      "Please provide a valid Google Drive link (https://drive.google.com/...)",
    ),
  resumeFileName: z.string().max(200).optional().nullable(),
  coverLetter: z.string().max(4000).optional().nullable(),
});

publicRouter.post(
  "/careers",
  asyncHandler(async (req: Request, res: Response) => {
    await enforcePublicRateLimit(req, res, "public_careers_submit", 10);
    const body = careerApplicationSchema.parse(req.body || {});
    const resolvedTitle = body.position || body.jobTitle || "General Engineering Speculative";

    const application = await db.careerApplication.create({
      data: {
        jobId: body.jobId || null,
        jobTitle: resolvedTitle,
        fullName: body.fullName,
        email: body.email,
        phone: body.phone ? body.phone.trim() : null,
        location: body.location ? body.location.trim() : null,
        experience: body.experience ? body.experience.trim() : null,
        linkedinUrl: body.linkedin ? body.linkedin.trim() : null,
        githubUrl: body.github ? body.github.trim() : null,
        portfolioUrl: body.portfolio ? body.portfolio.trim() : null,
        resumeUrl: body.resumeUrl,
        resumeFileName: body.resumeFileName ? body.resumeFileName.trim() : null,
        coverLetter: body.coverLetter ? body.coverLetter.trim() : null,
        status: "NEW",
      },
    });

    const receipt = { fullName: application.fullName, position: application.jobTitle, applicationId: application.id };
    dispatchEmailAfterResponse({
      to: application.email, templateKey: "CAREER_APPLICATION_ACK",
      eventKey: "careers-receipt:" + application.id, variables: receipt,
    });
    dispatchEmailAfterResponse({
      to: getEmailConfig().internalNotificationEmail, templateKey: "CAREER_APPLICATION_RECEIVED",
      eventKey: "careers-review:" + application.id,
      variables: {
        ...receipt, email: application.email, phone: application.phone, location: application.location,
        experience: application.experience, resumeUrl: new URL(body.resumeUrl).href,
        linkedin: application.linkedinUrl, portfolio: application.portfolioUrl,
      },
    });
    res.status(201).json({
      success: true,
      applicationId: application.id,
      message: "Application submitted successfully. Our recruiting team will review your profile.",
    });
  })
);

// ─── 11. BUSINESS PARTNER APPLICATIONS & ACTIVATION ─────────────────────────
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
    await enforcePublicRateLimit(req, res, "public_partner_app", 5);
    const body = applicationSchema.parse(req.body);

    const normalizedEmail = body.email.trim().toLowerCase();

    const application = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${normalizedEmail}, 0))`;
      const existingApp = await tx.businessPartnerApplication.findFirst({
        where: {
          email: { equals: normalizedEmail, mode: "insensitive" },
          status: { in: ["SUBMITTED", "UNDER_REVIEW", "APPROVED"] },
        },
        orderBy: { createdAt: "desc" },
      });

      if (existingApp) {
        if (existingApp.status === "APPROVED") {
          throw new ApiError(
            409,
            "An approved business partner application with this email already exists. Please sign in to the partner portal.",
            undefined,
            "APPLICATION_ALREADY_APPROVED",
          );
        }
        throw new ApiError(
          409,
          "An active business partner application with this email is already under review.",
          undefined,
          "APPLICATION_ALREADY_ACTIVE",
        );
      }

      const applicationId = "BPA-" + new Date().getUTCFullYear() + "-" + crypto.randomBytes(8).toString("hex").toUpperCase();
      const verificationToken = crypto.randomBytes(32).toString("hex");

      return tx.businessPartnerApplication.create({
        data: {
          applicationId,
          fullName: body.fullName,
          email: normalizedEmail,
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
    });

    const receipt = { applicationId: application.applicationId, name: application.fullName };
    dispatchEmailAfterResponse({
      to: getEmailConfig().internalNotificationEmail, templateKey: "PARTNER_APPLICATION_RECEIVED",
      eventKey: "partner-review:" + application.id, variables: { ...receipt, occupation: application.occupation },
    });
    const confirmation = await dispatchEmailWithStatus({
      to: application.email, templateKey: "PARTNER_APPLICATION_ACK", eventKey: "partner-receipt:" + application.id,
      variables: {
        ...receipt,
        verificationLink: websiteUrl(req.hostname) + "/api/v1/public/business-partner/applications/verify?token=" +
          encodeURIComponent(application.verificationToken!),
      },
    });
    res.status(201).json({
      success: true,
      emailSent: confirmation.emailSent,
      applicationId: application.applicationId,
      application: {
        applicationId: application.applicationId,
        fullName: application.fullName,
        email: application.email,
        status: application.status,
      },
      message: confirmation.emailSent ? "Application received. Check your email for the verification link."
        : "Application received. Save your application ID. We could not send the verification email.",
    });
  })
);

const lookupPartnerApplicationStatus = async (req: Request, res: Response) => {
  const email = String(req.query.email || req.body?.email || "").trim().toLowerCase();
  const appId = String(req.query.applicationId || req.body?.applicationId || "").trim();

  if (!email && !appId) {
    throw new ApiError(400, "Please provide an email or application ID.");
  }

  const application = await db.businessPartnerApplication.findFirst({
    where: appId ? { applicationId: appId } : { email: { equals: email, mode: "insensitive" } },
    orderBy: { createdAt: "desc" },
    select: {
      applicationId: true,
      fullName: true,
      email: true,
      status: true,
      emailVerifiedAt: true,
      decisionReason: true,
      createdAt: true,
    },
  });

  if (!application) {
    throw new ApiError(404, "No application found matching your criteria.");
  }

  res.status(200).json({
    success: true,
    application: {
      ...application,
      emailVerified: Boolean(application.emailVerifiedAt),
    },
  });
};

publicRouter.get("/business-partner/applications/status", asyncHandler(lookupPartnerApplicationStatus));
publicRouter.post("/business-partner/applications/status", asyncHandler(lookupPartnerApplicationStatus));

publicRouter.get(
  "/business-partner/applications/verify",
  asyncHandler(async (req: Request, res: Response) => {
    const token = String(req.query.token || "").trim();
    const wantsHtml = req.accepts(["json", "html"]) === "html";
    if (!token) {
      if (wantsHtml) {
        return res
          .status(400)
          .type("html")
          .send(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verification Link Invalid</title></head><body style="margin:0;padding:48px 16px;background:#f5f5f4;color:#1c1917;font-family:system-ui,-apple-system,sans-serif;"><main style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:32px;"><h1 style="margin:0 0 12px;font-size:20px;">Verification token is required</h1><p style="margin:0 0 20px;font-size:14px;color:#57534e;line-height:1.6;">Please open the full link from your partner application email.</p><a href="${websiteUrl(req.hostname)}/business-partner/apply" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#176144;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">Partner Application Status</a></main></body></html>`
          );
      }
      throw new ApiError(400, "Verification token is required.");
    }

    const appRecord = await db.businessPartnerApplication.findFirst({
      where: { verificationToken: token },
    });

    if (!appRecord) {
      if (wantsHtml) {
        return res
          .status(400)
          .type("html")
          .send(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link Invalid or Used</title></head><body style="margin:0;padding:48px 16px;background:#f5f5f4;color:#1c1917;font-family:system-ui,-apple-system,sans-serif;"><main style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:32px;"><h1 style="margin:0 0 12px;font-size:20px;">Invalid or already-used verification link</h1><p style="margin:0 0 20px;font-size:14px;color:#57534e;line-height:1.6;">Your email may already be verified, or this verification link has expired. Check your application status below.</p><a href="${websiteUrl(req.hostname)}/business-partner/apply" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#176144;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">Check Application Status</a></main></body></html>`
          );
      }
      throw new ApiError(400, "Invalid or expired verification link.");
    }

    await db.businessPartnerApplication.update({
      where: { id: appRecord.id },
      data: { emailVerifiedAt: new Date(), verificationToken: null },
    });

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    if (wantsHtml) {
      return res
        .status(200)
        .type("html")
        .send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email Verified — Axivon Technologies</title></head><body style="margin:0;padding:48px 16px;background:#f5f5f4;color:#1c1917;font-family:system-ui,-apple-system,sans-serif;"><main style="max-width:500px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:32px;"><p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#176144;">Axivon Technologies</p><h1 style="margin:0 0 12px;font-size:22px;">Email Verified Successfully</h1><p style="margin:0 0 20px;font-size:14px;color:#57534e;line-height:1.6;">Your email address for partner application <strong>${appRecord.applicationId}</strong> is verified. Our leadership team will review your application and update you shortly.</p><a href="${websiteUrl(req.hostname)}/business-partner/apply" style="display:inline-block;padding:11px 20px;border-radius:8px;background:#176144;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">View Application Status</a></main></body></html>`
        );
    }
    res.status(200).json({
      success: true,
      message: "Email verified successfully! Our leadership team will review your application.",
    });
  })
);

const partnerActivateSchema = z.object({
  token: z.string().min(10, "Activation token is required"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

publicRouter.post(
  "/business-partner/activate",
  asyncHandler(async (req: Request, res: Response) => {
    await enforcePublicRateLimit(req, res, "public_partner_activate", 10);
    const { token, password } = partnerActivateSchema.parse(req.body || {});

    const tokenDigest = crypto.createHash("sha256").update(token).digest("hex");
    const prefixedDigest = `partner_act:${tokenDigest}:`;

    const activated = await db.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: {
          status: "PENDING_ACTIVATION",
          OR: [
            { activationToken: { startsWith: prefixedDigest } },
            { activationToken: token },
          ],
        },
        include: { brokerProfile: true, userRoles: { include: { role: true } } },
      });

      if (!user || (!user.brokerProfile && !user.userRoles.some((entry) => ["BROKER", "BUSINESS_PARTNER"].includes(entry.role.name)))) {
        throw new ApiError(400, "Invalid or already-used activation link.");
      }

      if (user.activationToken?.startsWith("partner_act:")) {
        const parts = user.activationToken.split(":");
        const expiresMs = Number(parts[2] || "0");
        if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
          throw new ApiError(400, "This activation link has expired (48-hour limit). Please request a new activation link from Axivon Admin.");
        }
      }

      const passwordHash = await hashPassword(password);

      const claimed = await tx.user.updateMany({
        where: {
          id: user.id,
          status: "PENDING_ACTIVATION",
          activationToken: user.activationToken,
        },
        data: {
          passwordHash,
          mustChangePassword: false,
          activationToken: null,
          status: "ACTIVE",
          lastLoginAt: new Date(),
        },
      });
      if (!claimed.count) {
        throw new ApiError(400, "Invalid or already-used activation link.");
      }

      const brokerProfile = await tx.brokerProfile.upsert({
        where: { userId: user.id }, update: { passwordChangedAt: new Date() },
        create: { userId: user.id, passwordChangedAt: new Date(), partnerId: "BP-" + crypto.randomBytes(6).toString("hex"), referralCode: "AXV-" + crypto.randomBytes(6).toString("hex") },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "PARTNER_ACCOUNT_ACTIVATED",
          resource: "User",
          details: { email: user.email, partnerId: brokerProfile.partnerId },
        },
      });

      return { user, brokerProfile };
    });

    const sessionToken = await signSession({
      userId: activated.user.id,
      role: "BUSINESS_PARTNER",
      sessionId: crypto.randomUUID(),
    });

    await db.session.create({ data: { userId: activated.user.id, token: sessionToken, expiresAt: new Date(Date.now() + 30 * 86400000) } });
    const { getSessionCookieOptions } = await import("../../lib/auth/session");
    res.cookie("axivon_session", sessionToken, getSessionCookieOptions(req, 30 * 24 * 60 * 60 * 1000));

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({
      success: true,
      partnerId: activated.brokerProfile.partnerId,
      referralCode: activated.brokerProfile.referralCode,
      message: "Business Partner account activated successfully.",
    });
  })
);

// ─── 12. PUBLIC PAYMENT PORTAL, INVOICES & WEBHOOKS ─────────────────────────
publicRouter.get(
  "/pay/:token",
  asyncHandler(async (req: Request, res: Response) => {
    const loadPaymentRequest = () =>
      db.paymentRequest.findUnique({
        where: { token: req.params.token },
        include: {
          invoice: true,
          project: {
            include: {
              client: {
                select: {
                  fullName: true,
                  companyName: true,
                  email: true,
                  phone: true,
                },
              },
            },
          },
          partnerProject: {
            select: {
              id: true,
              projectName: true,
              requiredService: true,
              clientName: true,
              companyName: true,
              clientEmail: true,
              clientPhone: true,
            },
          },
        },
      });

    let pr = await loadPaymentRequest();

    if (!pr) {
      throw new ApiError(404, "Payment request link does not exist or has expired.");
    }

    if (pr.status === "PENDING") {
      try {
        const reconciled = await reconcilePendingRazorpayPayment(pr, {
          razorpay_payment_id: typeof req.query.razorpay_payment_id === "string" ? req.query.razorpay_payment_id : undefined,
          razorpay_payment_link_id: typeof req.query.razorpay_payment_link_id === "string" ? req.query.razorpay_payment_link_id : undefined,
          razorpay_payment_link_reference_id:
            typeof req.query.razorpay_payment_link_reference_id === "string"
              ? req.query.razorpay_payment_link_reference_id
              : undefined,
          razorpay_payment_link_status:
            typeof req.query.razorpay_payment_link_status === "string"
              ? req.query.razorpay_payment_link_status
              : undefined,
          razorpay_signature: typeof req.query.razorpay_signature === "string" ? req.query.razorpay_signature : undefined,
        });
        if (reconciled) {
          pr = (await loadPaymentRequest()) || pr;
        }
      } catch (reconcileErr: any) {
        logStructured("warn", "razorpay.passive_reconcile_failed", {
          paymentRequestId: pr.id,
          message: reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr),
          correlationId: getCurrentCorrelationId(),
        });
      }
    }

    const clientInfo = pr.project?.client
      ? pr.project.client
      : pr.partnerProject
      ? {
          fullName: pr.partnerProject.clientName,
          companyName: pr.partnerProject.companyName,
          email: pr.partnerProject.clientEmail,
          phone: pr.partnerProject.clientPhone,
        }
      : pr.payerName || pr.payerEmail || pr.payerPhone
      ? {
          fullName: pr.payerName || "Valued Customer",
          companyName: null,
          email: pr.payerEmail || "",
          phone: pr.payerPhone || null,
        }
      : null;

    const projectInfo = pr.project
      ? {
          id: pr.project.id,
          title: pr.project.title,
          serviceType: pr.project.serviceType,
        }
      : pr.partnerProject
      ? {
          id: pr.partnerProject.id,
          title: pr.partnerProject.projectName,
          serviceType: pr.partnerProject.requiredService,
        }
      : {
          id: "direct",
          title: pr.description || "Direct Payment Request",
          serviceType: "CUSTOM_SOFTWARE",
        };

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({
      success: true,
      data: {
        id: pr.id,
        token: pr.token,
        label: pr.label,
        description: pr.description,
        amount: pr.amount,
        currency: pr.currency,
        status: pr.status,
        expiresAt: pr.expiresAt,
        gateway: pr.gateway,
        sandboxCheckoutEnabled:
          isSandboxCheckoutEnabled() && (!pr.gatewayLinkId || pr.gatewayLinkId.includes("_sim_")),
        gatewayLinkUrl: pr.gatewayLinkUrl,
        gatewayPaymentId: pr.gatewayPaymentId,
        paidAt: pr.paidAt,
        createdAt: pr.createdAt,
        payerName: pr.payerName,
        payerEmail: pr.payerEmail,
        payerPhone: pr.payerPhone,
        client: clientInfo,
        project: projectInfo,
        invoice: pr.invoice,
      },
    });
  })
);

publicRouter.post(
  "/pay/:token/simulate-success",
  asyncHandler(async (req: Request, res: Response) => {
    if (!isSandboxCheckoutEnabled()) {
      throw new ApiError(403, "Sandbox checkout is unavailable.");
    }
    const pr = await db.paymentRequest.findUnique({ where: { token: req.params.token } });
    if (!pr) {
      throw new ApiError(404, "Payment request not found.");
    }

    const isSandboxLink = !pr.gatewayLinkId || pr.gatewayLinkId.includes("_sim_");
    if (!isSandboxLink) {
      throw new ApiError(403, "Live gateway settlement cannot be simulated.");
    }
    if (
      pr.status === "CANCELLED" ||
      pr.status === "EXPIRED" ||
      (pr.expiresAt && pr.expiresAt.getTime() < Date.now())
    ) {
      throw new ApiError(400, "This payment request is no longer payable.");
    }

    const result = await markPaymentRequestPaid({
      paymentRequestId: pr.id,
      gatewayPaymentId: `pay_sim_${crypto.randomBytes(6).toString("hex")}`,
      paymentMode: "ONLINE",
    });

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({
      success: true,
      invoiceEmailSent: result.invoiceEmailSent,
      invoiceEmailProvider: result.invoiceEmailProvider,
      invoiceEmailError: result.invoiceEmailError,
      data: result,
      message: "Sandbox payment completed and invoice issued.",
    });
  })
);

publicRouter.post(
  "/pay/:token/razorpay-order",
  asyncHandler(async (req: Request, res: Response) => {
    const pr = await db.paymentRequest.findUnique({
      where: { token: req.params.token },
      include: { project: true, partnerProject: true },
    });
    if (!pr) {
      throw new ApiError(404, "Payment request not found.");
    }
    if (pr.status === "PAID") {
      throw new ApiError(400, "This payment request is already paid.");
    }
    if (pr.status === "CANCELLED") {
      throw new ApiError(400, "This payment request has been cancelled.");
    }
    if (pr.expiresAt && new Date(pr.expiresAt).getTime() < Date.now()) {
      throw new ApiError(400, "This payment request link has expired.");
    }

    const body = req.body || {};
    const payerPhone = typeof body.payerPhone === "string" ? body.payerPhone.trim() : pr.payerPhone || "";
    const payerEmail = typeof body.payerEmail === "string" ? body.payerEmail.trim().toLowerCase() : pr.payerEmail || "";
    const payerName = typeof body.payerName === "string" ? body.payerName.trim() : pr.payerName || "";

    if (!payerPhone || !/^[+]?[\d\s().-]{7,20}$/.test(payerPhone)) {
      throw new ApiError(400, "Please enter a valid phone number before proceeding to payment.");
    }
    if (!payerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail)) {
      throw new ApiError(400, "Please enter a valid email address before proceeding to payment.");
    }

    const order = await createRazorpayOrder({
      amount: pr.amount,
      currency: pr.currency || "INR",
      receipt: `axv_${pr.id.slice(-12)}`,
      notes: {
        paymentRequestId: pr.id,
        token: pr.token,
        label: pr.label,
        payerEmail,
        payerPhone,
      },
    });
    if (order.isSimulated && !isSandboxCheckoutEnabled()) {
      throw new ApiError(503, "Payment checkout is temporarily unavailable. Please try again later.");
    }

    await db.paymentRequest.update({
      where: { id: pr.id },
      data: {
        razorpayOrderId: order.orderId,
        payerPhone,
        payerEmail,
        ...(payerName ? { payerName } : {}),
      },
    });

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({
      success: true,
      razorpayConfigured: !order.isSimulated,
      message: order.isSimulated
        ? "Razorpay keys (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured yet on the server."
        : undefined,
      data: order,
    });
  })
);

publicRouter.post(
  "/pay/:token/verify-razorpay",
  asyncHandler(async (req: Request, res: Response) => {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      razorpay_payment_link_id,
      razorpay_payment_link_reference_id,
      razorpay_payment_link_status,
    } = req.body || {};
    const pr = await db.paymentRequest.findUnique({
      where: { token: req.params.token },
      include: { invoice: true },
    });
    if (!pr) {
      throw new ApiError(404, "Payment request not found.");
    }

    if (pr.status === "PAID") {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.status(200).json({
        success: true,
        idempotent: true,
        data: { paymentRequest: pr, invoice: pr.invoice },
        message: "Payment already verified and invoice issued.",
      });
    }

    if (pr.status === "CANCELLED") {
      throw new ApiError(400, "This payment request has been cancelled.");
    }

    const isPaymentLinkCallback = Boolean(razorpay_payment_link_id);
    if (isPaymentLinkCallback) {
      if (!razorpay_payment_id || !razorpay_signature || !razorpay_payment_link_status) {
        throw new ApiError(400, "Missing Razorpay payment link verification parameters.");
      }
      if (pr.gatewayLinkId && pr.gatewayLinkId !== String(razorpay_payment_link_id)) {
        throw new ApiError(400, "Razorpay payment link ID does not match this payment request.");
      }
      if (
        razorpay_payment_link_reference_id &&
        String(razorpay_payment_link_reference_id) !== pr.token
      ) {
        throw new ApiError(400, "Razorpay payment link reference does not match this payment request.");
      }
      const validLinkSig = verifyRazorpayPaymentLinkSignature({
        paymentLinkId: String(razorpay_payment_link_id),
        referenceId: String(razorpay_payment_link_reference_id || ""),
        status: String(razorpay_payment_link_status),
        paymentId: String(razorpay_payment_id),
        signature: String(razorpay_signature),
      });
      if (!validLinkSig) {
        throw new ApiError(400, "Invalid Razorpay payment link signature.");
      }
    } else {
      if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        throw new ApiError(400, "Missing Razorpay payment verification parameters.");
      }
      if (!pr.razorpayOrderId || pr.razorpayOrderId !== String(razorpay_order_id)) {
        throw new ApiError(400, "Razorpay order ID does not match this payment request.");
      }
      const valid = verifyRazorpayPaymentSignature(
        String(razorpay_order_id),
        String(razorpay_payment_id),
        String(razorpay_signature)
      );
      if (!valid) {
        throw new ApiError(400, "Invalid Razorpay payment signature.");
      }
    }

    const payment = await fetchRazorpayPayment(String(razorpay_payment_id));
    if (
      (!isPaymentLinkCallback && payment.order_id !== pr.razorpayOrderId) ||
      payment.amount !== Math.round(pr.amount * 100) ||
      payment.currency !== (pr.currency || "INR").toUpperCase()
    ) {
      throw new ApiError(400, "Gateway payment details do not match this payment request.");
    }
    if (payment.status !== "captured") {
      throw new ApiError(409, "Razorpay has not confirmed capture yet. Refresh this page to check your payment status.");
    }

    const result = await markPaymentRequestPaid({
      paymentRequestId: pr.id,
      gatewayPaymentId: String(razorpay_payment_id),
      paymentMode: "ONLINE",
    });

    if (db.auditLog?.create) {
      await db.auditLog
        .create({
          data: {
            action: "PAYMENT_REQUEST_PAID",
            resource: "PaymentRequest",
            details: {
              paymentRequestId: pr.id,
              orderId: pr.razorpayOrderId || payment.order_id || null,
              paymentLinkId: pr.gatewayLinkId || null,
              paymentId: String(razorpay_payment_id),
              correlationId: getCurrentCorrelationId(),
            },
          },
        })
        .catch(() => {});
    }

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({
      success: true,
      invoiceEmailSent: result.invoiceEmailSent,
      invoiceEmailProvider: result.invoiceEmailProvider,
      invoiceEmailError: result.invoiceEmailError,
      data: result,
      message: "Payment verified and invoice generated.",
    });
  })
);

publicRouter.get(
  "/contracts/:id/pdf",
  asyncHandler(async (req: Request, res: Response) => {
    const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
    if (!token) {
      if (!extractSessionToken(req)) throw new ApiError(401, "A valid contract link or session is required.");
      res.redirect(307, `/api/v1/vault/contracts/${encodeURIComponent(req.params.id)}/pdf`);
      return;
    }

    const contract = await db.contract.findFirst({
      where: { id: req.params.id, signToken: token },
      include: documentInclude,
    });
    if (!contract) {
      throw new ApiError(404, "Contract not found.");
    }

    if (contract.status === "DRAFT") throw new ApiError(404, "Contract not found.");
    if (contract.status === "EXPIRED" || (contract.status !== "SIGNED" && contract.expiresAt && contract.expiresAt <= new Date())) {
      throw new ApiError(410, "This contract link has expired.");
    }
    res.set("Cache-Control", "private, no-store");

    const contractNumber = `AXV-CNT-${contract.id.slice(-6).toUpperCase()}`;
    const pdfBuffer = await contractPaper(contract);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${contractNumber}.pdf"`
    );
    res.status(200).send(pdfBuffer);
  })
);

publicRouter.get(
  "/invoices/:id/pdf",
  asyncHandler(async (req: Request, res: Response) => {
    const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
    if (!token) {
      if (!extractSessionToken(req)) throw new ApiError(401, "A valid invoice link or session is required.");
      res.redirect(307, `/api/v1/vault/invoices/${encodeURIComponent(req.params.id)}/pdf`);
      return;
    }

    const invoice = await db.invoice.findFirst({
      where: { id: req.params.id, paymentRequest: { token } },
      include: {
        paymentRequest: {
          include: {
            project: { include: { client: true } },
            partnerProject: true,
          },
        },
      },
    });

    if (!invoice || !invoice.paymentRequest) {
      throw new ApiError(404, "Invoice not found.");
    }

    const pr = invoice.paymentRequest;
    const payerName = pr.project?.client?.fullName || pr.partnerProject?.clientName || "Valued Client";
    const payerCompany = pr.project?.client?.companyName || pr.partnerProject?.companyName || "";
    const payerEmail = pr.project?.client?.email || pr.partnerProject?.clientEmail || "";
    const payerPhone = pr.project?.client?.phone || pr.partnerProject?.clientPhone || null;
    const projectTitle = pr.project?.title || pr.partnerProject?.projectName || pr.label;
    const totalProjectCost =
      invoice.totalCost || pr.project?.quotedAmount || pr.amount;
    const paidToDate =
      invoice.paidAmount || pr.project?.paidAmount || pr.amount;
    const remainingBalance =
      typeof invoice.remainingAmount === "number"
        ? invoice.remainingAmount
        : Math.max(0, totalProjectCost - paidToDate);
    const expectedCompletionDate =
      pr.project?.dueDate?.toISOString().split("T")[0] ||
      pr.partnerProject?.expectedDeliveryDate?.toISOString().split("T")[0] ||
      null;

    const pdfBuffer = generateInvoicePdfBuffer({
      invoiceNumber: invoice.invoiceNumber,
      date: new Date(invoice.issuedAt).toISOString().split("T")[0],
      clientName: payerName,
      clientCompany: payerCompany || null,
      clientEmail: payerEmail,
      clientPhone: payerPhone,
      projectTitle,
      serviceType: pr.project?.serviceType || pr.partnerProject?.requiredService || "Custom Software",
      label: pr.label,
      amount: pr.amount,
      currency: pr.currency || "INR",
      gateway: pr.gateway,
      paymentMode: pr.paymentMode,
      gatewayPaymentId: pr.gatewayPaymentId,
      paidAt: pr.paidAt ? new Date(pr.paidAt).toISOString().split("T")[0] : null,
      totalProjectCost,
      paidToDate,
      remainingBalance,
      expectedCompletionDate,
    });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${invoice.invoiceNumber}.pdf"`);
    res.status(200).send(pdfBuffer);
  })
);

publicRouter.post(
  "/webhooks/razorpay",
  asyncHandler(async (req: Request, res: Response) => {
    const signature = String(req.headers["x-razorpay-signature"] || "");
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      throw new ApiError(400, "Raw webhook payload is required for signature verification.");
    }

    if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
      logStructured("warn", "razorpay.webhook_invalid_signature", {
        path: req.path,
        statusCode: 401,
      });
      queueErrorAlert({
        title: "Razorpay Webhook Signature Verification Failed",
        method: req.method,
        path: req.path,
        statusCode: 401,
        errorName: "WebhookSignatureError",
        message: "Received Razorpay webhook with invalid signature.",
      });
      throw new ApiError(401, "Invalid Razorpay webhook signature.");
    }

    const payload = req.body || {};
    const event = String(payload.event || "");

    if (
      event === "payment_link.paid" ||
      event === "payment_link.partially_paid" ||
      event === "payment.captured" ||
      event === "order.paid"
    ) {
      const paymentLinkEntity = payload.payload?.payment_link?.entity;
      const paymentEntity = payload.payload?.payment?.entity;
      const orderEntity = payload.payload?.order?.entity;
      const tokenRef =
        paymentLinkEntity?.reference_id ||
        paymentLinkEntity?.notes?.token ||
        paymentEntity?.notes?.token ||
        paymentEntity?.notes?.reference_id ||
        orderEntity?.notes?.token ||
        "";
      const gatewayLinkIdRef =
        paymentLinkEntity?.id || paymentEntity?.notes?.paymentLinkId || "";
      const orderIdRef = paymentEntity?.order_id || orderEntity?.id || "";
      const paymentRequestIdRef =
        paymentLinkEntity?.notes?.paymentRequestId ||
        paymentEntity?.notes?.paymentRequestId ||
        orderEntity?.notes?.paymentRequestId ||
        "";
      const gatewayPaymentId =
        paymentEntity?.id ||
        paymentLinkEntity?.payments?.[0]?.payment_id ||
        paymentLinkEntity?.id ||
        null;

      let pr = tokenRef
        ? await db.paymentRequest.findUnique({ where: { token: String(tokenRef) } })
        : null;
      if (!pr && paymentRequestIdRef) {
        pr = await db.paymentRequest.findUnique({ where: { id: String(paymentRequestIdRef) } });
      }
      if (!pr && gatewayLinkIdRef) {
        pr = await db.paymentRequest.findFirst({
          where: { gatewayLinkId: String(gatewayLinkIdRef) },
        });
      }
      if (!pr && orderIdRef) {
        pr = await db.paymentRequest.findFirst({
          where: { razorpayOrderId: String(orderIdRef) },
        });
      }

      const confirmedAmount = event.startsWith("payment_link.")
        ? paymentLinkEntity?.amount_paid
        : paymentEntity?.amount ?? orderEntity?.amount_paid;
      const confirmedCurrency = paymentLinkEntity?.currency ?? paymentEntity?.currency ?? orderEntity?.currency;
      if (pr && (
        confirmedAmount !== Math.round(pr.amount * 100) ||
        confirmedCurrency !== (pr.currency || "INR").toUpperCase()
      )) {
        throw new ApiError(400, "Gateway payment details do not match this payment request.");
      }

      if (pr) {
        logStructured("info", "razorpay.webhook_received", {
          event,
          paymentRequestId: pr.id,
          gatewayLinkId: gatewayLinkIdRef || null,
          gatewayPaymentId,
          correlationId: getCurrentCorrelationId(),
        });
        try {
          await markPaymentRequestPaid({
            paymentRequestId: pr.id,
            gatewayPaymentId,
            paymentMode: "ONLINE",
          });
          if (db.auditLog?.create) {
            await db.auditLog
              .create({
                data: {
                  action: "PAYMENT_WEBHOOK_RECEIVED",
                  resource: "PaymentRequest",
                  details: {
                    paymentRequestId: pr.id,
                    orderId: orderIdRef || pr.razorpayOrderId || null,
                    paymentLinkId: gatewayLinkIdRef || pr.gatewayLinkId || null,
                    paymentId: gatewayPaymentId,
                    event,
                    correlationId: getCurrentCorrelationId(),
                  },
                },
              })
              .catch(() => {});
          }
        } catch (creditErr: any) {
          const msg = creditErr instanceof Error ? creditErr.message : String(creditErr);
          logStructured("error", "razorpay.webhook_credit_failed", {
            paymentRequestId: pr.id,
            event,
            message: msg,
          });
          queueErrorAlert({
            title: "Razorpay Payment Credit Failed",
            method: req.method,
            path: req.path,
            statusCode: 500,
            errorName: "PaymentCreditError",
            message: `Failed to credit paymentRequest=${pr.id}: ${msg}`,
          });
          throw creditErr;
        }
      }
    } else if (event === "payment.failed") {
      const paymentEntity = payload.payload?.payment?.entity;
      logStructured("warn", "razorpay.payment_failed", {
        orderId: paymentEntity?.order_id,
        paymentId: paymentEntity?.id,
        reason: paymentEntity?.error_description || paymentEntity?.error_reason || "Payment failed",
      });
    }

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, received: true });
  })
);

publicRouter.post(
  "/webhooks/stripe",
  asyncHandler(async (req: Request, res: Response) => {
    const signature = String(req.headers["stripe-signature"] || "");
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      throw new ApiError(400, "Raw webhook payload is required for signature verification.");
    }

    if (!verifyStripeWebhookSignature(rawBody, signature)) {
      throw new ApiError(401, "Invalid Stripe webhook signature.");
    }

    const event = req.body || {};
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const sessionObj = event.data?.object || {};
      const tokenRef = sessionObj.client_reference_id || "";
      if (tokenRef && sessionObj.payment_status === "paid") {
        const pr = await db.paymentRequest.findUnique({ where: { token: String(tokenRef) } });
        if (pr) {
          logStructured("info", "stripe.webhook_received", {
            eventType: event.type,
            paymentRequestId: pr.id,
            correlationId: getCurrentCorrelationId(),
          });
          if (
            sessionObj.amount_total !== Math.round(pr.amount * 100) ||
            sessionObj.currency !== (pr.currency || "INR").toLowerCase()
          ) {
            throw new ApiError(400, "Gateway payment details do not match this payment request.");
          }
          await markPaymentRequestPaid({
            paymentRequestId: pr.id,
            gatewayPaymentId: sessionObj.payment_intent || sessionObj.id || null,
            paymentMode: "ONLINE",
          });
        }
      }
    }

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ success: true, received: true });
  })
);

publicRouter.get(
  "/intern-portfolio/:slug",
  asyncHandler(async (req: Request, res: Response) => {
    const slug = String(req.params.slug || "").trim();
    const portfolio = await db.internPortfolio.findUnique({
      where: { slug },
      include: {
        enrollment: {
          include: {
            user: { select: { id: true, name: true, status: true } },
            tasks: { include: { attempts: true }, orderBy: { position: "asc" } },
            projects: { select: { id: true } },
          },
        },
      },
    });
    if (!portfolio || !portfolio.published) {
      throw new ApiError(404, "Portfolio not found or unpublished");
    }

    const { computeInternMetrics, verdict } = await import("../../lib/intern/metrics");
    const hidden = new Set(portfolio.hidden || []);
    const { enrollment: e } = portfolio;
    const curriculum = e.tasks.filter((t) => t.position >= 1);
    const verifiedWork = curriculum
      .filter((t) => verdict(t, "WORK") === "VERIFIED")
      .map((t) => {
        const w = t.attempts.find(
          (a) => a.kind === "WORK" && a.status === "VERIFIED",
        );
        return {
          id: t.id,
          position: t.position,
          title: t.title,
          url: w?.url || null,
          liveUrl: w?.liveUrl || null,
          documentUrl: w?.documentUrl || null,
          verifiedAt: (w?.reviewedAt || w?.submittedAt)?.toISOString() || null,
        };
      });

    const additions = Array.isArray(portfolio.additions)
      ? (portfolio.additions as Array<Record<string, unknown>>).filter(
          (item) => item && item.visible !== false,
        )
      : [];

    const categoryMap: Record<string, string> = {
      OWN_PROJECT: "ownProjects",
      OTHER_EXPERIENCE: "otherExperience",
      EDUCATION: "education",
      CERTIFICATION: "certifications",
      ACHIEVEMENT: "achievements",
    };

    const visibleAdditions = additions.filter((item) => {
      const sectionKey = categoryMap[String(item.category || "")];
      return !sectionKey || !hidden.has(sectionKey);
    });

    const attendanceRows = await db.attendance.findMany({
      where: { userId: e.userId },
      select: { date: true },
    });
    const metrics = computeInternMetrics({
      tasks: e.tasks,
      attendanceDates: attendanceRows.map((r) => r.date),
      showcaseCount: e.projects.length,
    });

    const certs = hidden.has("certifications")
      ? []
      : await db.employeeCertificate.findMany({
          where: { userId: e.userId },
          orderBy: { issuedAt: "desc" },
          select: { id: true, title: true, issuedAt: true, certificateCode: true },
        });

    res.setHeader("Cache-Control", "no-store");
    res.json({
      slug: portfolio.slug,
      name: e.user.name,
      photo: portfolio.photo,
      headline: e.headline,
      bio: e.bio,
      internship: hidden.has("internship")
        ? null
        : {
            track: e.track,
            startsAt: e.startsAt,
            endsAt: e.endsAt,
            status: e.user.status,
          },
      verifiedWork: hidden.has("internshipWork") ? [] : verifiedWork,
      badges: hidden.has("badges") ? [] : metrics.badges.filter((b) => b.earned),
      additions: visibleAdditions,
      certificates: certs,
    });
  }),
);
