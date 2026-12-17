import { Router, Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { ClientSource, PaymentGateway, ServiceType } from "@prisma/client";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole } from "../../middleware/auth";
import { createPaymentLink } from "../../lib/payments/gateway";
import { documentInclude, projectDetails, projectSnapshot } from "../../lib/contracts/document";
import { deliverContract } from "../../lib/contracts/send";
import { websiteUrl } from "../../config/website-url";
import { dispatchEmailAfterResponse, dispatchEmailWithStatus, getEmailConfig } from "../../lib/email/dispatch";
import { mapToServiceType } from "../../lib/clients/client-service";
import { recordEntityActivity } from "../../lib/activity/audit";

export const crmRouter = Router();

// Protect CRM routes for staff / internal roles
crmRouter.use(requireAuth);
crmRouter.use(requireRole("ADMIN", "FOUNDER", "CO_FOUNDER", "MANAGER", "EMPLOYEE"));

// ─── 1. CRM DASHBOARD SUMMARY ────────────────────────────────────────────────
crmRouter.get(
  "/dashboard/summary",
  asyncHandler(async (_req: Request, res: Response) => {
    const [
      totalLeads,
      uncontactedLeads,
      totalOpportunities,
      wonOpportunities,
      totalProposals,
      pendingFollowUps,
      opportunities,
    ] = await Promise.all([
      db.lead.count(),
      db.lead.count({ where: { status: "NEW" } }),
      db.opportunity.count(),
      db.opportunity.count({ where: { stage: "CLOSED_WON" } }),
      db.proposal.count(),
      db.followUp.count({ where: { status: "PENDING" } }),
      db.opportunity.findMany({ select: { value: true, stage: true } }),
    ]);

    const totalPipelineValue = opportunities
      .filter((o) => o.stage !== "CLOSED_LOST")
      .reduce((sum, o) => sum + (o.value || 0), 0);

    const wonValue = opportunities
      .filter((o) => o.stage === "CLOSED_WON")
      .reduce((sum, o) => sum + (o.value || 0), 0);

    res.status(200).json({
      success: true,
      data: {
        totalLeads,
        uncontactedLeads,
        totalOpportunities,
        wonOpportunities,
        totalProposals,
        pendingFollowUps,
        totalPipelineValue,
        wonValue,
      },
    });
  })
);

// ─── 2. LEADS CRUD & EXPORT ──────────────────────────────────────────────────
crmRouter.get(
  "/leads",
  asyncHandler(async (req: Request, res: Response) => {
    const {
      search,
      status,
      qualification,
      source,
      service,
      industry,
      page = "1",
      limit = "15",
      export: isExport,
    } = req.query as Record<string, string | undefined>;

    const pageNum = Math.max(1, parseInt(page || "1", 10));
    const limitNum = isExport === "csv" ? 5000 : Math.min(100, Math.max(1, parseInt(limit || "15", 10)));
    const skip = (pageNum - 1) * limitNum;

    const where: any = {};

    if (search?.trim()) {
      const q = search.trim();
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { email: { contains: q, mode: "insensitive" } },
        { phone: { contains: q, mode: "insensitive" } },
        { companyName: { contains: q, mode: "insensitive" } },
        { leadCode: { contains: q, mode: "insensitive" } },
      ];
    }

    if (status && status !== "ALL") where.status = status;
    if (qualification && qualification !== "ALL") where.qualificationStatus = qualification;
    if (source && source !== "ALL") {
      if (source === "WEBSITE_FORM" || source === "WEBSITE_CONTACT") {
        where.source = { in: ["WEBSITE_FORM", "WEBSITE_CONTACT"] };
      } else if (source === "BROKER" || source === "PARTNER") {
        where.source = { in: ["BROKER", "PARTNER", "REFERRAL"] };
      } else if (source === "MANUAL_DIRECT" || source === "MANUAL") {
        where.source = { in: ["MANUAL_DIRECT", "MANUAL"] };
      } else {
        where.source = source;
      }
    }
    if (service && service !== "ALL") where.serviceInterest = { contains: service, mode: "insensitive" };
    if (industry && industry !== "ALL") where.industry = { contains: industry, mode: "insensitive" };

    const [leads, total, sourceGroup] = await Promise.all([
      db.lead.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limitNum,
        include: {
          convertedClient: { select: { id: true, companyName: true, contactName: true } },
        },
      }),
      db.lead.count({ where }),
      db.lead.groupBy({
        by: ["source"],
        _count: { id: true },
      }),
    ]);

    const sourceCounts: Record<string, number> = {};
    sourceGroup.forEach((g) => {
      sourceCounts[g.source] = g._count.id;
    });

    if (isExport === "csv") {
      const headers = "Lead Code,Name,Email,Phone,Company,Service,Status,Source,Created At\n";
      const rows = leads
        .map((l) =>
          `"${l.leadCode}","${l.name}","${l.email}","${l.phone || ""}","${l.companyName || ""}","${l.serviceInterest || ""}","${l.status}","${l.source}","${l.createdAt.toISOString()}"`
        )
        .join("\n");
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=leads-export.csv");
      res.status(200).send(headers + rows);
      return;
    }

    res.status(200).json({
      success: true,
      data: leads,
      meta: {
        total,
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(total / limitNum) || 1,
        sourceCounts,
      },
    });
  })
);

const leadCreateSchema = z.object({
  fullName: z.string().min(2).optional(),
  name: z.string().min(2).optional(),
  email: z.string().email(),
  phone: z.string().optional().nullable(),
  companyName: z.string().optional().nullable(),
  serviceInterest: z.string().optional().nullable(),
  industry: z.string().optional().nullable(),
  budget: z.any().optional(),
  timeline: z.string().optional().nullable(),
  message: z.string().optional().nullable(),
  source: z.string().default("MANUAL_DIRECT"),
  brokerProfileId: z.string().optional().nullable(),
});

