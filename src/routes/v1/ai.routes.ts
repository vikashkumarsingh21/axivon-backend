import { Router, Request, Response } from "express";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { getAuthenticatedSession } from "../../lib/auth/session";
import { isRateLimited } from "../../lib/rate-limit";
import { sanitizeUserInput } from "../../lib/chatbot/ai-engine";
import { runCompanyAIWorker } from "../../lib/ai/ai-worker";
import { resolvePortalContext } from "../../lib/portal-ai/portal-context";
import { processPortalAIChat } from "../../lib/portal-ai/assistant-engine";

export const aiRouter = Router();
export const portalAiRouter = Router();

// ─── 1. PUBLIC & AUTHENTICATED AI CHAT (POST /api/v1/ai/chat) ───────────────
aiRouter.post(
  "/chat",
  asyncHandler(async (req: Request, res: Response) => {
    const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() || req.ip || "127.0.0.1";
    const userAgent = (req.headers["user-agent"] as string) || "unknown";

    let authenticatedSession: {
      userId: string;
      role: string;
      name?: string;
      email?: string;
    } | null = null;

    try {
      const session = await getAuthenticatedSession(req);
      if (session && session.userId) {
        const user = await db.user.findUnique({
          where: { id: session.userId },
          select: { name: true, email: true },
        });

        authenticatedSession = {
          userId: session.userId,
          role: session.role || "GUEST",
          name: user?.name || undefined,
          email: user?.email || undefined,
        };
      }
    } catch {
      authenticatedSession = null;
    }

    const rateLimitKey = authenticatedSession?.userId
      ? `ai_worker:user:${authenticatedSession.userId}`
      : `ai_worker:ip:${ip}`;

    const rateCheck = isRateLimited(rateLimitKey, {
      windowMs: 15 * 60 * 1000,
      maxRequests: 40,
    });

    if (rateCheck.limited) {
      throw new ApiError(429, "Rate limit exceeded. Please wait a moment before sending more queries.");
    }

    const body = req.body || {};
    const rawMessage = typeof body.message === "string" ? body.message : "";
    const conversationHistory = Array.isArray(body.history) ? body.history : [];
    const clientSessionId =
      typeof body.sessionId === "string"
        ? body.sessionId
        : typeof body.conversationId === "string"
        ? body.conversationId
        : undefined;

    const sanitized = sanitizeUserInput(rawMessage);
    if (!sanitized.safe || sanitized.sanitized.length < 2) {
      throw new ApiError(400, "Message is too short or contains unsafe content.");
    }

    const result = await runCompanyAIWorker({
      message: sanitized.sanitized,
      history: conversationHistory,
      conversationId: clientSessionId,
      session: authenticatedSession,
      ipAddress: ip,
      userAgent,
    });

    res.status(200).json({
      success: true,
      ...result,
      data: result,
    });
  })
);

// ─── 1b. PUBLIC AI FEEDBACK (POST /api/v1/ai/feedback) ───────────────────────
aiRouter.post(
  "/feedback",
  asyncHandler(async (req: Request, res: Response) => {
    const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() || req.ip || "127.0.0.1";
    const rateCheck = isRateLimited(`ai_feedback:${ip}`, {
      windowMs: 15 * 60 * 1000,
      maxRequests: 30,
    });
    if (rateCheck.limited) {
      throw new ApiError(429, "Too many feedback submissions. Please try again later.");
    }

    const body = req.body || {};
    const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
    const rating = body.rating === "HELPFUL" || body.rating === "NOT_HELPFUL" ? body.rating : "";
    const messageContent = typeof body.messageContent === "string" ? body.messageContent.slice(0, 500) : null;
    const comment = typeof body.comment === "string" ? body.comment.slice(0, 500) : null;

    if (!conversationId || !rating) {
      throw new ApiError(400, "conversationId and valid rating are required.");
    }

    await db.chatFeedback.create({
      data: {
        conversationId,
        rating,
        comment,
        messageContent,
      },
    });

    res.status(201).json({ success: true, message: "Thank you for your feedback." });
  })
);

// ─── 2. PORTAL AI COPILOT CHAT (POST /api/v1/portal-ai/chat) ────────────────
portalAiRouter.post(
  "/chat",
  asyncHandler(async (req: Request, res: Response) => {
    const session = await getAuthenticatedSession(req);
    const userId = session.userId;

    const rateCheck = isRateLimited(`portal_ai:${userId}`, {
      windowMs: 15 * 60 * 1000,
      maxRequests: 60,
    });
    if (rateCheck.limited) {
      throw new ApiError(429, "Rate limit reached. Please wait a moment before sending more queries.");
    }

    const ctx = await resolvePortalContext(userId);
    if (!ctx) {
      throw new ApiError(403, "Forbidden: Account inactive or invalid.");
    }

    const body = req.body || {};
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
      throw new ApiError(400, "Message parameter is required.");
    }

    const history = Array.isArray(body.history) ? body.history : [];
    const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || "127.0.0.1";

    const response = await processPortalAIChat(message, ctx, history, ip);

    res.status(200).json({
      success: true,
      data: response,
    });
  })
);

