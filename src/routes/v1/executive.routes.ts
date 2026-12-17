import { Router } from "express";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, blockCompletedInternWrites } from "../../middleware/auth";
import { db } from "@/lib/db";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import {
  getExecutiveScope,
  isDepartmentAllowed,
} from "@/lib/auth/executive-scope";
import {
  getUtcCalendarDate,
  getUtcDayRange,
  isSameCalendarDay,
} from "@/lib/date-utils";
import { closeStaleAttendance } from "@/lib/attendance/stale-attendance";
import { z } from "zod";
import { hashPassword } from "@/lib/auth/password";
import {
  enforceExecutiveAccountLimits,
  isExecutiveRole,
  preventCrossExecutiveCredentialModification,
} from "@/lib/auth/executive-account-guard";

export const executiveRouter = Router();
executiveRouter.use(requireAuth, blockCompletedInternWrites);

executiveRouter.get(
  "/approvals",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "governance.role_changes.approve");

    const approvals = await db.approvalRequest.findMany({
      include: {
        requestedBy: { select: { name: true, email: true } },
        decidedBy: { select: { name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    return res.json({ data: approvals });
  }),
);

executiveRouter.get(
  "/attendance",
  asyncHandler(async (req, res) => {
    const executiveId = req.user!.id;
    await requirePermission(executiveId, "attendance.company.view");
    const scope = await getExecutiveScope(executiveId);

    // Auto-close stale past unclosed records
    await closeStaleAttendance(new Date());

    const { searchParams } = new URL(req.url, "http://localhost");
    const dateFilterStr = searchParams.get("date") || undefined;
    const departmentFilter = searchParams.get("department") || undefined;

    const targetDate = getUtcCalendarDate(dateFilterStr || new Date());
    const { startOfDay, endOfDay } = getUtcDayRange(targetDate);

    const employeeWhere: any = {
      userRoles: {
        none: { role: { name: { in: ["FOUNDER", "CO_FOUNDER"] } } },
      },
    };

    if (scope.allowedDepartments) {
      employeeWhere.department = { in: scope.allowedDepartments };
    }

    if (departmentFilter) {
      if (!isDepartmentAllowed(scope, departmentFilter)) {
        return res.json({
          data: [],
          summary: {
            totalEmployees: 0,
            currentlyWorking: 0,
            completedToday: 0,
            incompleteToday: 0,
            absentToday: 0,
          },
        });
      }
      employeeWhere.department = {
        equals: departmentFilter,
        mode: "insensitive",
      };
    }

    const employees = await db.user.findMany({
      where: employeeWhere,
      select: {
        id: true,
        name: true,
        email: true,
        department: true,
        designation: true,
        employeeId: true,
        status: true,
        requiredDailyMinutes: true,
      },
    });

    const empIds = employees.map((e) => e.id);

    const attendances = await db.attendance.findMany({
      where: {
        userId: { in: empIds },
        OR: [
          { date: { gte: startOfDay, lte: endOfDay } },
          { checkInAt: { gte: startOfDay, lte: endOfDay } },
        ],
      },
      orderBy: { checkInAt: "desc" },
    });

    const attendanceMap = new Map<string, (typeof attendances)[0]>();
    for (const a of attendances) {
      if (!attendanceMap.has(a.userId)) {
        attendanceMap.set(a.userId, a);
      }
    }

    let currentlyWorking = 0;
    let completedToday = 0;
    let incompleteToday = 0;
    let absentToday = 0;
    let missedCheckouts = 0;

    const records = employees.map((emp) => {
      const att = attendanceMap.get(emp.id);
      const reqMins = emp.requiredDailyMinutes || 480;

      if (!att) {
        absentToday++;
        return {
          id: null,
          userId: emp.id,
          employeeName: emp.name,
          employeeEmail: emp.email,
          employeeCode: emp.employeeId,
          department: emp.department,
          designation: emp.designation,
          date: targetDate,
          checkInAt: null,
          checkOutAt: null,
          workedMinutes: 0,
          requiredMinutes: reqMins,
          differenceMinutes: -reqMins,
          status: "ABSENT",
          currentState: "IDLE",
        };
      }

      let isWorking = false;
      let workedMins = att.totalMinutes || 0;
      let status = att.status;

      if (att.status === "MISSED_CHECKOUT") {
        missedCheckouts++;
        isWorking = false;
        workedMins = 0;
        status = "MISSED_CHECKOUT";
      } else if (!att.checkOutAt) {
        const isToday =
          isSameCalendarDay(att.date, new Date()) ||
          (att.checkInAt && isSameCalendarDay(att.checkInAt, new Date()));
        if (isToday) {
          isWorking = true;
          currentlyWorking++;
          const elapsedMs = Math.max(
            0,
            Date.now() - new Date(att.checkInAt).getTime(),
          );
          workedMins += Math.floor(elapsedMs / 60000);
          status = "IN_PROGRESS";
        } else {
          missedCheckouts++;
          isWorking = false;
          workedMins = 0;
          status = "MISSED_CHECKOUT";
        }
      } else {
        if (workedMins >= reqMins) {
          completedToday++;
          status = "COMPLETE";
        } else {
          incompleteToday++;
          status = "INCOMPLETE";
        }
      }

      return {
        id: att.id,
        userId: emp.id,
        employeeName: emp.name,
        employeeEmail: emp.email,
        employeeCode: emp.employeeId,
        department: emp.department,
        designation: emp.designation,
        date: att.date,
        checkInAt: att.checkInAt,
        checkOutAt: att.checkOutAt,
        workedMinutes: workedMins,
        requiredMinutes: reqMins,
        differenceMinutes: workedMins - reqMins,
        status,
        currentState: isWorking ? "WORKING" : "IDLE",
        notes: att.notes,
      };
    });

    return res.json({
      data: records,
      summary: {
        totalEmployees: employees.length,
        currentlyWorking,
        completedToday,
        incompleteToday,
        absentToday,
        missedCheckouts,
      },
      scope: {
        role: scope.role,
        responsibilityProfile: scope.responsibilityProfile,
        allowedDepartments: scope.allowedDepartments,
      },
    });
  }),
);

executiveRouter.get(
  "/audit",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "governance.audit.view");

    const logs = await db.auditLog.findMany({
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    return res.json({ data: logs });
  }),
);

executiveRouter.get(
  "/company/overview",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "executive.company.view");
    const scope = await getExecutiveScope(userId);

    const employeeWhere: any = {
      userRoles: {
        none: { role: { name: { in: ["FOUNDER", "CO_FOUNDER"] } } },
      },
    };

    if (scope.allowedDepartments) {
      employeeWhere.department = { in: scope.allowedDepartments };
    }

    const employees = await db.user.findMany({
      where: employeeWhere,
      select: { department: true, designation: true, status: true },
    });

    const departmentCounts: Record<string, number> = {};
    const statusCounts: Record<string, number> = { ACTIVE: 0, INACTIVE: 0 };

    for (const emp of employees) {
      const dept = emp.department || "Unassigned";
      departmentCounts[dept] = (departmentCounts[dept] || 0) + 1;
      const st = emp.status || "ACTIVE";
      statusCounts[st] = (statusCounts[st] || 0) + 1;
    }

    return res.json({
      data: {
        total: employees.length,
        statusCounts,
        departmentBreakdown: Object.entries(departmentCounts).map(
          ([department, count]) => ({
            department,
            count,
          }),
        ),
      },
    });
  }),
);