crmRouter.post(
  "/leads",
  asyncHandler(async (req: Request, res: Response) => {
    const body = leadCreateSchema.parse(req.body);
    const resolvedName = (body.fullName || body.name || "New Lead").trim();

    const count = await db.lead.count();
    const leadCode = `LD-${String(count + 1).padStart(4, "0")}`;

    let parsedBudget: number | null = null;
    if (typeof body.budget === "number") {
      parsedBudget = body.budget;
    } else if (typeof body.budget === "string") {
      const digits = body.budget.replace(/[^0-9]/g, "");
      if (digits) parsedBudget = parseInt(digits, 10);
    }

    const rawSource = (body.source || "MANUAL_DIRECT").trim().toUpperCase();
    const normalizedSource =
      rawSource === "MANUAL"
        ? "MANUAL_DIRECT"
        : rawSource === "WEBSITE_CONTACT"
        ? "WEBSITE_FORM"
        : rawSource === "PARTNER"
        ? "BROKER"
        : rawSource;

    let validBrokerId: string | null = null;
    if (normalizedSource === "BROKER" && body.brokerProfileId) {
      const broker = await db.brokerProfile.findUnique({
        where: { id: body.brokerProfileId },
        select: { id: true },
      });
      if (!broker) {
        throw new ApiError(400, "Selected broker profile was not found.");
      }
      validBrokerId = broker.id;
    }

    const lead = await db.lead.create({
      data: {
        leadCode,
        name: resolvedName,
        email: body.email.trim().toLowerCase(),
        phone: body.phone ? body.phone.trim() : null,
        companyName: body.companyName ? body.companyName.trim() : null,
        serviceInterest: body.serviceInterest || "Custom Software Development",
        industry: body.industry || null,
        budget: parsedBudget,
        timeline: body.timeline || null,
        message: body.message || null,
        source: normalizedSource,
        brokerProfileId: validBrokerId,
        status: "NEW",
      },
      include: {
        brokerProfile: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });

    res.status(201).json({ success: true, data: lead });
  })
);

crmRouter.get(
  "/leads/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const lead = await db.lead.findUnique({
      where: { id: req.params.id },
      include: {
        activities: { orderBy: { createdAt: "desc" } },
        followUps: { orderBy: { dueAt: "desc" } },
        notes: { orderBy: { createdAt: "desc" } },
        meetings: { orderBy: { scheduledAt: "desc" } },
        convertedClient: true,
        brokerProfile: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });

    if (!lead) throw new ApiError(404, "Lead not found");
    res.status(200).json({ success: true, data: lead });
  })
);

const leadPatchSchema = z.object({
  name: z.string().min(2).max(150).optional(),
  email: z.string().email().max(150).optional(),
  phone: z.string().max(40).optional().nullable(),
  whatsapp: z.string().max(40).optional().nullable(),
  companyName: z.string().max(150).optional().nullable(),
  serviceInterest: z.string().max(150).optional().nullable(),
  industry: z.string().max(100).optional().nullable(),
  status: z.enum(["NEW", "CONTACTED", "MEETING", "MEETING_SCHEDULED", "QUALIFIED", "NOT_QUALIFIED", "CONVERTED", "LOST", "NURTURE"]).optional(),
  qualificationStatus: z.enum(["QUALIFIED", "UNQUALIFIED", "IN_PROGRESS"]).optional(),
  budget: z.number().nonnegative().optional().nullable(),
  timeline: z.string().max(150).optional().nullable(),
  businessNeed: z.string().max(3000).optional().nullable(),
  qualificationNotes: z.string().max(3000).optional().nullable(),
  decisionMakerKnown: z.boolean().optional(),
  ownerId: z.string().optional().nullable(),
});

crmRouter.patch(
  "/leads/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = leadPatchSchema.parse(req.body);
    const lead = await db.lead.update({
      where: { id: req.params.id },
      data: parsed,
    });
    res.status(200).json({ success: true, data: lead });
  })
);

crmRouter.delete(
  "/leads/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.lead.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Lead deleted successfully" });
  })
);

const assignLeadSchema = z.object({
  targetUserId: z.string().min(1, "targetUserId is required"),
});

crmRouter.post(
  "/leads/:id/assign",
  asyncHandler(async (req: Request, res: Response) => {
    const { targetUserId } = assignLeadSchema.parse(req.body);
    const existing = await db.lead.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new ApiError(404, "Lead not found");

    const updated = await db.lead.update({
      where: { id: existing.id },
      data: { ownerId: targetUserId },
    });

    await db.leadActivity.create({
      data: {
        leadId: existing.id,
        actorId: req.user?.id || null,
        type: "LEAD_ASSIGNED",
        title: "Lead Owner Assigned",
        notes: `Assigned lead ${existing.leadCode} to user ${targetUserId}`,
      },
    }).catch(() => {});

    void recordEntityActivity({
      actorId: req.user?.id,
      action: "LEAD_ASSIGNED",
      entityType: "LEAD",
      entityId: existing.id,
      summary: `Lead ${existing.leadCode} assigned to team member`,
      metadata: { targetUserId },
    });

    if (db.user?.findUnique) {
      const assignee = await db.user
        .findUnique({
          where: { id: targetUserId },
          select: { email: true, name: true, status: true },
        })
        .catch(() => null);
      if (assignee?.email && assignee.status === "ACTIVE") {
        dispatchEmailAfterResponse({
          to: assignee.email,
          templateKey: "LEAD_ASSIGNED",
          type: "LEAD_ASSIGNED",
          eventKey: `lead_assigned:${existing.id}:${targetUserId}:${Date.now()}`,
          variables: {
            assigneeName: assignee.name,
            clientName: existing.name,
            leadCode: existing.leadCode,
            service: existing.serviceInterest || "Custom Software Development",
            assignedBy: req.user?.name || "Axivon CRM Administration",
            link: `${websiteUrl(req.hostname)}/admin/crm/leads/${existing.id}`,
          },
          metadata: { leadId: existing.id, assigneeId: targetUserId },
        });
      }
    }

    res.status(200).json({ success: true, data: updated, message: "Lead assigned successfully." });
  })
);

