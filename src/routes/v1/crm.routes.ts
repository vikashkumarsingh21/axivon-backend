import { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole } from "../../middleware/auth";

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
    if (source && source !== "ALL") where.source = source;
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
  source: z.string().default("MANUAL"),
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
        source: body.source || "MANUAL",
        status: "NEW",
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
      },
    });

    if (!lead) throw new ApiError(404, "Lead not found");
    res.status(200).json({ success: true, data: lead });
  })
);

crmRouter.patch(
  "/leads/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const lead = await db.lead.update({
      where: { id: req.params.id },
      data: req.body,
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

crmRouter.delete(
  "/leads",
  asyncHandler(async (req: Request, res: Response) => {
    const { ids } = req.body || {};
    if (Array.isArray(ids) && ids.length > 0) {
      await db.lead.deleteMany({ where: { id: { in: ids } } });
    }
    res.status(200).json({ success: true, message: "Leads deleted successfully" });
  })
);

// ─── 3. OPPORTUNITIES (PIPELINE) ─────────────────────────────────────────────
crmRouter.get(
  "/opportunities",
  asyncHandler(async (req: Request, res: Response) => {
    const { search, stage } = req.query as Record<string, string | undefined>;
    const where: any = {};
    if (stage && stage !== "ALL") where.stage = stage;
    if (search?.trim()) {
      where.title = { contains: search.trim(), mode: "insensitive" };
    }

    const opportunities = await db.opportunity.findMany({
      where,
      orderBy: { createdAt: "desc" },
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
      data: { stage },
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
    const proposal = await db.proposal.update({
      where: { id: req.params.id },
      data: { status: "SENT", sentAt: new Date() },
    });
    res.status(200).json({ success: true, data: proposal, message: "Proposal marked as Sent" });
  })
);

// ─── 5. FOLLOW-UPS ───────────────────────────────────────────────────────────
crmRouter.get(
  "/follow-ups",
  asyncHandler(async (_req: Request, res: Response) => {
    const followUps = await db.followUp.findMany({
      orderBy: { dueAt: "asc" },
      include: {
        lead: { select: { id: true, name: true, companyName: true, phone: true, email: true } },
      },
    });
    res.status(200).json({ success: true, data: followUps });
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

// ─── 6. CLIENTS ALIAS UNDER CRM ──────────────────────────────────────────────
crmRouter.get(
  "/clients",
  asyncHandler(async (_req: Request, res: Response) => {
    const clients = await db.client.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, data: clients });
  })
);