const execSummaryCache = new Map<string, { data: any; expiresAt: number }>();

function invalidateExecutiveSummaryCache(userId?: string) {
  if (userId) execSummaryCache.delete(userId);
  else execSummaryCache.clear();
}

executiveRouter.get(
  "/dashboard/summary",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "executive.dashboard.view");

    const nowMs = Date.now();
    const cached = userId ? execSummaryCache.get(userId) : null;
    if (cached && cached.expiresAt > nowMs) {
      return res.json({ data: cached.data });
    }

    const scope = await getExecutiveScope(userId);

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const employeeWhere: any = {
      userRoles: {
        none: { role: { name: { in: ["FOUNDER", "CO_FOUNDER"] } } },
      },
    };

    if (scope.allowedDepartments) {
      employeeWhere.department = { in: scope.allowedDepartments };
    }

    const [
      totalEmployees,
      activeEmployees,
      presentToday,
      activeProjects,
      openTasks,
      overdueTasks,
      pendingLeave,
      pendingApprovals,
    ] = await Promise.all([
      db.user.count({ where: employeeWhere }),
      db.user.count({ where: { ...employeeWhere, status: "ACTIVE" } }),
      db.attendance.count({
        where: {
          date: { gte: today },
          user: employeeWhere,
        },
      }),
      db.project.count({ where: { status: "ACTIVE" } }),
      db.task.count({ where: { status: { notIn: ["COMPLETED"] } } }),
      db.task.count({
        where: {
          status: { notIn: ["COMPLETED"] },
          dueDate: { lt: new Date() },
        },
      }),
      db.leaveRequest.count({ where: { status: "PENDING" } }),
      db.approvalRequest.count({ where: { status: "PENDING" } }),
    ]);

    const payload = {
      scope: {
        role: scope.role,
        responsibilityProfile: scope.responsibilityProfile,
        allowedDepartments: scope.allowedDepartments,
      },
      kpis: {
        totalEmployees,
        activeEmployees,
        presentToday,
        activeProjects,
        openTasks,
        overdueTasks,
        pendingLeave,
        pendingApprovals,
      },
    };

    if (userId) {
      execSummaryCache.set(userId, {
        data: payload,
        expiresAt: Date.now() + 30_000,
      });
    }

    return res.json({
      data: payload,
    });
  }),
);

