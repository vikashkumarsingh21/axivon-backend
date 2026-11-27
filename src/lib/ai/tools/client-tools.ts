import { db } from "@/lib/db";
import { AIToolDefinition, AIToolResult, AIWorkerContext } from "@/lib/ai/types";

/**
 * Client Tool: get_my_projects
 * Accessible strictly by: CLIENT
 * Scoped strictly to session.userId (zero-trust, IDOR-safe).
 */
export const getMyProjectsTool: AIToolDefinition = {
  name: "get_my_projects",
  description:
    "Retrieve all active projects and milestone progress for the currently authenticated client. Scoped exclusively to the client's own verified account.",
  parameters: {
    type: "OBJECT",
    properties: {
      statusFilter: {
        type: "STRING",
        description: "Optional status filter (e.g., 'IN_PROGRESS', 'COMPLETED', 'ALL').",
      },
    },
  },
  roles: ["CLIENT"],
  isMutating: false,
  execute: async (params: { statusFilter?: string }, ctx: AIWorkerContext): Promise<AIToolResult> => {
    if (!ctx.userId) {
      return { success: false, error: "Unauthorized: Active client authentication required." };
    }

    try {
      const whereClause: any = {
        OR: [
          { clientUserId: ctx.userId },
          { client: { userId: ctx.userId } },
        ],
      };

      if (params.statusFilter && params.statusFilter !== "ALL") {
        whereClause.status = params.statusFilter;
      }

      const projects = await db.project.findMany({
        where: whereClause,
        select: {
          id: true,
          title: true,
          name: true,
          status: true,
          serviceType: true,
          progressPercentage: true,
          startDate: true,
          dueDate: true,
          milestones: {
            where: { isClientVisible: true },
            select: {
              id: true,
              title: true,
              status: true,
              order: true,
              targetDate: true,
              completionDate: true,
            },
            orderBy: { order: "asc" },
          },
        },
        orderBy: { updatedAt: "desc" },
      });

      const formattedProjects = projects.map((p) => ({
        id: p.id,
        title: p.title || p.name || "Software Project",
        status: p.status,
        serviceType: p.serviceType,
        progress: `${p.progressPercentage}%`,
        startDate: p.startDate ? p.startDate.toISOString().split("T")[0] : null,
        targetDelivery: p.dueDate ? p.dueDate.toISOString().split("T")[0] : "Scheduled in sprint",
        milestones: p.milestones.map((m) => ({
          order: m.order,
          title: m.title,
          status: m.status,
          targetDate: m.targetDate ? m.targetDate.toISOString().split("T")[0] : null,
        })),
      }));

      const lines = [
        `### 🚀 Your Active Projects (${formattedProjects.length})`,
        ...formattedProjects.map(
          (p) =>
            `- **${p.title}** (${p.status}) — *Progress: ${p.progress}* | Delivery: ${p.targetDelivery}`
        ),
      ];

      return {
        success: true,
        message: lines.join("\n"),
        data: {
          totalProjects: formattedProjects.length,
          projects: formattedProjects,
        },
        actionCard: {
          type: "PROJECT_LIST",
          count: formattedProjects.length,
          projects: formattedProjects,
        },
      };
    } catch (err: any) {
      console.error("[get_my_projects] Failed to fetch client projects:", err);
      return {
        success: false,
        error: `Failed to retrieve projects: ${err?.message || "Internal database error"}`,
      };
    }
  },
};

/**
 * Client Tool: get_my_documents
 * Accessible strictly by: CLIENT
 * Returns direct signed contract PDFs, invoice PDFs, and pending payment links for session.userId.
 */