// ─── 3. PORTAL AI CONFIG (GET /api/v1/portal-ai/config) ──────────────────────
const ROLE_CONFIGS: Record<string, any> = {
  FOUNDER: {
    portalName: "Executive Governance",
    botName: "Executive Copilot",
    tagline: "Strategic Intelligence & Governance Assistant",
    accentColor: "gold",
    welcomeMessage: "Good day. I am your Executive Copilot. I can synthesize CRM pipelines, delivery milestones, workforce metrics, and pending approvals across Axivon Technologies.",
    suggestedQuestions: [
      { label: "Executive Summary", prompt: "Summarize platform business overview" },
      { label: "Lead Pipeline", prompt: "Show current lead pipeline summary" },
      { label: "Project Health", prompt: "Which projects have overdue milestones?" },
      { label: "Pending Approvals", prompt: "Show pending leave approvals" },
    ],
    enabledTools: ["get_executive_overview", "get_lead_pipeline_summary", "get_project_health_summary", "get_pending_leave_approvals", "search_published_knowledge"],
  },
  CO_FOUNDER: {
    portalName: "Executive Governance",
    botName: "Executive Copilot",
    tagline: "Operations & Delivery Intelligence Copilot",
    accentColor: "gold",
    welcomeMessage: "Welcome. I am your Executive Copilot. How can I assist with delivery tracking, operations, or pipeline reviews today?",
    suggestedQuestions: [
      { label: "Executive Summary", prompt: "Summarize platform business overview" },
      { label: "Project Delivery", prompt: "Which projects have overdue milestones?" },
      { label: "CRM Pipeline", prompt: "Show current lead pipeline summary" },
    ],
    enabledTools: ["get_executive_overview", "get_lead_pipeline_summary", "get_project_health_summary", "get_pending_leave_approvals", "search_published_knowledge"],
  },
  ADMIN: {
    portalName: "Control Center",
    botName: "Admin Assistant",
    tagline: "Operations & Workforce Workflow Copilot",
    accentColor: "emerald",
    welcomeMessage: "Hello Administrator. I can help you monitor team leaves, inspect lead queues, draft CMS articles, and look up company documentation.",
    suggestedQuestions: [
      { label: "Pending Leaves", prompt: "Show employee leave requests awaiting approval" },
      { label: "CRM Pipeline", prompt: "Summarize current lead pipeline" },
      { label: "Project Health", prompt: "Which projects have overdue milestones?" },
      { label: "Draft Service", prompt: "Draft a new service entry for Cloud Infrastructure" },
    ],
    enabledTools: ["get_pending_leave_approvals", "get_lead_pipeline_summary", "get_project_health_summary", "draft_cms_content", "search_published_knowledge"],
  },
  EMPLOYEE: {
    portalName: "Workforce Workspace",
    botName: "Workplace Assistant",
    tagline: "Personal Tasks & Productivity Copilot",
    accentColor: "emerald",
    welcomeMessage: "Hi! I am your Workplace Assistant. I can help you check your assigned tasks, review holiday schedules, and calculate leave requests.",
    suggestedQuestions: [
      { label: "My Tasks", prompt: "What are my assigned tasks?" },
      { label: "Leave & Holidays", prompt: "Show my leave balance and upcoming holidays" },
      { label: "Company Handbook", prompt: "What are the core engineering standards?" },
    ],
    enabledTools: ["get_my_assigned_tasks", "get_my_leaves_and_holidays", "draft_leave_request", "search_published_knowledge"],
  },
  CLIENT: {
    portalName: "Client Portal",
    botName: "Project Copilot",
    tagline: "Milestone & Deliverable Assistant",
    accentColor: "emerald",
    welcomeMessage: "Welcome. I am your dedicated Project Copilot. I can provide real-time updates on your deliverables, milestone deadlines, and answer questions about Axivon services.",
    suggestedQuestions: [
      { label: "My Projects", prompt: "Summarize my active project status" },
      { label: "Milestones", prompt: "What milestones are upcoming for my project?" },
      { label: "Support Inquiry", prompt: "How do I request a technical consultation?" },
    ],
    enabledTools: ["get_my_client_projects", "draft_support_inquiry", "search_published_knowledge"],
  },
  BROKER: {
    portalName: "Partner Portal",
    botName: "Partner Copilot",
    tagline: "Deal Pipeline & Referral Assistant",
    accentColor: "emerald",
    welcomeMessage: "Welcome Partner! I can help you track your registered deals, review commission statements, and access your unique referral link.",
    suggestedQuestions: [
      { label: "My Deals", prompt: "Show my active referred leads" },
      { label: "Commission Balance", prompt: "What is my commission status and referral code?" },
      { label: "Partner Terms", prompt: "What are the partner commission tiers?" },
    ],
    enabledTools: ["get_my_broker_leads", "get_my_commission_summary", "draft_support_inquiry", "search_published_knowledge"],
  },
};

portalAiRouter.get(
  "/config",
  asyncHandler(async (req: Request, res: Response) => {
    const session = await getAuthenticatedSession(req);
    const ctx = await resolvePortalContext(session.userId);
    if (!ctx) {
      throw new ApiError(403, "Forbidden: Account inactive.");
    }
    const role = ctx.role;
    const userName = ctx.name;

    const roleConfig = ROLE_CONFIGS[role] || ROLE_CONFIGS.EMPLOYEE;
    const payload = {
      role,
      userName,
      ...roleConfig,
    };

    res.status(200).json({
      success: true,
      data: payload,
      config: payload,
    });
  })
);