executiveRouter.get(
  "/people",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "people.view");
    const scope = await getExecutiveScope(userId);
    const canViewSensitive = userId
      ? await hasPermission(userId, "people.sensitive.view")
      : false;

    const { searchParams } = new URL(req.url, "http://localhost");
    const search = searchParams.get("search") || "";
    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const limit = 10;
    const skip = (page - 1) * limit;

    const where: any = {
      userRoles: {
        none: { role: { name: { in: ["FOUNDER", "CO_FOUNDER"] } } },
      },
    };

    if (scope.allowedDepartments) {
      where.department = { in: scope.allowedDepartments };
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { department: { contains: search, mode: "insensitive" } },
      ];
    }

    const [people, total] = await Promise.all([
      db.user.findMany({
        where,
        select: {
          id: true,
          name: true,
          email: true,
          employeeId: true,
          department: true,
          designation: true,
          status: true,
          joiningDate: true,
          phone: canViewSensitive,
          address: canViewSensitive,
          emergencyContact: canViewSensitive,
          userRoles: { select: { role: { select: { name: true } } } },
        },
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      db.user.count({ where }),
    ]);

    return res.json({
      data: people,
      meta: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  }),
);

executiveRouter.get(
  "/projects",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "projects.company.view");

    const projects = await db.project.findMany({
      include: {
        members: { include: { user: { select: { name: true, email: true } } } },
        tasks: { select: { id: true, status: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    const formatted = projects.map((p) => {
      const totalTasks = p.tasks.length;
      const completedTasks = p.tasks.filter(
        (t) => t.status === "COMPLETED",
      ).length;
      const blockedTasks = p.tasks.filter((t) => t.status === "BLOCKED").length;

      let health = "Healthy";
      if (blockedTasks > 0) health = "Blocked";
      else if ((p.status as string) === "ON_HOLD" || p.status === "CANCELLED")
        health = "Needs Attention";

      return {
        id: p.id,
        name: p.name,
        description: p.description,
        status: p.status,
        health,
        memberCount: p.members.length,
        taskProgress:
          totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
      };
    });

    return res.json({ data: formatted });
  }),
);

executiveRouter.get(
  "/reports",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "reports.executive.view");

    const [totalEmployees, activeProjects, openTasks, completedTasks] =
      await Promise.all([
        db.user.count(),
        db.project.count({ where: { status: "ACTIVE" } }),
        db.task.count({ where: { status: { notIn: ["COMPLETED"] } } }),
        db.task.count({ where: { status: "COMPLETED" } }),
      ]);

    return res.json({
      data: {
        summary: { totalEmployees, activeProjects, openTasks, completedTasks },
      },
    });
  }),
);

