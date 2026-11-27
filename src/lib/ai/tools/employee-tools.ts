import { db } from "@/lib/db";
import { AIToolDefinition, AIToolResult, AIWorkerContext } from "@/lib/ai/types";

/**
 * Helper to get the canonical start-of-day Date object for @db.Date fields.
 */
function getStartOfToday(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Employee Tool: mark_attendance
 * Accessible by: EMPLOYEE, MANAGER, HR
 * Automatically handles Check-In or Check-Out for session.userId and strictly prevents duplicate check-ins.
 */
export const markAttendanceTool: AIToolDefinition = {
  name: "mark_attendance",
  description:
    "Record daily workplace attendance for the authenticated employee. Automatically performs Check-In (if not yet started today) or Check-Out (if already checked in). Prevents duplicate check-ins.",
  parameters: {
    type: "OBJECT",
    properties: {
      action: {
        type: "STRING",
        description: "Optional explicit action: 'CHECK_IN', 'CHECK_OUT', or 'AUTO'. Default is 'AUTO'.",
      },
      notes: {
        type: "STRING",
        description: "Optional notes for late arrival or specific work context.",
      },
    },
  },
  roles: ["EMPLOYEE", "MANAGER", "HR", "ADMIN", "FOUNDER", "CO_FOUNDER"],
  isMutating: true,
  execute: async (
    params: { action?: string; mode?: string; notes?: string },
    ctx: AIWorkerContext
  ): Promise<AIToolResult> => {
    if (!ctx.userId) {
      return { success: false, error: "Unauthorized: Active employee authentication required." };
    }

    const targetAction = (params.action || params.mode || "AUTO").toUpperCase();

    try {
      const now = new Date();
      const todayDate = getStartOfToday();
      const timeStr = now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

      // Look up existing attendance for today
      const existing = await db.attendance.findUnique({
        where: {
          userId_date: {
            userId: ctx.userId,
            date: todayDate,
          },
        },
      });

      // Case 1: Already checked in and checked out
      if (existing && existing.checkOutAt) {
        return {
          success: true,
          message: `You have already completed today's attendance. Checked in at ${existing.checkInAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} and checked out at ${existing.checkOutAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}. Total: ${existing.netMinutes || existing.grossMinutes || 0} minutes.`,
          data: {
            status: "ALREADY_COMPLETED",
            checkInAt: existing.checkInAt,
            checkOutAt: existing.checkOutAt,
            netMinutes: existing.netMinutes,
          },
          actionCard: {
            type: "ATTENDANCE_MARKED",
            status: "ALREADY_COMPLETED",
            time: timeStr,
            isCheckIn: false,
          },
        };
      }

      // Case 2: Already checked in, perform Check-Out
      if (existing && !existing.checkOutAt) {
        if (targetAction === "CHECK_IN") {
          return {
            success: false,
            error: `Duplicate check-in blocked: You already checked in today at ${existing.checkInAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}.`,
          };
        }

        const grossMinutes = Math.max(1, Math.round((now.getTime() - existing.checkInAt.getTime()) / 60000));
        const netMinutes = Math.max(0, grossMinutes - (existing.breakMinutes || 0));

        const updated = await db.attendance.update({
          where: { id: existing.id },
          data: {
            checkOutAt: now,
            grossMinutes,
            netMinutes,
            completionStatus: netMinutes >= 480 ? "COMPLETE" : "INCOMPLETE",
            notes: params.notes ? `${existing.notes ? existing.notes + " | " : ""}${params.notes.trim()}` : existing.notes,
          },
        });

        return {
          success: true,
          message: `Attendance Check-Out recorded successfully at ${timeStr}. Total time logged: ${Math.floor(grossMinutes / 60)}h ${grossMinutes % 60}m.`,
          data: {
            attendanceId: updated.id,
            status: "CHECKED_OUT",
            checkInAt: updated.checkInAt,
            checkOutAt: updated.checkOutAt,
            grossMinutes,
            netMinutes,
          },
          actionCard: {
            type: "ATTENDANCE_MARKED",
            status: "CHECKED_OUT",
            mode: "CHECK_OUT",
            time: timeStr,
            isCheckIn: false,
            grossMinutes,
          },
        };
      }

      // Case 3: No check-in today, perform Check-In
      if (targetAction === "CHECK_OUT") {
        return {
          success: false,
          error: "Cannot check out: You have not checked in today yet.",
        };
      }

      const created = await db.attendance.create({
        data: {
          userId: ctx.userId,
          date: todayDate,
          checkInAt: now,
          status: "PRESENT",
          completionStatus: "INCOMPLETE",
          notes: params.notes?.trim() || null,
        },
      });

      return {
        success: true,
        message: `Attendance Check-In recorded successfully at ${timeStr}. Have a productive day!`,
        data: {
          attendanceId: created.id,
          status: "CHECKED_IN",
          checkInAt: created.checkInAt,
        },
        actionCard: {
          type: "ATTENDANCE_MARKED",
          status: "CHECKED_IN",
          mode: "CHECK_IN",
          time: timeStr,
          isCheckIn: true,
        },
      };
    } catch (err: any) {
      console.error("[mark_attendance] Attendance mutation error:", err);
      return {
        success: false,
        error: `Failed to record attendance: ${err?.message || "Internal database error"}`,
      };
    }
  },
};

/**
 * Employee Tool: get_my_tasks
 * Accessible by: EMPLOYEE, MANAGER, HR
 * Lists active assigned tasks for session.userId. Strictly ZERO billing or client financial data.
 */
export const getMyTasksTool: AIToolDefinition = {
  name: "get_my_tasks",
  description:
    "Retrieve all active and pending tasks assigned to the authenticated employee, including deadlines, priorities, and linked project milestone names. Protects client financial confidentiality.",
  parameters: {
    type: "OBJECT",
    properties: {
      status: {
        type: "STRING",
        description: "Optional task status filter: 'TODO', 'IN_PROGRESS', 'BLOCKED', or 'ALL'. Default is active tasks.",
      },
    },
  },
  roles: ["EMPLOYEE", "MANAGER", "HR", "ADMIN", "FOUNDER", "CO_FOUNDER"],
  isMutating: false,
  execute: async (params: { status?: string }, ctx: AIWorkerContext): Promise<AIToolResult> => {
    if (!ctx.userId) {
      return { success: false, error: "Unauthorized: Active employee authentication required." };
    }

    try {
      const statusFilter =
        params.status && params.status !== "ALL"
          ? { in: [params.status] }
          : { in: ["TODO", "IN_PROGRESS", "BLOCKED"] };

      const tasks = await db.task.findMany({
        where: {
          userId: ctx.userId,
          status: statusFilter,
        },
        select: {
          id: true,
          title: true,
          description: true,
          priority: true,
          status: true,
          dueDate: true,
          assignedDate: true,
          project: {
            select: {
              title: true,
              name: true,
            },
          },
          milestone: {
            select: {
              title: true,
            },
          },
        },
        orderBy: [{ dueDate: "asc" }, { priority: "desc" }],
      });

      const formatted = tasks.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description || "",
        priority: t.priority,
        status: t.status,
        dueDate: t.dueDate ? t.dueDate.toISOString().split("T")[0] : "No explicit deadline",
        project: t.project?.title || t.project?.name || "Internal",
        milestone: t.milestone?.title || null,
      }));

      const lines = [
        `### 📋 Assigned Sprint Tasks (${formatted.length})`,
        ...formatted.map(
          (t) =>
            `- **[${t.status}]** ${t.title} (${t.priority}) — *Project: ${t.project}* | Due: ${t.dueDate}`
        ),
      ];

      return {
        success: true,
        message: lines.join("\n"),
        data: {
          totalTasks: formatted.length,
          tasks: formatted,
        },
        actionCard: {
          type: "TASK_LIST",
          count: formatted.length,
          tasks: formatted,
        },
      };
    } catch (err: any) {
      console.error("[get_my_tasks] Task retrieval error:", err);
      return {
        success: false,
        error: `Failed to retrieve assigned tasks: ${err?.message || "Internal database error"}`,
      };
    }
  },
};