const leadNoteSchema = z.object({
  content: z.string().min(1, "Note content is required").max(5000),
  visibility: z.enum(["INTERNAL", "PARTNER_VISIBLE"]).optional().default("INTERNAL"),
});

crmRouter.post(
  "/leads/:id/notes",
  asyncHandler(async (req: Request, res: Response) => {
    const { content, visibility } = leadNoteSchema.parse(req.body);
    const existing = await db.lead.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!existing) throw new ApiError(404, "Lead not found");

    const note = await db.leadNote.create({
      data: {
        leadId: existing.id,
        authorId: req.user!.id,
        content: content.trim(),
        visibility,
      },
    });

    await db.leadActivity.create({
      data: {
        leadId: existing.id,
        actorId: req.user!.id,
        type: "NOTE_ADDED",
        title: `${visibility === "PARTNER_VISIBLE" ? "Partner-Visible" : "Internal"} Note Added`,
        notes: content.trim().slice(0, 300),
      },
    }).catch(() => {});

    res.status(201).json({ success: true, data: note });
  })
);

const qualifyLeadSchema = z.object({
  budget: z.union([z.number(), z.string()]).optional().nullable(),
  timeline: z.string().max(150).optional().nullable(),
  businessNeed: z.string().max(3000).optional().nullable(),
  decisionMakerKnown: z.boolean().optional().default(false),
  qualificationNotes: z.string().max(3000).optional().nullable(),
  qualificationStatus: z.enum(["QUALIFIED", "UNQUALIFIED", "IN_PROGRESS"]).optional().default("QUALIFIED"),
});

crmRouter.post(
  "/leads/:id/qualify",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = qualifyLeadSchema.parse(req.body);
    const existing = await db.lead.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new ApiError(404, "Lead not found");

    const numericBudget =
      parsed.budget !== undefined && parsed.budget !== null && parsed.budget !== ""
        ? Number(parsed.budget)
        : null;

    const updated = await db.lead.update({
      where: { id: existing.id },
      data: {
        budget: Number.isFinite(numericBudget) ? numericBudget : null,
        timeline: parsed.timeline ? parsed.timeline.trim() : null,
        businessNeed: parsed.businessNeed ? parsed.businessNeed.trim() : null,
        decisionMakerKnown: Boolean(parsed.decisionMakerKnown),
        qualificationNotes: parsed.qualificationNotes ? parsed.qualificationNotes.trim() : null,
        qualificationStatus: parsed.qualificationStatus,
        qualifiedAt: parsed.qualificationStatus === "QUALIFIED" ? new Date() : existing.qualifiedAt,
        qualifiedByUserId: parsed.qualificationStatus === "QUALIFIED" ? req.user?.id || null : existing.qualifiedByUserId,
        ...(parsed.qualificationStatus === "QUALIFIED" && existing.status === "NEW"
          ? { status: "QUALIFIED" }
          : {}),
      },
    });

    void recordEntityActivity({
      actorId: req.user?.id,
      action: "LEAD_QUALIFICATION_UPDATED",
      entityType: "LEAD",
      entityId: existing.id,
      summary: `Qualification marked ${parsed.qualificationStatus} for ${existing.leadCode}`,
    });

    res.status(200).json({ success: true, data: updated });
  })
);

const convertLeadSchema = z.object({
  createOpportunity: z.boolean().optional().default(true),
  opportunityValue: z.union([z.number(), z.string()]).optional().nullable(),
  opportunityName: z.string().max(200).optional().nullable(),
});

