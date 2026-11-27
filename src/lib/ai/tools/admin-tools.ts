import { db } from "@/lib/db";
import { AIToolDefinition, AIToolResult, AIWorkerContext } from "@/lib/ai/types";

export const getCompanyPulseTool: AIToolDefinition = {
  name: "get_company_pulse",
  description:
    "Provides real-time company operational vitals for Admin & Leadership: new leads today, employee attendance today, pending work reports, pending leave requests, and pending payment requests.",
  parameters: {
    type: "OBJECT",
    properties: {
      date: {
        type: "string",
        description: "Optional ISO date string (YYYY-MM-DD). Defaults to today.",
      },
    },
  },
  roles: ["ADMIN", "FOUNDER", "CO_FOUNDER"],
  isMutating: false,
  execute: async (params: { date?: string }, ctx: AIWorkerContext): Promise<AIToolResult> => {
    if (!["ADMIN", "FOUNDER", "CO_FOUNDER"].includes(ctx.role)) {
      return {
        success: false,
        error: "Unauthorized: Executive leadership access required.",
      };
    }

    try {
      const today = params?.date ? new Date(params.date) : new Date();
      today.setHours(0, 0, 0, 0);

      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      const [
        todayLeadsCount,
        employeesPresentToday,
        pendingReportsCount,
        pendingLeaveCount,
        pendingPaymentRequestsCount,
      ] = await Promise.all([
        db.lead.count({
          where: {
            createdAt: {
              gte: today,
              lt: tomorrow,
            },
          },
        }),
        db.attendance.count({
          where: {
            date: today,
            status: { in: ["PRESENT", "HALF_DAY", "WORK_FROM_HOME"] },
          },
        }),
        db.workReport.count({
          where: {
            status: "SUBMITTED",
          },
        }),
        db.leaveRequest.count({
          where: {
            status: "PENDING",
          },
        }),
        db.paymentRequest.count({
          where: {
            status: "PENDING",
          },
        }),
      ]);

      const lines = [
        "### 🏢 Axivon Technologies — Executive Pulse",
        `**Date:** ${today.toISOString().split("T")[0]}`,
        "",
        `* 📥 **New Inbound Leads Today:** **${todayLeadsCount}**`,
        `* 👥 **Employees Present / Active Today:** **${employeesPresentToday}**`,
        `* 📝 **Work Reports Awaiting Review:** **${pendingReportsCount}**`,
        `* 🌴 **Pending Leave Requests:** **${pendingLeaveCount}**`,
        `* 💳 **Pending Client Payment Requests:** **${pendingPaymentRequestsCount}**`,
      ];

      return {
        success: true,
        message: lines.join("\n"),
        data: {
          todayLeadsCount,
          employeesPresentToday,
          pendingReportsCount,
          pendingLeaveCount,
          pendingPaymentRequestsCount,
          date: today.toISOString().split("T")[0],
        },
        actionCard: {
          type: "COMPANY_PULSE",
          todayLeadsCount,
          employeesPresentToday,
          pendingReportsCount,
          pendingLeaveCount,
          pendingPaymentRequestsCount,
          date: today.toISOString().split("T")[0],
          timestamp: new Date().toISOString(),
        },
      };
    } catch (error: any) {
      console.error("[getCompanyPulseTool] Error:", error);
      return {
        success: false,
        error: "Failed to gather company pulse vitals. Please check database connectivity.",
      };
    }
  },
};