executiveRouter.get(
  "/security-events",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "governance.security.view");

    const events = await db.securityEvent.findMany({
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "desc" },
      take: 50,
    });

    return res.json({ data: events });
  }),
);

executiveRouter.get(
  "/settings",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "governance.settings.approve");

    const settings = await db.organizationSetting.findMany();
    return res.json({ data: settings });
  }),
);

const updateSettingSchema = z.object({
  key: z.string().trim().min(1, "Setting key is required"),
  value: z.any(),
});

executiveRouter.patch(
  "/settings",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    await requirePermission(userId, "governance.settings.approve");

    const body = req.body;
    const parsed = updateSettingSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(400, parsed.error.issues[0].message);
    }
    const { key, value } = parsed.data;

    const setting = await db.organizationSetting.upsert({
      where: { key },
      update: { value, updatedById: userId },
      create: { key, value, updatedById: userId },
    });

    await db.auditLog.create({
      data: {
        userId,
        action: "ORGANIZATION_SETTING_UPDATED",
        resource: "OrganizationSetting",
        details: { key },
      },
    });

    return res.json({ data: setting });
  }),
);

executiveRouter.get(
  "/tasks",
  asyncHandler(async (req, res) => {
    const executiveId = req.user!.id;
    await requirePermission(executiveId, "tasks.company.view");
    const scope = await getExecutiveScope(executiveId);

    const { searchParams } = new URL(req.url, "http://localhost");
    const status = searchParams.get("status") || undefined;
    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const limit = 20;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (status) where.status = status;

    if (scope.allowedDepartments) {
      where.user = { department: { in: scope.allowedDepartments } };
    }

    const [tasks, total] = await Promise.all([
      db.task.findMany({
        where,
        include: {
          user: {
            select: { id: true, name: true, email: true, department: true },
          },
          project: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      db.task.count({ where }),
    ]);

    return res.json({
      data: tasks,
      meta: { total, page, pages: Math.ceil(total / limit) },
      scope: {
        role: scope.role,
        responsibilityProfile: scope.responsibilityProfile,
        allowedDepartments: scope.allowedDepartments,
      },
    });
  }),
);

executiveRouter.post(
  "/tasks",
  asyncHandler(async (req, res) => {
    const executiveId = req.user!.id;
    const execUser = await requirePermission(executiveId, "tasks:manage");
    const scope = await getExecutiveScope(executiveId);

    const body = req.body;
    const { title, description, userId, projectId, priority, dueDate } = body;

    if (!title || !userId) {
      throw new ApiError(400, "Task title and assigned userId are required");
    }

    const assignedUser = await db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        department: true,
        status: true,
      },
    });

    if (!assignedUser) {
      throw new ApiError(404, "Assigned employee not found");
    }

    if (assignedUser.status === "INACTIVE") {
      throw new ApiError(400, "Cannot assign tasks to an inactive employee");
    }

    // Check department scope if restricted
    if (!scope.isFounder && !scope.isCoFounder && scope.allowedDepartments) {
      if (!isDepartmentAllowed(scope, assignedUser.department)) {
        throw new ApiError(
          403,
          `Forbidden: Cannot assign tasks to employee outside your department scope (${assignedUser.department || "No Department"})`,
        );
      }
    }

    const task = await db.task.create({
      data: {
        title,
        description: description || null,
        userId,
        projectId: projectId || null,
        priority: priority || "MEDIUM",
        dueDate: dueDate ? new Date(dueDate) : null,
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, department: true },
        },
        project: { select: { id: true, name: true } },
      },
    });

    const dueDateFormatted = dueDate
      ? new Date(dueDate).toLocaleDateString("en-US", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })
      : "No due date";

    const assignerTitle = scope.role === "FOUNDER" ? "Founder" : "Co-Founder";

    await db.notification.create({
      data: {
        userId,
        type: "TASK_ASSIGNED",
        title: "NEW TASK ASSIGNED",
        message: `Task: ${title}\nAssigned By: ${execUser.name} (${assignerTitle})\nDue: ${dueDateFormatted}`,
        link: "/employee/tasks",
      },
    });

    await db.auditLog.create({
      data: {
        userId: executiveId,
        action: "EXECUTIVE_TASK_ASSIGNED",
        resource: "Task",
        details: {
          taskId: task.id,
          taskTitle: title,
          assignedToUserId: userId,
          assignedToName: assignedUser.name,
          assignedByUserId: executiveId,
          assignedByName: execUser.name,
          assignedByRole: scope.role,
          responsibilityProfile: scope.responsibilityProfile,
          priority: task.priority,
          dueDate: task.dueDate,
        },
      },
    });

    return res.status(201).json({ data: task });
  }),
);