crmRouter.post(
  "/leads/:id/convert",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = convertLeadSchema.parse(req.body || {});
    const lead = await db.lead.findUnique({ where: { id: req.params.id } });
    if (!lead) throw new ApiError(404, "Lead not found");

    const normalizedEmail = (lead.email || "").trim().toLowerCase();
    const companyName = (lead.companyName || lead.name || "Client Organization").trim();
    const oppValue =
      parsed.opportunityValue !== undefined && parsed.opportunityValue !== null && parsed.opportunityValue !== ""
        ? Number(parsed.opportunityValue)
        : lead.budget || 0;

    const result = await db.$transaction(async (tx) => {
      // 1. Idempotently find or create CrmClient
      let crmClient = lead.convertedClientId
        ? await tx.crmClient.findUnique({ where: { id: lead.convertedClientId } })
        : null;

      if (!crmClient && normalizedEmail) {
        crmClient = await tx.crmClient.findFirst({
          where: { email: { equals: normalizedEmail, mode: "insensitive" } },
        });
      }

      if (!crmClient) {
        const count = await tx.crmClient.count();
        const clientCode = `CL-${String(count + 1).padStart(4, "0")}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
        crmClient = await tx.crmClient.create({
          data: {
            clientCode,
            companyName,
            contactName: lead.name.trim(),
            email: normalizedEmail || `${lead.leadCode.toLowerCase()}@placeholder.axivon.local`,
            phone: lead.phone || null,
            website: lead.website || null,
            industry: lead.industry || null,
            status: "ACTIVE",
            ownerId: lead.ownerId || req.user?.id || null,
          },
        });
      }

      // 2. Idempotently find or create Portal Client + Initial Project
      let portalClient = normalizedEmail
        ? await tx.client.findFirst({
            where: { email: { equals: normalizedEmail, mode: "insensitive" } },
          })
        : null;

      if (!portalClient) {
        const srcUpper = (lead.source || "").toUpperCase();
        const clientSource: ClientSource =
          srcUpper === "BROKER" || srcUpper === "PARTNER"
            ? ClientSource.PARTNER_REFERRAL
            : srcUpper === "MANUAL_DIRECT" || srcUpper === "MANUAL"
              ? ClientSource.MANUAL_ADMIN
              : ClientSource.WEBSITE_FORM;

        portalClient = await tx.client.create({
          data: {
            fullName: lead.name.trim(),
            companyName: lead.companyName || null,
            email: normalizedEmail || `${lead.leadCode.toLowerCase()}@placeholder.axivon.local`,
            phone: lead.phone || "Not Provided",
            source: clientSource,
            status: "ACTIVE",
            createdByUserId: req.user?.id || null,
          },
        });
      }

      let project = lead.convertedDirectProjectId
        ? await tx.project.findUnique({ where: { id: lead.convertedDirectProjectId } })
        : null;

      if (!project) {
        project = await tx.project.create({
          data: {
            clientId: portalClient.id,
            clientUserId: portalClient.userId || null,
            brokerProfileId: lead.brokerProfileId || null,
            title:
              parsed.opportunityName?.trim() ||
              `${lead.serviceInterest || "Software"} Project - ${lead.name}`,
            description: lead.businessNeed || lead.message || null,
            serviceType: mapToServiceType(lead.serviceInterest || "CUSTOM_SOFTWARE"),
            status: "INQUIRY",
            quotedAmount: Number.isFinite(oppValue) ? oppValue : 0,
            currency: "INR",
          },
        });
      }

      // 3. Optional initial Opportunity
      let opportunity = await tx.opportunity.findFirst({
        where: { leadId: lead.id },
      });
      if (parsed.createOpportunity && !opportunity) {
        const oppCode = `OPP-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
        opportunity = await tx.opportunity.create({
          data: {
            opportunityCode: oppCode,
            leadId: lead.id,
            clientId: crmClient.id,
            name: parsed.opportunityName?.trim() || `${companyName} — ${lead.serviceInterest || "Engagement"}`,
            stage: "QUALIFIED",
            value: Number.isFinite(oppValue) ? oppValue : 0,
            ownerId: lead.ownerId || req.user?.id || null,
          },
        });
      }

      // 4. Mark Lead CONVERTED
      const updatedLead = await tx.lead.update({
        where: { id: lead.id },
        data: {
          status: "CONVERTED",
          convertedClientId: crmClient.id,
          convertedDirectProjectId: project.id,
          convertedAt: lead.convertedAt || new Date(),
          convertedByUserId: lead.convertedByUserId || req.user?.id || null,
        },
      });

      await tx.leadActivity.create({
        data: {
          leadId: lead.id,
          clientId: crmClient.id,
          opportunityId: opportunity?.id || null,
          actorId: req.user?.id || null,
          type: "CLIENT_CONVERTED",
          title: "Lead Converted to Client",
          notes: `Converted ${lead.leadCode} to Client ${crmClient.clientCode}`,
        },
      });

      return { lead: updatedLead, client: crmClient, portalClient, project, opportunity };
    });

    await db.auditLog.create({
      data: {
        userId: req.user?.id || null,
        action: "LEAD_CONVERTED_TO_CLIENT",
        resource: "Lead",
        details: {
          leadId: lead.id,
          leadCode: lead.leadCode,
          crmClientId: result.client.id,
          clientCode: result.client.clientCode,
          projectId: result.project.id,
        },
      },
    }).catch(() => {});

    void recordEntityActivity({
      actorId: req.user?.id,
      action: "LEAD_CONVERTED",
      entityType: "LEAD",
      entityId: lead.id,
      summary: `Converted ${lead.leadCode} to Client ${result.client.clientCode}`,
      metadata: { crmClientId: result.client.id, projectId: result.project.id },
    });

    res.status(200).json({
      success: true,
      message: `Lead converted to Client ${result.client.clientCode} successfully.`,
      data: result,
    });
  })
);

crmRouter.delete(
  "/leads",
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body || {};
    const ids = Array.isArray(body.ids) ? body.ids : Array.isArray(body.leadIds) ? body.leadIds : [];
    if (ids.length > 0) {
      await db.lead.deleteMany({ where: { id: { in: ids } } });
    }
    res.status(200).json({ success: true, message: "Leads deleted successfully" });
  })
);

function normalizePipelineStage(stage?: string): string | undefined {
  if (!stage) return undefined;
  const upper = stage.toUpperCase().trim();
  if (upper === "WON") return "CLOSED_WON";
  if (upper === "LOST") return "CLOSED_LOST";
  return upper;
}

// ─── 3. OPPORTUNITIES (PIPELINE) ─────────────────────────────────────────────
crmRouter.get(
  "/opportunities",
  asyncHandler(async (req: Request, res: Response) => {
    const { search, stage } = req.query as Record<string, string | undefined>;
    const where: any = {};
    if (stage && stage !== "ALL") where.stage = normalizePipelineStage(stage);
    if (search?.trim()) {
      where.title = { contains: search.trim(), mode: "insensitive" };
    }

    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "50"), 10) || 50));
    const opportunities = await db.opportunity.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        lead: { select: { id: true, name: true, companyName: true, email: true } },
      },
    });

    const pipelineValue = opportunities
      .filter((o) => o.stage !== "CLOSED_LOST")
      .reduce((sum, o) => sum + (o.value || 0), 0);

    res.status(200).json({
      success: true,
      data: opportunities,
      meta: { total: opportunities.length, pipelineValue },
    });
  })
);

