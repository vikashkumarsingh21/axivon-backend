import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { asyncHandler } from "../../middleware/error";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/api-error";
import {
  getDepartmentDashboardMetrics,
  getManagerAuthorizedDepartment,
} from "@/lib/services/department.service";
import { z } from "zod";

export const managerRouter = Router();
managerRouter.use(requireAuth);

managerRouter.get(
  "/attendance",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const department = await getManagerAuthorizedDepartment(actorId);

    const { searchParams } = new URL(req.url, "http://localhost");
    const dateStr = searchParams.get("date");
    const targetDate = dateStr ? new Date(dateStr) : new Date();
    targetDate.setHours(0, 0, 0, 0);

    const nextDay = new Date(targetDate);
    nextDay.setDate(nextDay.getDate() + 1);

    // Get employees in manager's department
    const employees = await db.user.findMany({
      where: {
        organizationId: req.user!.organizationId ?? null,
        department: { equals: department.name, mode: "insensitive" },
        status: { not: "DELETED" },
      },
      select: { id: true, name: true, email: true, designation: true },
      orderBy: { name: "asc" },
    });
    const employeeIds = employees.map((e) => e.id);

    const attendances = await db.attendance.findMany({
      where: {
        userId: { in: employeeIds },
        date: { gte: targetDate, lt: nextDay },
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, designation: true },
        },
      },
    });

    const presentUserIds = new Set(attendances.map((a) => a.userId));
    const absentEmployees = employees.filter((e) => !presentUserIds.has(e.id));

    return res.json({
      success: true,
      department: department.name,
      date: targetDate.toISOString(),
      summary: {
        totalEmployees: employees.length,
        present: attendances.length,
        absent: absentEmployees.length,
      },
      attendances,
      absentEmployees,
    });
  }),
);

managerRouter.get(
  "/dashboard",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const data = await getDepartmentDashboardMetrics(
      actorId,
      req.user!.organizationId ?? null,
    );

    return res.json({
      success: true,
      data,
    });
  }),
);

managerRouter.get(
  "/employees",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const department = await getManagerAuthorizedDepartment(actorId);

    const employees = await db.user.findMany({
      where: {
        organizationId: req.user!.organizationId ?? null,
        department: { equals: department.name, mode: "insensitive" },
        status: { not: "DELETED" },
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        designation: true,
        department: true,
        status: true,
        avatarUrl: true,
        joiningDate: true,
        _count: {
          select: {
            tasks: true,
            workReports: true,
          },
        },
      },
      orderBy: { name: "asc" },
    });

    return res.json({
      success: true,
      department: {
        id: department.id,
        name: department.name,
        code: department.code,
      },
      employees,
    });
  }),
);

const actionLeaveSchema = z.object({
  leaveId: z.string().min(1, "Leave request ID is required"),
  action: z.enum(["APPROVE", "REJECT"]),
  comment: z.string().trim().max(500).optional().nullable(),
});

managerRouter.get(
  "/leave",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const department = await getManagerAuthorizedDepartment(actorId);

    // Get employees in manager's department
    const employees = await db.user.findMany({
      where: {
        organizationId: req.user!.organizationId ?? null,
        department: { equals: department.name, mode: "insensitive" },
      },
      select: { id: true },
    });
    const employeeIds = employees.map((e) => e.id);

    const leaves = await db.leaveRequest.findMany({
      where: {
        userId: { in: employeeIds },
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, designation: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return res.json({
      success: true,
      department: department.name,
      leaves,
    });
  }),
);

managerRouter.patch(
  "/leave",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const department = await getManagerAuthorizedDepartment(actorId);
    const body = req.body;
    const { leaveId, action, comment } = actionLeaveSchema.parse(body);

    const leave = await db.leaveRequest.findUnique({
      where: { id: leaveId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            organizationId: true,
            department: true,
          },
        },
      },
    });

    if (!leave) {
      throw new ApiError(404, "Leave request not found");
    }

    // Verify employee belongs to manager's department
    if (
      leave.user.organizationId !== (req.user!.organizationId ?? null) ||
      !leave.user.department ||
      leave.user.department.toLowerCase() !== department.name.toLowerCase()
    ) {
      throw new ApiError(
        403,
        `Cannot action leave requests across departments. Employee ${leave.user.name} is in ${leave.user.department || "No Department"}, not ${department.name}.`,
      );
    }

    const newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";

    const updated = await db.leaveRequest.update({
      where: { id: leaveId },
      data: {
        status: newStatus,
        rejectionReason:
          action === "REJECT" ? comment || "Rejected by manager" : null,
        approvedById: actorId,
        approvedAt: new Date(),
      },
      include: {
        user: { select: { name: true, email: true } },
      },
    });

    // Audit log
    try {
      await db.auditLog.create({
        data: {
          userId: actorId,
          action: `LEAVE_${newStatus}_BY_MANAGER`,
          resource: `LeaveRequest:${leaveId}`,
          details: {
            employeeName: leave.user.name,
            department: department.name,
            action: newStatus,
          },
        },
      });
    } catch (e) {}

    // Dispatch Transactional Email Decision to Employee
    if (updated.user?.email) {
      try {
        const { sendTransactionalEmail } = await import("@/lib/email/service");
        await sendTransactionalEmail({
          to: updated.user.email,
          templateKey:
            newStatus === "APPROVED" ? "LEAVE_APPROVED" : "LEAVE_REJECTED",
          eventKey: `leave_manager_decision:${leaveId}:${newStatus}`,
          variables: {
            employeeName: updated.user.name,
            leaveType: updated.leaveType,
            startDate: new Date(updated.startDate).toLocaleDateString(),
            endDate: new Date(updated.endDate).toLocaleDateString(),
            managerName: `${department.name} Department Leadership`,
            reason: comment || undefined,
          },
          metadata: {
            leaveId,
            action: newStatus,
            department: department.name,
          },
        });
      } catch (leaveEmailErr) {
        console.warn(
          "[ManagerLeave] Failed to dispatch leave decision email:",
          leaveEmailErr,
        );
      }
    }

    return res.json({
      success: true,
      message: `Leave request for ${leave.user.name} has been ${newStatus.toLowerCase()}.`,
      leave: updated,
    });
  }),
);