executiveRouter.post(
  "/approvals/:id/approve",
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const adminId = req.user!.id;
    await requirePermission(adminId, "governance.role_changes.approve");

    const approval = await db.approvalRequest.findUnique({ where: { id } });
    if (!approval) throw new ApiError(404, "Approval request not found");
    if (approval.status !== "PENDING")
      throw new ApiError(400, "Request already processed");

    // Self-approval prevention
    if (approval.requestedById === adminId) {
      throw new ApiError(
        403,
        "Forbidden: Self-approval is strictly prohibited by security policy.",
      );
    }

    // Apply role change to database in transaction if request is role change
    const meta = (approval.metadata || {}) as any;
    const targetUserId = meta.targetUserId || meta.userId;
    const targetRoleName = meta.newRole || meta.roleName || meta.role;
    let targetRoleId = meta.newRoleId || meta.roleId;

    let updatedApproval;
    await db.$transaction(async (tx) => {
      if (
        (approval.requestType === "HIGH_PRIVILEGE_ROLE_ASSIGNMENT" ||
          approval.requestType === "ROLE_CHANGE") &&
        targetUserId
      ) {
        if (!targetRoleId && targetRoleName) {
          const roleRecord = await tx.role.findUnique({
            where: { name: targetRoleName },
          });
          if (roleRecord) targetRoleId = roleRecord.id;
        }

        if (targetRoleId) {
          await tx.userRole.deleteMany({ where: { userId: targetUserId } });
          await tx.userRole.create({
            data: { userId: targetUserId, roleId: targetRoleId },
          });
          // Invalidate existing sessions so target user is forced to re-authenticate with new role JWT
          await tx.session.deleteMany({ where: { userId: targetUserId } });
        }
      }

      updatedApproval = await tx.approvalRequest.update({
        where: { id },
        data: {
          status: "APPROVED",
          decidedById: adminId,
          decidedAt: new Date(),
        },
      });

      await tx.securityEvent.create({
        data: {
          userId: adminId,
          eventType: "ROLE_CHANGED",
          details: {
            approvalId: id,
            requestType: approval.requestType,
            decision: "APPROVED",
            targetUserId,
            targetRoleId,
          },
        },
      });
    });

    return res.json({ data: updatedApproval });
  }),
);

executiveRouter.post(
  "/approvals/:id/reject",
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const adminId = req.user!.id;
    await requirePermission(adminId, "governance.role_changes.approve");

    const body = req.body;
    if (!body.reason) throw new ApiError(400, "Rejection reason is required");

    const approval = await db.approvalRequest.findUnique({ where: { id } });
    if (!approval) throw new ApiError(404, "Approval request not found");
    if (approval.status !== "PENDING")
      throw new ApiError(400, "Request already processed");

    const updated = await db.approvalRequest.update({
      where: { id },
      data: {
        status: "REJECTED",
        reason: body.reason,
        decidedById: adminId,
        decidedAt: new Date(),
      },
    });

    return res.json({ data: updated });
  }),
);