crmRouter.post(
  "/opportunities",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, name, value, stage, leadId, clientId, closeDate, expectedCloseDate } = req.body || {};
    const finalName = name || title;
    if (!finalName) throw new ApiError(400, "Opportunity name is required");

    const count = await db.opportunity.count();
    const opportunityCode = `OPP-${String(count + 1).padStart(4, "0")}`;

    const opp = await db.opportunity.create({
      data: {
        opportunityCode,
        name: String(finalName).trim(),
        value: Number(value) || 0,
        stage: stage || "QUALIFIED",
        leadId: leadId || null,
        clientId: clientId || null,
        expectedCloseDate: expectedCloseDate ? new Date(expectedCloseDate) : closeDate ? new Date(closeDate) : null,
      },
    });

    res.status(201).json({ success: true, data: opp });
  })
);

crmRouter.get(
  "/opportunities/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const opp = await db.opportunity.findUnique({
      where: { id: req.params.id },
      include: { lead: true, client: true },
    });
    if (!opp) throw new ApiError(404, "Opportunity not found");
    res.status(200).json({ success: true, data: opp });
  })
);

crmRouter.patch(
  "/opportunities/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const opp = await db.opportunity.update({
      where: { id: req.params.id },
      data: req.body,
    });
    res.status(200).json({ success: true, data: opp });
  })
);

crmRouter.post(
  "/opportunities/:id/stage",
  asyncHandler(async (req: Request, res: Response) => {
    const { stage } = req.body || {};
    if (!stage) throw new ApiError(400, "Stage is required");

    const opp = await db.opportunity.update({
      where: { id: req.params.id },
      data: { stage: normalizePipelineStage(String(stage)) || String(stage) },
    });
    res.status(200).json({ success: true, data: opp });
  })
);

crmRouter.post(
  "/opportunities/:id/win",
  asyncHandler(async (req: Request, res: Response) => {
    const opp = await db.opportunity.update({
      where: { id: req.params.id },
      data: { stage: "CLOSED_WON" },
    });
    res.status(200).json({ success: true, data: opp, message: "Opportunity marked as Won!" });
  })
);

crmRouter.post(
  "/opportunities/:id/loss",
  asyncHandler(async (req: Request, res: Response) => {
    const opp = await db.opportunity.update({
      where: { id: req.params.id },
      data: { stage: "CLOSED_LOST" },
    });
    res.status(200).json({ success: true, data: opp, message: "Opportunity marked as Lost" });
  })
);

// ─── 4. PROPOSALS ────────────────────────────────────────────────────────────
crmRouter.get(
  "/proposals",
  asyncHandler(async (_req: Request, res: Response) => {
    const proposals = await db.proposal.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        opportunity: {
          select: {
            id: true,
            name: true,
            lead: { select: { id: true, name: true, companyName: true, email: true } },
          },
        },
      },
    });
    res.status(200).json({ success: true, data: proposals });
  })
);

crmRouter.post(
  "/proposals",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, totalAmount, amount, leadId, clientId, opportunityId, validUntil } = req.body || {};
    if (!title) throw new ApiError(400, "Proposal title is required");

    let oppId = opportunityId;
    if (!oppId) {
      const oppCount = await db.opportunity.count();
      const opp = await db.opportunity.create({
        data: {
          opportunityCode: `OPP-PROP-${String(oppCount + 1).padStart(4, "0")}`,
          name: String(title).trim(),
          value: Number(totalAmount || amount) || 0,
          leadId: leadId || null,
          clientId: clientId || null,
        },
      });
      oppId = opp.id;
    }

    const count = await db.proposal.count();
    const proposalNumber = `PROP-${String(count + 1).padStart(4, "0")}`;

    const proposal = await db.proposal.create({
      data: {
        proposalNumber,
        opportunityId: oppId,
        title: String(title).trim(),
        amount: Number(totalAmount || amount) || 0,
        status: "DRAFT",
        validUntil: validUntil ? new Date(validUntil) : null,
      },
    });

    res.status(201).json({ success: true, data: proposal });
  })
);

crmRouter.post(
  "/proposals/:id/send",
  asyncHandler(async (req: Request, res: Response) => {
    const existing = await db.proposal.findUnique({
      where: { id: req.params.id },
      include: {
        opportunity: {
          include: {
            lead: { select: { name: true, email: true } },
            client: { select: { contactName: true, email: true } },
          },
        },
      },
    });
    if (!existing) throw new ApiError(404, "Proposal not found");

    const proposal = await db.proposal.update({
      where: { id: req.params.id },
      data: { status: "SENT", sentAt: new Date() },
    });

    const recipientEmail =
      (typeof req.body?.email === "string" && req.body.email.trim()) ||
      existing.opportunity?.lead?.email ||
      existing.opportunity?.client?.email ||
      null;
    const recipientName =
      existing.opportunity?.lead?.name ||
      existing.opportunity?.client?.contactName ||
      "Valued Client";

    let delivery: { emailSent: boolean; emailProvider: string; emailError: string | null } = {
      emailSent: false,
      emailProvider: "unconfigured",
      emailError: "No recipient email on linked lead or client.",
    };

    if (recipientEmail && !recipientEmail.endsWith(".local")) {
      delivery = await dispatchEmailWithStatus({
        to: recipientEmail,
        templateKey: "PROPOSAL_SENT",
        type: "PROPOSAL_SENT",
        eventKey: `proposal_sent:${proposal.id}`,
        variables: {
          clientName: recipientName,
          name: recipientName,
          proposalNumber: proposal.proposalNumber,
          title: proposal.title,
          amount: Number(proposal.amount || 0).toLocaleString("en-IN"),
          currency: "INR",
          validUntil: proposal.validUntil
            ? new Date(proposal.validUntil).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
            : "Within 14 days",
          link: `${websiteUrl(req.hostname)}/contact`,
        },
        metadata: { proposalId: proposal.id, opportunityId: proposal.opportunityId },
      });
    }

    res.status(200).json({
      success: true,
      emailSent: delivery.emailSent,
      emailProvider: delivery.emailProvider,
      emailError: delivery.emailError,
      data: proposal,
      message: delivery.emailSent
        ? `Proposal ${proposal.proposalNumber} sent to ${recipientEmail}.`
        : "Proposal marked as Sent.",
    });
  })
);