const createTaskSchema = z.object({
  title: z.string().trim().min(2, "Task title is required").max(200),
  description: z.string().trim().max(2000).optional().nullable(),
  userId: z.string().min(1, "Assigned employee ID is required"),
  priority: z
    .enum(["LOW", "MEDIUM", "HIGH", "URGENT"])
    .optional()
    .default("MEDIUM"),
  dueDate: z.string().optional().nullable(),
  projectId: z.string().optional().nullable(),
  milestoneId: z.string().optional().nullable(),
});

managerRouter.get(
  "/tasks",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const department = await getManagerAuthorizedDepartment(actorId);

    // Get employees in manager's department
    const employees = await db.user.findMany({
      where: {
        organizationId: req.user!.organizationId ?? null,
        department: { equals: department.name, mode: "insensitive" },
      },
      select: { id: true },
    });
    const employeeIds = employees.map((e) => e.id);

    const tasks = await db.task.findMany({
      where: {
        userId: { in: employeeIds },
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, designation: true },
        },
        project: { select: { id: true, name: true } },
        milestone: {
          select: { id: true, title: true, order: true, status: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    return res.json({
      success: true,
      department: department.name,
      tasks,
    });
  }),
);

managerRouter.post(
  "/tasks",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const department = await getManagerAuthorizedDepartment(actorId);
    const body = req.body;
    const data = createTaskSchema.parse(body);

    // Verify assigned employee belongs to manager's department
    const targetEmployee = await db.user.findUnique({
      where: { id: data.userId },
      select: {
        id: true,
        name: true,
        organizationId: true,
        department: true,
        status: true,
      },
    });

    if (!targetEmployee) {
      throw new ApiError(404, "Target employee not found");
    }

    if (
      targetEmployee.organizationId !== (req.user!.organizationId ?? null) ||
      !targetEmployee.department ||
      targetEmployee.department.toLowerCase() !== department.name.toLowerCase()
    ) {
      throw new ApiError(
        403,
        `Cannot assign tasks across departments. Employee ${targetEmployee.name} belongs to ${targetEmployee.department || "No Department"}, not ${department.name}.`,
      );
    }

    const newTask = await db.task.create({
      data: {
        title: data.title,
        description: data.description || null,
        userId: data.userId,
        priority: data.priority,
        status: "TODO",
        dueDate: data.dueDate ? new Date(data.dueDate) : null,
        projectId: data.projectId || null,
        milestoneId: data.milestoneId || null,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        milestone: { select: { id: true, title: true, order: true } },
      },
    });

    // Audit log
    try {
      await db.auditLog.create({
        data: {
          userId: actorId,
          action: "TASK_ASSIGNED_BY_MANAGER",
          resource: `Task:${newTask.id}`,
          details: {
            taskTitle: newTask.title,
            assignedTo: targetEmployee.name,
            department: department.name,
          },
        },
      });
    } catch (e) {}

    // Dispatch Transactional Email Notification to Assigned Employee
    if (newTask.user?.email) {
      try {
        const { sendTransactionalEmail } = await import("@/lib/email/service");
        await sendTransactionalEmail({
          to: newTask.user.email,
          templateKey: "TASK_ASSIGNED",
          eventKey: `task_assigned:${newTask.id}:${newTask.userId}`,
          variables: {
            employeeName: targetEmployee.name,
            taskTitle: newTask.title,
            priority: newTask.priority,
            dueDate: newTask.dueDate
              ? newTask.dueDate.toLocaleDateString()
              : "Flexible",
            assignedBy: `${department.name} Leadership`,
            projectName: department.name,
          },
          metadata: {
            taskId: newTask.id,
            userId: newTask.userId,
            assignedBy: actorId,
            type: "MANAGER_TASK_ASSIGNED",
          },
        });
      } catch (e) {
        console.warn("[ManagerTasks] Email dispatch warning:", e);
      }
    }

    return res.status(201).json({
      success: true,
      message: `Task assigned to ${targetEmployee.name} successfully.`,
      task: newTask,
    });
  }),
);

managerRouter.get(
  "/work-reports",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;

    const department = await getManagerAuthorizedDepartment(actorId);

    // Get employees in manager's department
    const employees = await db.user.findMany({
      where: {
        organizationId: req.user!.organizationId ?? null,
        department: { equals: department.name, mode: "insensitive" },
      },
      select: { id: true },
    });
    const employeeIds = employees.map((e) => e.id);

    const reports = await db.workReport.findMany({
      where: {
        userId: { in: employeeIds },
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, designation: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    return res.json({
      success: true,
      department: department.name,
      reports,
    });
  }),
);