export const searchCrmTool: AIToolDefinition = {
  name: "search_crm",
  description:
    "Searches across CRM Leads, Clients, and Projects by keyword (name, email, code, phone, company, or title) with direct admin links.",
  parameters: {
    type: "OBJECT",
    properties: {
      query: {
        type: "string",
        description: "The search query (name, email, phone, company name, or lead/project identifier).",
      },
      limit: {
        type: "number",
        description: "Maximum results per category. Defaults to 5.",
      },
    },
    required: ["query"],
  },
  roles: ["ADMIN", "FOUNDER", "CO_FOUNDER"],
  isMutating: false,
  execute: async (params: { query: string; limit?: number }, ctx: AIWorkerContext): Promise<AIToolResult> => {
    if (!["ADMIN", "FOUNDER", "CO_FOUNDER"].includes(ctx.role)) {
      return {
        success: false,
        error: "Unauthorized: Executive leadership access required.",
      };
    }

    const query = params?.query?.trim();
    if (!query) {
      return {
        success: false,
        error: "Please provide a search keyword or identifier.",
      };
    }

    const limit = Math.min(Math.max(params.limit || 5, 1), 20);

    try {
      const [leads, clients, projects] = await Promise.all([
        db.lead.findMany({
          where: {
            OR: [
              { name: { contains: query, mode: "insensitive" } },
              { email: { contains: query, mode: "insensitive" } },
              { leadCode: { contains: query, mode: "insensitive" } },
              { phone: { contains: query, mode: "insensitive" } },
              { companyName: { contains: query, mode: "insensitive" } },
            ],
          },
          take: limit,
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            leadCode: true,
            name: true,
            email: true,
            phone: true,
            companyName: true,
            status: true,
          },
        }),
        db.client.findMany({
          where: {
            OR: [
              { fullName: { contains: query, mode: "insensitive" } },
              { email: { contains: query, mode: "insensitive" } },
              { companyName: { contains: query, mode: "insensitive" } },
              { phone: { contains: query, mode: "insensitive" } },
            ],
          },
          take: limit,
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            fullName: true,
            email: true,
            phone: true,
            companyName: true,
            status: true,
          },
        }),
        db.project.findMany({
          where: {
            OR: [
              { title: { contains: query, mode: "insensitive" } },
              { name: { contains: query, mode: "insensitive" } },
              { description: { contains: query, mode: "insensitive" } },
            ],
          },
          take: limit,
          orderBy: { updatedAt: "desc" },
          select: {
            id: true,
            title: true,
            name: true,
            status: true,
            serviceType: true,
            client: {
              select: {
                fullName: true,
                companyName: true,
              },
            },
          },
        }),
      ]);

      const totalFound = leads.length + clients.length + projects.length;
      if (totalFound === 0) {
        return {
          success: true,
          message: `No records found matching "${query}" in Leads, Clients, or Projects.`,
          data: { leads: [], clients: [], projects: [] },
          actionCard: {
            type: "CRM_SEARCH_RESULTS",
            query,
            leads: [],
            clients: [],
            projects: [],
          },
        };
      }

      const lines = [`Found **${totalFound}** matching records for **"${query}"**:`];

      if (leads.length > 0) {
        lines.push("", "### 📥 Inbound Leads");
        leads.forEach((l) => {
          const company = l.companyName ? ` (${l.companyName})` : "";
          lines.push(
            `- **[${l.leadCode}]** [${l.name}${company}](/admin/crm/leads/${l.id}) — *${l.status}* | ${l.email}`
          );
        });
      }

      if (clients.length > 0) {
        lines.push("", "### 👥 Clients");
        clients.forEach((c) => {
          const company = c.companyName ? ` (${c.companyName})` : "";
          lines.push(
            `- [${c.fullName}${company}](/admin/clients/${c.id}) — *${c.status}* | ${c.email}`
          );
        });
      }

      if (projects.length > 0) {
        lines.push("", "### 🚀 Projects");
        projects.forEach((p) => {
          const clientName = p.client?.companyName || p.client?.fullName || "Direct Client";
          lines.push(
            `- [${p.title || p.name}](/admin/projects/${p.id}) — *${p.status}* | Client: ${clientName}`
          );
        });
      }

      return {
        success: true,
        message: lines.join("\n"),
        data: { leads, clients, projects },
        actionCard: {
          type: "CRM_SEARCH_RESULTS",
          query,
          leads: leads.map((l) => ({
            id: l.id,
            code: l.leadCode,
            name: l.name,
            email: l.email,
            link: `/admin/crm/leads/${l.id}`,
            status: l.status,
          })),
          clients: clients.map((c) => ({
            id: c.id,
            name: c.fullName,
            company: c.companyName,
            email: c.email,
            link: `/admin/clients/${c.id}`,
            status: c.status,
          })),
          projects: projects.map((p) => ({
            id: p.id,
            title: p.title || p.name,
            status: p.status,
            link: `/admin/projects/${p.id}`,
          })),
        },
      };
    } catch (error: any) {
      console.error("[searchCrmTool] Error:", error);
      return {
        success: false,
        error: "Failed to search CRM database. Please try again.",
      };
    }
  },
};