// ─── 5. FOLLOW-UPS ───────────────────────────────────────────────────────────
crmRouter.get(
  "/follow-ups",
  asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "50"), 10) || 50));
    const followUps = await db.followUp.findMany({
      orderBy: { dueAt: "asc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        lead: { select: { id: true, name: true, companyName: true, phone: true, email: true } },
      },
    });
    res.status(200).json({ success: true, data: followUps });
  })
);

const createFollowUpSchema = z.object({
  leadId: z.string().min(1, "leadId is required"),
  dueAt: z.string().min(1, "dueAt is required"),
  type: z.string().max(40).optional().default("CALL"),
  notes: z.string().max(2000).optional().nullable(),
});

crmRouter.post(
  "/follow-ups",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = createFollowUpSchema.parse(req.body);
    const dueDate = new Date(parsed.dueAt);
    if (Number.isNaN(dueDate.getTime())) {
      throw new ApiError(400, "Invalid follow-up date/time.");
    }

    const followUp = await db.followUp.create({
      data: {
        leadId: parsed.leadId,
        assignedToId: req.user!.id,
        dueAt: dueDate,
        type: parsed.type,
        notes: parsed.notes ? parsed.notes.trim() : null,
      },
    });

    await db.leadActivity.create({
      data: {
        leadId: parsed.leadId,
        actorId: req.user!.id,
        type: "FOLLOWUP_CREATED",
        title: `Follow-up Scheduled (${parsed.type})`,
        notes: parsed.notes || undefined,
      },
    }).catch(() => {});

    res.status(201).json({ success: true, data: followUp });
  })
);

crmRouter.post(
  "/follow-ups/:id/complete",
  asyncHandler(async (req: Request, res: Response) => {
    const followUp = await db.followUp.update({
      where: { id: req.params.id },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    res.status(200).json({ success: true, data: followUp, message: "Follow-up marked completed" });
  })
);

// ─── 6. CLIENTS ALIAS & BROKERS LIST UNDER CRM ───────────────────────────────
crmRouter.get(
  "/brokers",
  asyncHandler(async (req: Request, res: Response) => {
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "50"), 10) || 50));
    const brokers = await db.brokerProfile.findMany({
      where: { user: { status: "ACTIVE" } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        userId: true,
        referralCode: true,
        companyName: true,
        user: { select: { id: true, name: true, email: true, status: true } },
      },
    });
    res.status(200).json({
      success: true,
      data: brokers
        .filter((b) => b.user?.status === "ACTIVE")
        .map((b) => ({
          id: b.id,
          userId: b.userId,
          name: b.user?.name || "Partner",
          email: b.user?.email || "",
          referralCode: b.referralCode,
          companyName: b.companyName,
        })),
    });
  })
);

const qualifyAndSendSchema = z.object({
  projectTitle: z.string().trim().min(2).max(200),
  scope: z.string().trim().min(5).max(5000),
  timeline: z.string().trim().min(2).max(200),
  expectedCompletionDate: z.string().optional().nullable(),
  totalCost: z.number().positive(),
  advanceAmount: z.number().positive(),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).default("INR"),
  paymentTerms: z.string().trim().max(5000).optional().nullable(),
  commissionPercent: z.number().min(0).max(50).optional().nullable(),
});