export const getMyDocumentsTool: AIToolDefinition = {
  name: "get_my_documents",
  description:
    "Retrieve direct secure links to signed service contracts, issued tax invoices, and pending payment links for the authenticated client.",
  parameters: {
    type: "OBJECT",
    properties: {
      type: {
        type: "STRING",
        description: "Optional filter: 'contracts', 'invoices', 'payments', or 'all'.",
      },
    },
  },
  roles: ["CLIENT"],
  isMutating: false,
  execute: async (params: { type?: string }, ctx: AIWorkerContext): Promise<AIToolResult> => {
    if (!ctx.userId) {
      return { success: false, error: "Unauthorized: Active client authentication required." };
    }

    try {
      // Find client project IDs for strict isolation
      const ownedProjects = await db.project.findMany({
        where: {
          OR: [
            { clientUserId: ctx.userId },
            { client: { userId: ctx.userId } },
          ],
        },
        select: { id: true, title: true },
      });

      const projectIds = ownedProjects.map((p) => p.id);

      const [contracts, paymentRequests] = await Promise.all([
        db.contract.findMany({
          where: {
            projectId: { in: projectIds },
            status: { in: ["SENT", "SIGNED"] },
          },
          select: {
            id: true,
            projectId: true,
            templateUsed: true,
            status: true,
            pdfUrl: true,
            signedPdfUrl: true,
            signedAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        }),
        db.paymentRequest.findMany({
          where: {
            projectId: { in: projectIds },
          },
          select: {
            id: true,
            projectId: true,
            label: true,
            amount: true,
            currency: true,
            status: true,
            expiresAt: true,
            token: true,
            paidAt: true,
            invoice: {
              select: {
                id: true,
                invoiceNumber: true,
                pdfUrl: true,
                issuedAt: true,
              },
            },
          },
          orderBy: { createdAt: "desc" },
        }),
      ]);

      const contractItems = contracts.map((c) => ({
        id: c.id,
        type: "CONTRACT",
        title: c.templateUsed.replace(/_/g, " "),
        status: c.status,
        url: c.signedPdfUrl || c.pdfUrl,
        date: (c.signedAt || c.createdAt).toISOString().split("T")[0],
      }));

      const invoiceItems = paymentRequests
        .filter((p) => p.invoice)
        .map((p) => ({
          id: p.invoice!.id,
          type: "INVOICE",
          title: `Invoice ${p.invoice!.invoiceNumber} (${p.label})`,
          amount: `₹${p.amount.toLocaleString("en-IN")}`,
          url: p.invoice!.pdfUrl,
          date: p.invoice!.issuedAt.toISOString().split("T")[0],
        }));

      const pendingPayments = paymentRequests
        .filter((p) => p.status === "PENDING" && new Date(p.expiresAt) > new Date())
        .map((p) => ({
          id: p.id,
          type: "PAYMENT_REQUEST",
          title: p.label,
          amount: `₹${p.amount.toLocaleString("en-IN")}`,
          status: p.status,
          payUrl: `/pay/${p.token}`,
          expiresAt: p.expiresAt.toISOString().split("T")[0],
        }));

      return {
        success: true,
        data: {
          contracts: contractItems,
          invoices: invoiceItems,
          pendingPayments,
        },
        actionCard: {
          type: "DOCUMENT_LIST",
          items: [...contractItems, ...invoiceItems],
          pendingPayments,
        },
      };
    } catch (err: any) {
      console.error("[get_my_documents] Failed to retrieve client documents:", err);
      return {
        success: false,
        error: `Failed to retrieve documents: ${err?.message || "Internal database error"}`,
      };
    }
  },
};

/**
 * Client Tool: create_support_ticket
 * Accessible strictly by: CLIENT
 * IDOR-Safe: rigorously verifies project ownership before creating QaIssue.
 */
export const createSupportTicketTool: AIToolDefinition = {
  name: "create_support_ticket",
  description:
    "File a formal technical support ticket or QA issue against one of the authenticated client's active projects.",
  parameters: {
    type: "OBJECT",
    properties: {
      projectId: {
        type: "STRING",
        description: "The unique ID of the client project the ticket pertains to.",
      },
      title: {
        type: "STRING",
        description: "Concise summary of the issue, inquiry, or enhancement request.",
      },
      description: {
        type: "STRING",
        description: "Detailed description of steps to reproduce, expected behavior, or query.",
      },
      severity: {
        type: "STRING",
        description: "Severity level: 'LOW', 'MEDIUM', 'HIGH', or 'CRITICAL'. Default is 'MEDIUM'.",
      },
    },
    required: ["projectId", "title", "description"],
  },
  roles: ["CLIENT"],
  isMutating: true,
  execute: async (
    params: {
      projectId: string;
      title: string;
      description: string;
      severity?: string;
    },
    ctx: AIWorkerContext
  ): Promise<AIToolResult> => {
    if (!ctx.userId) {
      return { success: false, error: "Unauthorized: Active client authentication required." };
    }

    const { projectId, title, description, severity } = params;

    if (!projectId || !title?.trim() || !description?.trim()) {
      return { success: false, error: "Project ID, title, and description are required." };
    }

    try {
      // 1. Rigorous IDOR Ownership Verification
      const ownedProject = await db.project.findFirst({
        where: {
          id: projectId,
          OR: [
            { clientUserId: ctx.userId },
            { client: { userId: ctx.userId } },
          ],
        },
        select: { id: true, title: true },
      });

      if (!ownedProject) {
        return {
          success: false,
          error: "Forbidden: You do not have permission to file tickets against this project.",
        };
      }

      // 2. Create QaIssue in database
      const validSeverity = ["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(severity?.toUpperCase() || "")
        ? severity!.toUpperCase()
        : "MEDIUM";

      const ticket = await db.qaIssue.create({
        data: {
          projectId: ownedProject.id,
          title: title.trim(),
          description: description.trim(),
          severity: validSeverity,
          status: "OPEN",
          reporterId: ctx.userId,
        },
      });

      // 3. Notify internal administration
      try {
        if (db?.user?.findMany && db?.notification?.createMany) {
          const admins = await db.user.findMany({
            where: {
              status: "ACTIVE",
              userRoles: {
                some: {
                  role: { name: { in: ["ADMIN", "FOUNDER", "CO_FOUNDER"] } },
                },
              },
            },
            select: { id: true },
          });

          if (admins.length > 0) {
            await db.notification.createMany({
              data: admins.map((a) => ({
                userId: a.id,
                type: "SUPPORT_TICKET",
                title: `Client Support Ticket: ${title.trim()}`,
                message: `Project: ${ownedProject.title} | Severity: ${validSeverity}`,
                link: `/admin/crm/support`,
                priority: validSeverity === "CRITICAL" ? "URGENT" : "HIGH",
              })),
            });
          }
        }
      } catch (notifErr) {
        console.warn("[create_support_ticket] Non-blocking admin notification warning:", notifErr);
      }

      return {
        success: true,
        message: `Support ticket #${ticket.id.slice(-6).toUpperCase()} has been submitted. Our engineering leads have been notified and will address your ticket promptly.`,
        data: {
          ticketId: ticket.id,
          title: ticket.title,
          severity: ticket.severity,
          status: ticket.status,
          project: ownedProject.title,
        },
        actionCard: {
          type: "TICKET_CREATED",
          ticketId: ticket.id,
          title: ticket.title,
          projectId: ownedProject.id,
          projectName: ownedProject.title,
          severity: ticket.severity,
        },
      };
    } catch (err: any) {
      console.error("[create_support_ticket] Failed to create support ticket:", err);
      return {
        success: false,
        error: `Failed to create support ticket: ${err?.message || "Internal database error"}`,
      };
    }
  },
};