/**
 * Employee Tool: submit_work_report
 * Accessible by: EMPLOYEE, MANAGER, HR
 * Submits daily work summary and hours to Prisma for session.userId.
 */
export const submitWorkReportTool: AIToolDefinition = {
  name: "submit_work_report",
  description:
    "Submit today's end-of-day work report detailing tasks accomplished, work performed, hours spent, and any blockers or next steps.",
  parameters: {
    type: "OBJECT",
    properties: {
      summary: {
        type: "STRING",
        description: "High-level summary of what was accomplished today.",
      },
      workPerformed: {
        type: "STRING",
        description: "Detailed description of engineering or operational work performed.",
      },
      hoursWorked: {
        type: "NUMBER",
        description: "Total working hours spent today (e.g. 7.5 or 8). Default is 8.",
      },
      tasksCompleted: {
        type: "STRING",
        description: "Optional list or names of completed tasks.",
      },
      challenges: {
        type: "STRING",
        description: "Optional blockers, challenges, or dependencies encountered.",
      },
      nextSteps: {
        type: "STRING",
        description: "Planned priorities or next steps for the next business day.",
      },
    },
    required: ["summary", "workPerformed"],
  },
  roles: ["EMPLOYEE", "MANAGER", "HR", "ADMIN", "FOUNDER", "CO_FOUNDER"],
  isMutating: true,
  execute: async (
    params: {
      summary: string;
      workPerformed: string;
      hoursWorked?: number;
      tasksCompleted?: string;
      challenges?: string;
      nextSteps?: string;
    },
    ctx: AIWorkerContext
  ): Promise<AIToolResult> => {
    if (!ctx.userId) {
      return { success: false, error: "Unauthorized: Active employee authentication required." };
    }

    const { summary, workPerformed, hoursWorked = 8, tasksCompleted, challenges, nextSteps } = params;

    if (!summary?.trim() || !workPerformed?.trim()) {
      return { success: false, error: "Summary and work performed details are required." };
    }

    try {
      const todayDate = getStartOfToday();

      const report = await db.workReport.upsert({
        where: {
          userId_date: {
            userId: ctx.userId,
            date: todayDate,
          },
        },
        create: {
          userId: ctx.userId,
          date: todayDate,
          summary: summary.trim(),
          workPerformed: workPerformed.trim(),
          hoursWorked: typeof hoursWorked === "number" ? hoursWorked : 8,
          tasksCompleted: tasksCompleted?.trim() || null,
          challenges: challenges?.trim() || null,
          nextSteps: nextSteps?.trim() || null,
          status: "SUBMITTED",
        },
        update: {
          summary: summary.trim(),
          workPerformed: workPerformed.trim(),
          hoursWorked: typeof hoursWorked === "number" ? hoursWorked : 8,
          tasksCompleted: tasksCompleted?.trim() || null,
          challenges: challenges?.trim() || null,
          nextSteps: nextSteps?.trim() || null,
          status: "SUBMITTED",
        },
      });

      return {
        success: true,
        message: `Work report for ${todayDate.toISOString().split("T")[0]} successfully submitted (${report.hoursWorked} hours logged).`,
        data: {
          reportId: report.id,
          date: report.date.toISOString().split("T")[0],
          summary: report.summary,
          status: report.status,
        },
        actionCard: {
          type: "WORK_REPORT_SUBMITTED",
          reportId: report.id,
          date: report.date.toISOString().split("T")[0],
          hoursWorked: report.hoursWorked,
        },
      };
    } catch (err: any) {
      console.error("[submit_work_report] Work report upsert error:", err);
      return {
        success: false,
        error: `Failed to submit work report: ${err?.message || "Internal database error"}`,
      };
    }
  },
};