crmRouter.post(
  "/leads/:id/qualify-and-send",
  asyncHandler(async (req: Request, res: Response) => {
    const body = qualifyAndSendSchema.parse(req.body);
    if (body.advanceAmount > body.totalCost) {
      throw new ApiError(400, "Advance payment amount cannot exceed total project cost.");
    }

    const lead = await db.lead.findUnique({
      where: { id: req.params.id },
      include: { brokerProfile: true },
    });
    if (!lead) throw new ApiError(404, "Lead not found.");

    const dueDate = body.expectedCompletionDate
      ? new Date(body.expectedCompletionDate)
      : null;

    if (dueDate && Number.isNaN(dueDate.getTime())) throw new ApiError(400, "Invalid completion date.");

    // 1. Ensure Client record exists
    let client = await db.client.findFirst({
      where: { email: lead.email },
    });
    if (!client) {
      const clientSource =
        lead.source === "BROKER" || lead.source === "PARTNER"
          ? ClientSource.PARTNER_REFERRAL
          : lead.source === "WEBSITE_FORM" || lead.source === "WEBSITE_CONTACT"
          ? ClientSource.WEBSITE_FORM
          : ClientSource.MANUAL_ADMIN;
      client = await db.client.create({
        data: {
          fullName: lead.name,
          email: lead.email,
          phone: lead.phone || "",
          companyName: lead.companyName || undefined,
          source: clientSource,
          createdByUserId: req.user!.id,
        },
      });
    }

    // 2. Create or reuse Project linked to lead
    let project = lead.convertedDirectProjectId
      ? await db.project.findUnique({ where: { id: lead.convertedDirectProjectId } })
      : null;

    if (project && project.clientId !== client.id) throw new ApiError(409, "The lead and project client do not match.");
    if (lead.brokerProfileId && project?.brokerProfileId && lead.brokerProfileId !== project.brokerProfileId) {
      throw new ApiError(409, "The lead and project have different brokers. Check the assignment before sending.");
    }
    if (!project) {
      project = await db.project.create({
        data: {
          clientId: client.id,
          title: body.projectTitle.trim(),
          name: body.projectTitle.trim(),
          description: body.scope.trim(),
          serviceType: mapToServiceType(lead.serviceInterest) as ServiceType,
          status: "CONTRACT_PENDING",
          quotedAmount: body.totalCost,
          paidAmount: 0,
          paymentStatus: "UNPAID",
          currency: body.currency.toUpperCase(),
          dueDate: dueDate && !Number.isNaN(dueDate.getTime()) ? dueDate : null,
          brokerProfileId: lead.brokerProfileId || null,
          commissionPercent:
            lead.brokerProfileId && typeof body.commissionPercent === "number"
              ? body.commissionPercent
              : lead.brokerProfileId
              ? 10
              : null,
        },
      });
    } else {
      project = await db.project.update({
        where: { id: project.id },
        data: {
          title: body.projectTitle.trim(),
          description: body.scope.trim(),
          brokerProfileId: project.brokerProfileId ?? lead.brokerProfileId,
          quotedAmount: body.totalCost,
          currency: body.currency.toUpperCase(),
          dueDate: dueDate && !Number.isNaN(dueDate.getTime()) ? dueDate : project.dueDate,
          ...(typeof body.commissionPercent === "number"
            ? { commissionPercent: body.commissionPercent }
            : {}),
        },
      });
    }

    // 3. Create Broker Commission record if broker-referred
    if (project.brokerProfileId) {
      const rate = project.commissionPercent ?? body.commissionPercent ?? 10;
      const commissionAmount = Math.round((body.totalCost * rate) / 100);
      const existingComm = await db.commission.findFirst({
        where: { projectId: project.id, brokerProfileId: project.brokerProfileId },
      });
      if (!existingComm) {
        await db.commission.create({
          data: {
            projectId: project.id,
            brokerProfileId: project.brokerProfileId,
            projectValue: body.totalCost,
            commissionType: "PERCENTAGE",
            commissionRate: rate,
            percentage: rate,
            commissionAmount,
            amount: commissionAmount,
            currency: body.currency.toUpperCase(),
            status: "ELIGIBLE",
            eligibleAt: new Date(),
          },
        });
      }
    }

    const current = await db.project.findUniqueOrThrow({
      where: { id: project.id }, include: projectDetails,
    });
    if (!current.client || current.clientId !== client.id) throw new ApiError(409, "The lead and project client do not match.");

    // 4. Create Contract record
    const signToken = crypto.randomBytes(16).toString("hex");
    const contractId = crypto.randomUUID();
    const paymentRequestId = crypto.randomUUID();
    const contractPdfUrl = `/api/v1/vault/contracts/${contractId}/pdf`;
    const contract = await db.contract.create({
      data: {
        id: contractId,
        projectId: project.id,
        leadId: lead.id,
        documentData: {
          ...projectSnapshot(current),
          paymentRequestId,
          clientName: lead.name,
          clientEmail: lead.email,
          clientCompany: lead.companyName || current.client.companyName,
          clientPhone: lead.phone || current.client.phone,
          currency: body.currency.toUpperCase(),
          timeline: body.timeline.trim(),
          paymentTerms: body.paymentTerms || "",
        },
        status: "SENT_FOR_SIGNATURE",
        scopeSummary: body.scope.trim(),
        expectedCompletionDate:
          dueDate && !Number.isNaN(dueDate.getTime()) ? dueDate : null,
        totalCost: body.totalCost,
        advanceAmount: body.advanceAmount,
        pdfUrl: contractPdfUrl,
        sentAt: new Date(),
        signerEmail: lead.email,
        signerName: lead.name,
        signToken,
        expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      },
      include: documentInclude,
    });

    // 5. Create Advance PaymentRequest + Razorpay link
    const payToken = `pay_${crypto.randomBytes(12).toString("hex")}`;
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const gatewayResult = await createPaymentLink(
      {
        token: payToken,
        label: "Advance Payment",
        amount: body.advanceAmount,
        currency: body.currency.toUpperCase(),
        expiresAt,
        client: {
          name: lead.name,
          email: lead.email,
          phone: lead.phone,
          company: lead.companyName,
        },
        projectTitle: body.projectTitle.trim(),
      },
      PaymentGateway.RAZORPAY
    );

    const paymentRequest = await db.paymentRequest.create({
      data: {
        id: paymentRequestId,
        projectId: project.id,
        label: "Advance Payment",
        amount: body.advanceAmount,
        currency: body.currency.toUpperCase(),
        status: "PENDING",
        expiresAt,
        gateway: gatewayResult.gateway,
        gatewayLinkId: gatewayResult.gatewayLinkId,
        gatewayLinkUrl: gatewayResult.gatewayLinkUrl,
        token: payToken,
        createdByUserId: req.user!.id,
      },
    });

    // 6. Update Lead status to QUALIFIED
    const updatedLead = await db.lead.update({
      where: { id: lead.id },
      data: {
        status: "QUALIFIED",
        qualificationStatus: "QUALIFIED",
        qualifiedAt: new Date(),
        qualifiedByUserId: req.user!.id,
        budget: body.totalCost,
        advanceAmount: body.advanceAmount,
        timeline: body.timeline.trim(),
        expectedCompletionDate:
          dueDate && !Number.isNaN(dueDate.getTime()) ? dueDate : null,
        businessNeed: body.scope.trim(),
        convertedDirectProjectId: project.id,
      },
    });

    const appUrl = websiteUrl(req.hostname);
    const checkoutUrl = `${appUrl}/pay/${paymentRequest.token}`;
    const emailResult = await deliverContract(contract, appUrl, gatewayResult.gatewayLinkUrl || checkoutUrl)
      .catch(() => ({
        emailSent: false, brokerEmailSent: null, emailProvider: "unavailable",
        emailError: "PDF preparation failed. Retry from the existing client contract.",
      }));

    if ((!emailResult.emailSent || emailResult.brokerEmailSent === false) && contract.sentAt) {
      const { JobRunner } = await import("../../lib/jobs/runner");
      await JobRunner.enqueue("CONTRACT_DELIVERY", {
        id: contract.id, sentAt: contract.sentAt.toISOString(), appUrl,
      }, new Date(Date.now() + 5 * 60_000)).catch(() => {
        console.error("Could not schedule contract delivery retry.");
      });
    }

    void recordEntityActivity({
      actorId: req.user?.id,
      action: "LEAD_QUALIFIED_CONTRACT_SENT",
      entityType: "LEAD",
      entityId: lead.id,
      summary: `Lead ${lead.leadCode} qualified; contract & Razorpay advance link (${body.currency.toUpperCase()} ${body.advanceAmount.toLocaleString("en-IN")}) prepared (emailSent=${emailResult.emailSent})`,
      metadata: {
        projectId: project.id,
        contractId: contract.id,
        totalCost: body.totalCost,
        emailSent: emailResult.emailSent,
        emailProvider: emailResult.emailProvider,
      },
    });
    void recordEntityActivity({
      actorId: req.user?.id,
      action: "CONTRACT_SENT",
      entityType: "PROJECT",
      entityId: project.id,
      summary: `Contract & Razorpay advance link prepared for ${lead.email}`,
      metadata: { contractId: contract.id, advanceAmount: body.advanceAmount },
    });

    const razorpayConfigured = !gatewayResult.isSimulated;
    const publicContractPdfUrl = `${appUrl}/api/v1/public/contracts/${contract.id}/pdf?token=${encodeURIComponent(signToken)}`;
    const razorpayPaymentLink = gatewayResult.gatewayLinkUrl || checkoutUrl;

    res.status(200).json({
      success: true,
      brokerEmailSent: emailResult.brokerEmailSent,
      message: emailResult.emailSent
        ? emailResult.brokerEmailSent === false
          ? "Client agreement emailed. The broker copy could not be delivered."
          : "Lead qualified and agreement PDF emailed with the advance payment link."
        : `Lead qualified and links generated, but email was not sent (${emailResult.emailError || "email provider not configured"}).`,
      emailSent: emailResult.emailSent,
      emailProvider: emailResult.emailProvider,
      emailError: emailResult.emailError,
      razorpayConfigured,
      razorpayPaymentLink,
      contractPdfUrl: publicContractPdfUrl,
      data: {
        lead: updatedLead,
        project,
        contract: { ...contract, project: undefined, partnerProject: undefined, pdfUrl: contractPdfUrl, publicPdfUrl: publicContractPdfUrl },
        paymentRequest: {
          ...paymentRequest,
          checkoutUrl,
          razorpayPaymentLink,
        },
        emailSent: emailResult.emailSent,
        emailProvider: emailResult.emailProvider,
        emailError: emailResult.emailError,
        razorpayConfigured,
      },
    });
  })
);