const resetPasswordSchema = z
  .object({
    newPassword: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password is too long"),
    confirmPassword: z.string().min(1, "Please confirm the password"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

executiveRouter.post(
  "/people/:id/password-reset",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;
    await requirePermission(actorId, "people.view");
    const scope = await getExecutiveScope(actorId);

    // Both Founder & Co-Founder hold executive oversight
    if (!scope.isFounder && !scope.isExecutive) {
      throw new ApiError(
        403,
        "Forbidden: Only Founders can reset user passwords",
      );
    }

    const { id } = req.params;
    const body = req.body;
    const { newPassword } = resetPasswordSchema.parse(body);

    const targetUser = await db.user.findUnique({
      where: { id },
      include: {
        userRoles: { include: { role: true } },
      },
    });

    if (!targetUser) {
      throw new ApiError(404, "User not found");
    }

    // Prevent executive from resetting own password through this endpoint
    // (Executives must use the self-service password change flow in Account Settings)
    if (actorId === id) {
      throw new ApiError(
        400,
        "Use the self-service password change in Account Settings to update your own password",
      );
    }

    // STRICT EXECUTIVE CREDENTIAL ISOLATION:
    // Neither executive can reset the other executive's password!
    await preventCrossExecutiveCredentialModification(
      actorId,
      id,
      "reset the password for",
      db,
    );

    const isTargetExecutive = targetUser.userRoles.some((ur) =>
      isExecutiveRole(ur.role.name),
    );
    if (isTargetExecutive) {
      throw new ApiError(
        403,
        "Forbidden: Executive credentials cannot be reset via administrative override. Each executive must manage their own credentials securely via Account Settings.",
      );
    }

    const newHash = await hashPassword(newPassword);

    // Update password and invalidate ALL target user sessions
    await db.$transaction([
      db.user.update({
        where: { id },
        data: { passwordHash: newHash, mustChangePassword: true },
      }),
      db.session.deleteMany({ where: { userId: id } }),
    ]);

    // Audit log — NEVER log passwords or hashes
    await db.auditLog.create({
      data: {
        userId: actorId,
        action: "USER_PASSWORD_RESET",
        resource: "User",
        details: {
          targetUserId: id,
          targetUserEmail: targetUser.email,
          resetByRole: scope.role,
        },
        ipAddress: req.ip || "unknown",
        userAgent: req.get("user-agent") || "unknown",
      },
    });

    return res.json({
      success: true,
      message: `Password reset for ${targetUser.name}. User has been signed out and must log in with the new password.`,
    });
  }),
);

const VALID_ROLES = ["EMPLOYEE", "ADMIN", "CO_FOUNDER"] as const;

const changeRoleSchema = z.object({
  roleName: z.enum(VALID_ROLES),
});

executiveRouter.patch(
  "/people/:id/role",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;
    await requirePermission(actorId, "people.view");
    const scope = await getExecutiveScope(actorId);

    // Both Founder & Co-Founder possess executive authority to manage personnel roles
    if (!scope.isFounder && !scope.isExecutive) {
      throw new ApiError(403, "Forbidden: Only Founders can change user roles");
    }

    const { id } = req.params;
    const body = req.body;
    const { roleName } = changeRoleSchema.parse(body);

    // Prevent self-demotion
    if (actorId === id) {
      throw new ApiError(400, "You cannot change your own role");
    }

    const targetUser = await db.user.findUnique({
      where: { id },
      include: { userRoles: { include: { role: true } } },
    });

    if (!targetUser) {
      throw new ApiError(404, "User not found");
    }

    // Protect designated executive accounts from demotion or role tampering
    const isTargetExecutive = targetUser.userRoles.some((ur) =>
      isExecutiveRole(ur.role.name),
    );
    if (isTargetExecutive) {
      throw new ApiError(403, "Forbidden: Cannot change a Founder's role");
    }

    // Check if the target already has this role
    const currentRole =
      targetUser.userRoles.length > 0
        ? targetUser.userRoles[0].role.name
        : null;
    if (currentRole === roleName) {
      throw new ApiError(400, `User already has the ${roleName} role`);
    }

    // Strictly enforce account limits: exactly 1 Founder and exactly 1 Co-Founder
    if (roleName === "CO_FOUNDER" || (roleName as string) === "FOUNDER") {
      await enforceExecutiveAccountLimits(roleName, id, db);
    }

    // Get or create the target role record
    let targetRole = await db.role.findUnique({ where: { name: roleName } });
    if (!targetRole) {
      targetRole = await db.role.create({
        data: { name: roleName, description: `${roleName} role` },
      });
    }

    // Replace all existing roles with the new one in a transaction
    await db.$transaction([
      db.userRole.deleteMany({ where: { userId: id } }),
      db.userRole.create({
        data: { userId: id, roleId: targetRole.id },
      }),
      // Invalidate sessions so old role JWT is no longer valid
      db.session.deleteMany({ where: { userId: id } }),
    ]);

    // Audit log
    await db.auditLog.create({
      data: {
        userId: actorId,
        action: "USER_ROLE_CHANGED",
        resource: "User",
        details: {
          targetUserId: id,
          targetUserEmail: targetUser.email,
          oldRole: currentRole,
          newRole: roleName,
          executedByExecutiveRole: scope.role,
        },
        ipAddress: req.ip || "unknown",
        userAgent: req.get("user-agent") || "unknown",
      },
    });

    return res.json({
      success: true,
      message: `Role changed to ${roleName} for ${targetUser.name}. User has been signed out and must re-authenticate.`,
    });
  }),
);

