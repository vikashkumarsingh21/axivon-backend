import { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole } from "../../middleware/auth";
import { hashPassword } from "../../lib/auth/password";
import { signSession } from "../../lib/auth/session";

export const clientRouter = Router();

// ─── 1. ACTIVATION (POST /api/v1/client/auth/activate) ──────────────────────
// Public activation endpoint for newly invited clients
const activationSchema = z.object({
  token: z.string().min(10, "Activation token is required").max(256),
  newPassword: z.string().min(8, "Password must be at least 8 characters long").max(128, "Password is too long"),
});

clientRouter.post(
  "/auth/activate",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = activationSchema.parse(req.body);
    const { token, newPassword } = parsed;

    const result = await db.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: {
          activationToken: token,
          status: "PENDING_ACTIVATION",
        },
      });

      if (!user) {
        throw new ApiError(400, "Invalid or expired activation token.");
      }

      const passwordHash = await hashPassword(newPassword);

      const updatedUser = await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          activationToken: null,
          status: "ACTIVE",
        },
      });

      await tx.crmClient.updateMany({
        where: { ownerId: user.id, status: "ONBOARDING" },
        data: { status: "ACTIVE" },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "CLIENT_ACCOUNT_ACTIVATED",
          resource: "User",
          details: { email: user.email },
        },
      });

      return updatedUser;
    });

    const sessionToken = await signSession({
      userId: result.id,
      role: "CLIENT",
      sessionId: crypto.randomUUID(),
    });

    await db.session.create({ data: { userId: result.id, token: sessionToken, expiresAt: new Date(Date.now() + 7 * 86400000) } });
    const { getSessionCookieOptions } = await import("../../lib/auth/session");
    res.cookie("axivon_session", sessionToken, getSessionCookieOptions(req, 7 * 24 * 60 * 60 * 1000));

    res.status(200).json({
      success: true,
      token: sessionToken,
      message: "Account activated successfully. Welcome to Axivon Technologies Client Portal.",
    });
  })
);

// All subsequent client endpoints require authentication and explicit client/admin role
clientRouter.use(requireAuth);
clientRouter.use(requireRole("CLIENT", "EXECUTIVE", "ADMIN", "FOUNDER", "CO_FOUNDER"));

function verifyClientAccess(req: Request) {
  const user = req.user!;
  const allowed = ["CLIENT", "ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"];
  if (!allowed.includes(user.role)) {
    throw new ApiError(403, "Access denied. Client portal account required.");
  }
  return user;
}

// ─── 2. ME & PROFILE (GET & PATCH /api/v1/client/me) ────────────────────────
clientRouter.get(
  "/me",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);

    const clientUser = await db.user.findUnique({
      where: { id: user.id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        avatarUrl: true,
        address: true,
        status: true,
      },
    });

    if (!clientUser) throw new ApiError(404, "User account not found.");
    res.status(200).json({ success: true, data: clientUser });
  })
);

clientRouter.patch(
  "/me",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const { phone, address } = req.body || {};

    const updated = await db.user.update({
      where: { id: user.id },
      data: {
        ...(phone !== undefined ? { phone: typeof phone === "string" ? phone.trim() : null } : {}),
        ...(address !== undefined ? { address: typeof address === "string" ? address.trim() : null } : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        avatarUrl: true,
        address: true,
        status: true,
      },
    });

    res.status(200).json({ success: true, data: updated });
  })
);