crmRouter.post(
  "/leads/:id/mark-contract-signed",
  asyncHandler(async (req: Request, res: Response) => {
    const lead = await db.lead.findUnique({ where: { id: req.params.id } });
    if (!lead) throw new ApiError(404, "Lead not found.");

    const contract = await db.contract.findFirst({
      where: {
        OR: [
          { leadId: lead.id },
          ...(lead.convertedDirectProjectId ? [{ projectId: lead.convertedDirectProjectId }] : []),
        ],
      },
      orderBy: { createdAt: "desc" },
    });

    if (!contract) {
      throw new ApiError(404, "No contract found for this lead.");
    }

    const updatedContract = await db.contract.update({
      where: { id: contract.id },
      data: {
        status: "SIGNED_RECEIVED",
        signedAt: new Date(),
      },
    });

    if (contract.projectId) {
      await db.project.update({
        where: { id: contract.projectId },
        data: { status: "CONTRACT_SIGNED" },
      }).catch(() => {});
      void recordEntityActivity({
        actorId: req.user?.id,
        action: "CONTRACT_SIGNED",
        entityType: "PROJECT",
        entityId: contract.projectId,
        summary: `Signed contract copy received for ${lead.name}`,
        metadata: { contractId: contract.id },
      });
    }
    void recordEntityActivity({
      actorId: req.user?.id,
      action: "CONTRACT_SIGNED",
      entityType: "LEAD",
      entityId: lead.id,
      summary: `Signed contract marked received for ${lead.leadCode}`,
      metadata: { contractId: contract.id },
    });

    res.status(200).json({
      success: true,
      message: "Contract marked as SIGNED_RECEIVED (received at info@axivontech.in).",
      data: updatedContract,
    });
  })
);

crmRouter.get(
  "/clients",
  asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "50"), 10) || 50));
    const clients = await db.client.findMany({
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        fullName: true,
        companyName: true,
        email: true,
        phone: true,
        source: true,
        status: true,
        createdAt: true,
      },
    });
    res.status(200).json({ success: true, data: clients });
  })
);