executiveRouter.get(
  "/people/:id",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;
    await requirePermission(actorId, "people.view");
    const scope = await getExecutiveScope(actorId);

    const { id } = req.params;

    const user = await db.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        avatarUrl: true,
        employeeId: true,
        department: true,
        designation: true,
        address: true,
        emergencyContact: true,
        status: true,
        inactiveAt: true,
        requiredDailyMinutes: true,
        joiningDate: true,
        createdAt: true,
        updatedAt: true,
        organizationId: true,
        organization: { select: { id: true, name: true } },
        userRoles: {
          select: {
            role: { select: { id: true, name: true, description: true } },
          },
        },
      },
    });

    if (!user) {
      throw new ApiError(404, "User not found");
    }

    // Organization isolation — general employee scoping if applicable
    if (!scope.isFounder && !scope.isCoFounder && scope.allowedDepartments) {
      if (
        user.department &&
        !scope.allowedDepartments.includes(user.department)
      ) {
        throw new ApiError(404, "User not found");
      }
    }

    return res.json({
      success: true,
      data: {
        ...user,
        requiredDailyHours: Number(
          ((user.requiredDailyMinutes || 480) / 60).toFixed(2),
        ),
      },
    });
  }),
);

const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  email: z.string().email("Invalid email address").optional(),
  department: z.string().trim().max(100).optional().nullable(),
  designation: z.string().trim().max(100).optional().nullable(),
  employeeId: z.string().trim().max(50).optional().nullable(),
  phone: z.string().trim().max(20).optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

