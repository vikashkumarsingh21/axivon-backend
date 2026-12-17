import { Router } from "express";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, blockCompletedInternWrites } from "../../middleware/auth";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import { proposeWorkflowFromNaturalLanguage } from "@/lib/workflow-engine/ai-workflow-creator";
import { ApprovalService } from "@/lib/workflow-engine/approval-service";
import { db } from "@/lib/db";
import { z } from "zod";
import {
  BUSINESS_TEMPLATES,
  installTemplate,
} from "@/lib/workflow-engine/templates";
import { WorkflowOrchestrator } from "@/lib/workflow-engine/orchestrator";

import { PersistentScheduler } from "@/lib/workflow-engine/scheduler";
import { runWithScheduledIdempotency } from "@/lib/jobs/scheduled-lock";
export const automationsRouter = Router();
automationsRouter.use(requireAuth, blockCompletedInternWrites);

automationsRouter.post(
  "/scheduler/tick",
  asyncHandler(async (req, res) => {
    await requirePermission(req.user!.id, "automation.manage");
    const batchSize = z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .parse(req.query.batchSize ?? 10);
    const run = await runWithScheduledIdempotency(
      "automation-scheduler-tick",
      "automation_scheduler",
      () => PersistentScheduler.processDueJobs(batchSize),
    );
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      ...(run.executed
        ? { summary: run.result }
        : { skipped: true, reason: run.reason }),
    });
  }),
);

automationsRouter.post(
  "/ai-propose",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const body = req.body;
    const { prompt } = body;

    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      throw new ApiError(
        400,
        "A natural-language prompt is required to propose a workflow.",
      );
    }

    const result = await proposeWorkflowFromNaturalLanguage(
      prompt.trim(),
      "ADMIN",
    );

    if (!result.success) {
      return res.status(422).json({
        success: false,
        error:
          result.error || "Unable to generate workflow proposal from prompt.",
      });
    }

    return res.json({
      success: true,
      proposal: result.proposal,
    });
  }),
);

automationsRouter.get(
  "/approvals",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.view");

    const { searchParams } = new URL(req.url, "http://localhost");
    const status = searchParams.get("status") || undefined;
    const take = Math.min(parseInt(searchParams.get("take") || "50", 10), 100);
    const skip = parseInt(searchParams.get("skip") || "0", 10);

    const { items, total } = await ApprovalService.listApprovals({
      status,
      take,
      skip,
    });

    return res.json({
      success: true,
      approvals: items,
      total,
    });
  }),
);

automationsRouter.post(
  "/approvals",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const body = req.body;
    const { approvalId, decision, reason } = body;

    if (!approvalId || !decision) {
      throw new ApiError(400, "approvalId and decision are required.");
    }

    if (!["APPROVED", "REJECTED"].includes(decision)) {
      throw new ApiError(
        400,
        "Decision must be either 'APPROVED' or 'REJECTED'.",
      );
    }

    const ipAddress = req.ip?.split(",")[0]?.trim() || req.ip || null;

    const result = await ApprovalService.decideApproval({
      approvalId,
      decision,
      decidedById: userId!,
      reason,
      ipAddress,
    });

    return res.json({
      success: true,
      ...result,
    });
  }),
);

automationsRouter.get(
  "/executions",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.view");

    const { searchParams } = new URL(req.url, "http://localhost");
    const automationId = searchParams.get("automationId");
    const status = searchParams.get("status");
    const limit = Math.min(
      parseInt(searchParams.get("limit") || "50", 10),
      100,
    );

    const where: any = {};
    if (automationId) where.automationId = automationId;
    if (status) where.status = status;

    const executions = await db.automationExecution.findMany({
      where,
      include: {
        automation: {
          select: { id: true, name: true, triggerType: true },
        },
      },
      orderBy: { executedAt: "desc" },
      take: limit,
    });

    return res.json({
      success: true,
      executions,
      count: executions.length,
    });
  }),
);

const createAutomationSchema = z.object({
  name: z.string().min(1, "Name is required"),
  triggerType: z.string().min(1, "Trigger type is required"),
  conditions: z.any().optional(),
  actions: z.any().optional(),
  emailTemplateKey: z.string().optional(),
  isActive: z.boolean().optional().default(true),
});

automationsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.view");

    const workflows = await db.automationWorkflow.findMany({
      include: { createdBy: { select: { name: true, email: true } } },
      orderBy: { createdAt: "desc" },
    });
    return res.json({ data: workflows });
  }),
);

automationsRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const body = req.body;
    const parsed = createAutomationSchema.safeParse(body);
    if (!parsed.success) {
      return res
        .status(400)
        .json({
          error: parsed.error.issues[0]?.message || "Validation failed",
        });
    }

    const data = parsed.data;

    const workflow = await db.automationWorkflow.create({
      data: {
        name: data.name,
        triggerType: data.triggerType,
        conditions: data.emailTemplateKey
          ? {
              ...(data.conditions || {}),
              emailTemplateKey: data.emailTemplateKey,
            }
          : data.conditions || {},
        actions: data.actions || ["CREATE_NOTIFICATION"],
        isActive: data.isActive ?? true,
        createdById: userId,
      },
    });

    return res.status(201).json({ data: workflow });
  }),
);