/**
 * Employee Tool: get_my_certificates
 * Accessible by: EMPLOYEE, MANAGER, HR
 * Returns issued certificates for session.userId with download/view links.
 */
export const getMyCertificatesTool: AIToolDefinition = {
  name: "get_my_certificates",
  description:
    "Retrieve the list of verified credentials, appreciation certificates, and internship certificates issued to the authenticated employee.",
  parameters: {
    type: "OBJECT",
    properties: {
      category: {
        type: "STRING",
        description: "Optional category filter: 'INTERNSHIP', 'APPRECIATION', 'TRAINING', 'EXPERIENCE', or 'ALL'.",
      },
    },
  },
  roles: ["EMPLOYEE", "MANAGER", "HR", "ADMIN", "FOUNDER", "CO_FOUNDER"],
  isMutating: false,
  execute: async (params: { category?: string }, ctx: AIWorkerContext): Promise<AIToolResult> => {
    if (!ctx.userId) {
      return { success: false, error: "Unauthorized: Active employee authentication required." };
    }

    try {
      const whereClause: any = { userId: ctx.userId };
      if (params.category && params.category !== "ALL") {
        whereClause.category = params.category;
      }

      const certificates = await db.employeeCertificate.findMany({
        where: whereClause,
        select: {
          id: true,
          certificateCode: true,
          title: true,
          category: true,
          description: true,
          fileUrl: true,
          fileName: true,
          issuedAt: true,
        },
        orderBy: { issuedAt: "desc" },
      });

      const formatted = certificates.map((c) => ({
        id: c.id,
        code: c.certificateCode,
        title: c.title,
        category: c.category,
        description: c.description,
        fileUrl: c.fileUrl,
        issuedDate: c.issuedAt.toISOString().split("T")[0],
      }));

      return {
        success: true,
        data: {
          totalCertificates: formatted.length,
          certificates: formatted,
          portalLink: "/employee/certificates",
        },
        actionCard: {
          type: "CERTIFICATE_LIST",
          count: formatted.length,
          certificates: formatted,
          portalLink: "/employee/certificates",
        },
      };
    } catch (err: any) {
      console.error("[get_my_certificates] Certificate retrieval error:", err);
      return {
        success: false,
        error: `Failed to retrieve certificates: ${err?.message || "Internal database error"}`,
      };
    }
  },
};