executiveRouter.patch(
  "/people/:id",
  asyncHandler(async (req, res) => {
    const actorId = req.user!.id;
    await requirePermission(actorId, "people.view");
    const scope = await getExecutiveScope(actorId);

    const { id } = req.params;
    const body = req.body;
    const data = updateUserSchema.parse(body);

    if (Object.keys(data).length === 0) {
      throw new ApiError(400, "No valid fields provided to update");
    }

    const targetUser = await db.user.findUnique({
      where: { id },
      include: { userRoles: { include: { role: true } } },
    });

    if (!targetUser) {
      throw new ApiError(404, "User not found");
    }

    const targetRoles = targetUser.userRoles.map((ur) => ur.role.name);
    const isTargetExecutive =
      targetRoles.includes("FOUNDER") || targetRoles.includes("CO_FOUNDER");

    // Protection: neither executive may arbitrarily modify the other executive's account
    if (isTargetExecutive && actorId !== id) {
      throw new ApiError(
        403,
        "Forbidden: Designated executive accounts cannot be modified through the standard people directory",
      );
    }

    // Self-edit guard — prevent self-status-change to INACTIVE
    if (actorId === id && data.status === "INACTIVE") {
      throw new ApiError(400, "You cannot deactivate your own account");
    }

    // Email uniqueness check
    if (data.email && data.email !== targetUser.email) {
      const existing = await db.user.findUnique({
        where: { email: data.email },
      });
      if (existing) {
        throw new ApiError(
          409,
          "An account with this email address already exists",
        );
      }
    }

    // Employee ID uniqueness check
    if (data.employeeId && data.employeeId !== targetUser.employeeId) {
      const existing = await db.user.findFirst({
        where: { employeeId: data.employeeId, id: { not: id } },
      });
      if (existing) {
        throw new ApiError(
          409,
          "An employee with this Employee ID already exists",
        );
      }
    }

    const updatePayload: Record<string, any> = {};
    const changedFields: string[] = [];

    if (data.name !== undefined) {
      updatePayload.name = data.name;
      changedFields.push("name");
    }
    if (data.email !== undefined) {
      updatePayload.email = data.email;
      changedFields.push("email");
    }
    if (data.department !== undefined) {
      updatePayload.department = data.department;
      changedFields.push("department");
    }
    if (data.designation !== undefined) {
      updatePayload.designation = data.designation;
      changedFields.push("designation");
    }
    if (data.employeeId !== undefined) {
      updatePayload.employeeId = data.employeeId;
      changedFields.push("employeeId");
    }
    if (data.phone !== undefined) {
      updatePayload.phone = data.phone;
      changedFields.push("phone");
    }

    if (data.status !== undefined) {
      updatePayload.status = data.status;
      changedFields.push("status");
      if (data.status === "INACTIVE") {
        updatePayload.inactiveAt = new Date();
      } else if (data.status === "ACTIVE") {
        updatePayload.inactiveAt = null;
      }
    }

    // Use a transaction for data integrity
    const operations: any[] = [
      db.user.update({
        where: { id },
        data: updatePayload,
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          employeeId: true,
          department: true,
          designation: true,
          status: true,
          inactiveAt: true,
          requiredDailyMinutes: true,
          joiningDate: true,
          updatedAt: true,
          userRoles: { select: { role: { select: { id: true, name: true } } } },
        },
      }),
    ];

    // Invalidate sessions on email change or account deactivation
    if (data.email || data.status === "INACTIVE") {
      operations.push(db.session.deleteMany({ where: { userId: id } }));
    }

    const [updated] = await db.$transaction(operations);

    // Audit log — record old/new email but NEVER passwords
    await db.auditLog.create({
      data: {
        userId: actorId,
        action: data.email
          ? "USER_EMAIL_CHANGED"
          : data.status
            ? "USER_STATUS_CHANGED"
            : "USER_PROFILE_UPDATED",
        resource: "User",
        details: {
          targetUserId: id,
          changedFields,
          ...(data.email
            ? { oldEmail: targetUser.email, newEmail: data.email }
            : {}),
          ...(data.status
            ? { oldStatus: targetUser.status, newStatus: data.status }
            : {}),
        },
        ipAddress: req.ip || "unknown",
        userAgent: req.get("user-agent") || "unknown",
      },
    });

    return res.json({
      success: true,
      data: {
        ...updated,
        requiredDailyHours: Number(
          ((updated.requiredDailyMinutes || 480) / 60).toFixed(2),
        ),
      },
      message: data.email
        ? "User email updated. User must log in with the new email."
        : data.status === "INACTIVE"
          ? "Account deactivated. User has been signed out."
          : "User profile updated successfully.",
    });
  }),
);

executiveRouter.post(
  "/reports/:id/export",
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const userId = req.user!.id;
    await requirePermission(userId, "reports.executive.export");

    await db.auditLog.create({
      data: {
        userId,
        action: "SENSITIVE_REPORT_EXPORTED",
        resource: "Report",
        details: { reportType: id, timestamp: new Date() },
      },
    });

    await db.securityEvent.create({
      data: {
        userId,
        eventType: "SENSITIVE_EXPORT",
        details: { reportType: id },
      },
    });

    return res.json({
      success: true,
      downloadUrl: "/api/v1/executive/reports",
    });
  }),
);