automationsRouter.get(
  "/templates",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.view");

    return res.json({
      success: true,
      templates: BUSINESS_TEMPLATES,
      count: BUSINESS_TEMPLATES.length,
    });
  }),
);

automationsRouter.post(
  "/templates",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const body = req.body;
    const { templateId } = body;

    if (!templateId) {
      throw new ApiError(400, "templateId is required.");
    }

    const result = await installTemplate(templateId, userId || undefined);

    return res.json({
      success: true,
      message: `Template "${templateId}" installed successfully.`,
      workflow: result,
    });
  }),
);

const updateAutomationSchema = z.object({
  name: z.string().min(1).optional(),
  triggerType: z.string().min(1).optional(),
  conditions: z.any().optional(),
  actions: z.any().optional(),
  isActive: z.boolean().optional(),
  emailTemplateKey: z.string().optional(),
});

automationsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.view");

    const { id } = req.params;

    const workflow = await db.automationWorkflow.findUnique({
      where: { id },
      include: {
        createdBy: { select: { id: true, name: true, email: true } },
        executions: {
          orderBy: { executedAt: "desc" },
          take: 20,
        },
      },
    });

    if (!workflow) {
      throw new ApiError(404, "Workflow not found");
    }

    return res.json({ success: true, workflow });
  }),
);

automationsRouter.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const { id } = req.params;
    const body = req.body;
    const parsed = updateAutomationSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        parsed.error.issues[0]?.message || "Validation failed",
      );
    }

    const existing = await db.automationWorkflow.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Workflow not found");
    }

    const {
      name,
      triggerType,
      conditions,
      actions,
      isActive,
      emailTemplateKey,
    } = parsed.data;

    let mergedConditions =
      conditions !== undefined ? conditions : existing.conditions;
    if (emailTemplateKey !== undefined) {
      mergedConditions = {
        ...(typeof mergedConditions === "object" && mergedConditions
          ? mergedConditions
          : {}),
        emailTemplateKey,
      };
    }

    const updated = await db.automationWorkflow.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(triggerType !== undefined && { triggerType }),
        ...(conditions !== undefined || emailTemplateKey !== undefined
          ? { conditions: mergedConditions }
          : {}),
        ...(actions !== undefined && { actions }),
        ...(isActive !== undefined && { isActive }),
      },
    });

    return res.json({ success: true, workflow: updated });
  }),
);

automationsRouter.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const { id } = req.params;

    const existing = await db.automationWorkflow.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Workflow not found");
    }

    await db.automationWorkflow.delete({ where: { id } });

    return res.json({
      success: true,
      message: "Workflow deleted successfully",
    });
  }),
);

automationsRouter.post(
  "/:id/run",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const { id } = req.params;

    const workflow = await db.automationWorkflow.findUnique({
      where: { id },
    });

    if (!workflow) {
      throw new ApiError(404, "Workflow not found");
    }

    const body = req.body;
    const isDryRun = !!body.isDryRun;
    const payload = body.payload || {
      entityId: "manual_run",
      timestamp: new Date().toISOString(),
    };

    const result = await WorkflowOrchestrator.executeWorkflow(
      workflow.id,
      workflow.triggerType || "MANUAL_TRIGGER",
      payload,
      {
        actorId: userId || "admin",
        actorRole: "ADMIN",
        isDryRun,
      },
    );

    return res.json({
      success: result.status !== "FAILED",
      result,
      isDryRun,
    });
  }),
);

automationsRouter.post(
  "/executions/:id/retry",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "automation.manage");

    const { id } = req.params;

    const execution = await db.automationExecution.findUnique({
      where: { id },
      include: { automation: true },
    });

    if (!execution) {
      throw new ApiError(404, "Automation execution not found");
    }

    if (!execution.automation) {
      throw new ApiError(
        400,
        "Cannot retry: Associated automation workflow no longer exists",
      );
    }

    // Re-execute workflow with fresh timestamp to bypass hourly dedup key
    const payload = {
      entityId: `retry_${execution.id}`,
      originalExecutionId: execution.id,
      retriedAt: new Date().toISOString(),
      retriedBy: userId,
    };

    const retryResult = await WorkflowOrchestrator.executeWorkflow(
      execution.automationId,
      execution.automation.triggerType || "MANUAL_TRIGGER",
      payload,
      {
        actorId: userId || "admin",
        actorRole: "ADMIN",
        isDryRun: false,
        correlationId: `retry_${execution.id}`,
      },
    );

    return res.json({
      success: retryResult.status !== "FAILED",
      message: `Execution retry dispatched: ${retryResult.status}`,
      retryResult,
    });
  }),
);