// ─── 2B. CLIENT DASHBOARD SUMMARY (GET /api/v1/client/dashboard) ────────────
clientRouter.get(
  "/dashboard",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const isStaff = ["ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"].includes(user.role);

    const directProject = await db.project.findFirst({
      where: isStaff
        ? {}
        : {
            OR: [
              { clientUserId: user.id },
              { client: { userId: user.id } },
              { client: { email: user.email } },
            ],
          },
      orderBy: { updatedAt: "desc" },
      include: {
        contracts: { orderBy: { createdAt: "desc" }, take: 1 },
        paymentRequests: {
          orderBy: { createdAt: "desc" },
          include: { invoice: true },
        },
      },
    });

    if (!directProject) {
      return res.status(200).json({
        success: true,
        data: {
          activeProject: null,
          contract: null,
          billing: { totalCost: 0, paidAmount: 0, remainingBalance: 0, currency: "INR" },
          latestInvoice: null,
          pendingPayment: null,
        },
      });
    }

    const latestContract = directProject.contracts[0] || null;
    const pendingPayment = directProject.paymentRequests.find((pr) => pr.status === "PENDING") || null;
    const latestPaidWithInvoice =
      directProject.paymentRequests.find((pr) => pr.status === "PAID" && pr.invoice) || null;

    const totalCost = directProject.quotedAmount || 0;
    const paidAmount = directProject.paidAmount || 0;
    const remainingBalance = Math.max(0, totalCost - paidAmount);

    res.status(200).json({
      success: true,
      data: {
        activeProject: {
          id: directProject.id,
          title: directProject.title,
          status: directProject.status,
          progressPercentage: directProject.progressPercentage,
          dueDate: directProject.dueDate,
        },
        contract: latestContract
          ? {
              id: latestContract.id,
              status: latestContract.status,
              pdfUrl: `/api/v1/vault/contracts/${latestContract.id}/pdf`,
              signedAt: latestContract.signedAt,
              totalCost: latestContract.totalCost,
              advanceAmount: latestContract.advanceAmount,
            }
          : null,
        billing: {
          totalCost,
          paidAmount,
          remainingBalance,
          currency: directProject.currency || "INR",
        },
        latestInvoice: latestPaidWithInvoice?.invoice
          ? {
              id: latestPaidWithInvoice.invoice.id,
              invoiceNumber: latestPaidWithInvoice.invoice.invoiceNumber,
              pdfUrl: `/api/v1/vault/invoices/${latestPaidWithInvoice.invoice.id}/pdf`,
              issuedAt: latestPaidWithInvoice.invoice.issuedAt,
              amount: latestPaidWithInvoice.amount,
            }
          : null,
        pendingPayment: pendingPayment
          ? {
              id: pendingPayment.id,
              label: pendingPayment.label,
              amount: pendingPayment.amount,
              currency: pendingPayment.currency,
              token: pendingPayment.token,
              payUrl: `/pay/${pendingPayment.token}`,
            }
          : null,
      },
    });
  })
);

// ─── 3. PROJECTS (GET /api/v1/client/projects & /:id) ───────────────────────
clientRouter.get(
  "/projects",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const isStaff = ["ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"].includes(user.role);

    const partnerProjects = await db.partnerProject.findMany({
      where: isStaff ? {} : { clientUserId: user.id },
      select: {
        id: true,
        projectCode: true,
        projectName: true,
        status: true,
        progressPercentage: true,
        expectedDeliveryDate: true,
        requiredService: true,
        companyName: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const directProjects = await db.project.findMany({
      where: isStaff
        ? {}
        : {
            OR: [
              { clientUserId: user.id },
              { client: { userId: user.id } },
              { client: { email: user.email } },
            ],
          },
      select: {
        id: true,
        title: true,
        status: true,
        quotedAmount: true,
        paidAmount: true,
        paymentStatus: true,
        currency: true,
        dueDate: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const enrichedDirectProjects = directProjects.map((p) => ({
      ...p,
      remainingBalance: Math.max(0, (p.quotedAmount || 0) - (p.paidAmount || 0)),
    }));

    res.status(200).json({
      success: true,
      data: {
        partnerProjects,
        directProjects: enrichedDirectProjects,
      },
    });
  })
);

clientRouter.get(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const isStaff = ["ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"].includes(user.role);

    const partnerProject = await db.partnerProject.findFirst({
      where: {
        id: req.params.id,
        ...(isStaff ? {} : { clientUserId: user.id }),
      },
      include: {
        milestones: { where: { isClientVisible: true }, orderBy: { order: "asc" } },
        documents: { where: { isClientVisible: true }, orderBy: { createdAt: "desc" } },
      },
    });

    if (partnerProject) {
      res.status(200).json({ success: true, data: partnerProject, type: "partner" });
      return;
    }

    const directProject = await db.project.findFirst({
      where: {
        id: req.params.id,
        ...(isStaff
          ? {}
          : {
              OR: [
                { clientUserId: user.id },
                { client: { userId: user.id } },
                { client: { email: user.email } },
              ],
            }),
      },
      include: {
        milestones: { where: { isClientVisible: true }, orderBy: { order: "asc" } },
      },
    });

    if (!directProject) {
      throw new ApiError(404, "Project not found or access denied.");
    }

    res.status(200).json({ success: true, data: directProject, type: "direct" });
  })
);

// ─── 4. PROJECT DOCUMENTS (GET /api/v1/client/projects/:id/documents) ────────
clientRouter.get(
  "/projects/:id/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const isStaff = ["ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"].includes(user.role);

    const project = await db.partnerProject.findFirst({
      where: { id: req.params.id, ...(isStaff ? {} : { clientUserId: user.id }) },
    });
    if (!project) throw new ApiError(404, "Project not found or access denied.");

    const documents = await db.partnerDocument.findMany({
      where: {
        partnerProjectId: req.params.id,
        isClientVisible: true,
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, data: documents });
  })
);

clientRouter.get(
  "/projects/:id/documents/:docId/download",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const isStaff = ["ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"].includes(user.role);

    const document = await db.partnerDocument.findFirst({
      where: {
        id: req.params.docId,
        partnerProjectId: req.params.id,
        isClientVisible: true,
        ...(isStaff ? {} : { partnerProject: { clientUserId: user.id } }),
      },
    });

    if (!document) throw new ApiError(404, "Document not found or access denied.");

    res.status(200).json({ success: true, fileUrl: document.fileUrl, title: document.title });
  })
);

// ─── 5. UAT SIGN-OFF (POST /api/v1/client/projects/:id/uat) ─────────────────
clientRouter.post(
  "/projects/:id/uat",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);

    const result = await db.$transaction(async (tx) => {
      const partnerProject = await tx.partnerProject.findUnique({
        where: { id: req.params.id },
      });

      if (partnerProject) {
        if (partnerProject.clientUserId !== user.id) {
          throw new ApiError(403, "You do not have access to this partner project.");
        }

        const updated = await tx.partnerProject.update({
          where: { id: req.params.id },
          data: { qaStatus: "UAT_APPROVED" },
        });

        await tx.auditLog.create({
          data: {
            userId: user.id,
            action: "UAT_APPROVED",
            resource: "PartnerProject",
            details: { projectId: req.params.id, projectCode: partnerProject.projectCode },
          },
        });

        return updated;
      }

      throw new ApiError(404, "Project not found.");
    });

    res.status(200).json({ success: true, message: "UAT approved successfully.", project: result });
  })
);

// ─── 6. AGGREGATED UAT (GET /api/v1/client/uat) ─────────────────────────────
clientRouter.get(
  "/uat",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);

    const partnerProjects = await db.partnerProject.findMany({
      where: { clientUserId: user.id },
      select: {
        id: true,
        projectCode: true,
        projectName: true,
        status: true,
        qaStatus: true,
        progressPercentage: true,
        expectedDeliveryDate: true,
        deliveredAt: true,
        completedAt: true,
        documents: {
          where: { isClientVisible: true, category: "CLIENT_DELIVERABLE" },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    res.status(200).json({ success: true, data: { partnerProjects } });
  })
);

// ─── 7. AGGREGATED DOCUMENTS (GET /api/v1/client/documents) ─────────────────
clientRouter.get(
  "/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const category = req.query.category as string | undefined;

    const partnerDocs = await db.partnerDocument.findMany({
      where: {
        isClientVisible: true,
        partnerProject: { clientUserId: user.id },
        ...(category ? { category } : {}),
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, data: partnerDocs });
  })
);

// ─── 8. INVOICES & PAYMENTS (GET /api/v1/client/invoices) ───────────────────
clientRouter.get(
  "/invoices",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);

    const payments = await db.partnerPayment.findMany({
      where: {
        partnerProject: { clientUserId: user.id },
      },
      include: {
        partnerProject: {
          select: {
            id: true,
            projectCode: true,
            projectName: true,
            companyName: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, data: payments });
  })
);

// ─── 9. COMMERCIAL (GET /api/v1/client/commercial) ──────────────────────────
clientRouter.get(
  "/commercial",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);

    const partnerProjects = await db.partnerProject.findMany({
      where: { clientUserId: user.id },
      include: {
        milestones: { where: { isClientVisible: true }, orderBy: { order: "asc" } },
        paymentRequests: { include: { invoice: true }, orderBy: { createdAt: "desc" } },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, data: { partnerProjects } });
  })
);

// ─── 10. NOTIFICATIONS (GET & PATCH /api/v1/client/notifications) ───────────
clientRouter.get(
  "/notifications",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "20"), 10)));

    const notifications = await db.notification.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    res.status(200).json({ success: true, data: notifications });
  })
);

clientRouter.patch(
  "/notifications/:id/read",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);

    await db.notification.updateMany({
      where: { id: req.params.id, userId: user.id },
      data: { isRead: true },
    });

    res.status(200).json({ success: true, message: "Notification marked as read." });
  })
);

// ─── 11. SUPPORT (GET & POST /api/v1/client/support) ────────────────────────
clientRouter.get(
  "/support",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);

    const issues = await db.qaIssue.findMany({
      where: {
        OR: [
          { reporterId: user.id },
          { partnerProject: { clientUserId: user.id } },
        ],
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, data: issues });
  })
);

clientRouter.post(
  "/support",
  asyncHandler(async (req: Request, res: Response) => {
    const user = verifyClientAccess(req);
    const body = req.body || {};
    const title = body.title || body.subject;
    const description = body.description || body.message;
    const partnerProjectId = body.partnerProjectId || body.projectId || null;
    const severity = body.severity || body.priority || "MEDIUM";

    if (!title?.trim() || !description?.trim()) {
      throw new ApiError(400, "Title and description are required.");
    }

    const issue = await db.qaIssue.create({
      data: {
        title: String(title).trim(),
        description: String(description).trim(),
        reporterId: user.id,
        partnerProjectId: partnerProjectId || null,
        severity: String(severity).toUpperCase(),
        status: "OPEN",
      },
    });

    res.status(201).json({ success: true, data: issue });
  })
);
