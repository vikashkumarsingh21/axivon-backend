import { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole } from "../../middleware/auth";
import { hashPassword } from "../../lib/auth/password";
import { normalizeRole } from "../../lib/auth/roles";

export const adminRouter = Router();

// Protect all admin endpoints with authentication and admin-tier role check
adminRouter.use(requireAuth);
adminRouter.use(requireRole("ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"));

// ─── 1. DASHBOARD SUMMARY (GET /api/v1/admin/dashboard/summary) ─────────────
adminRouter.get(
  "/dashboard/summary",
  asyncHandler(async (_req: Request, res: Response) => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const [
      totalLeads,
      uncontactedLeads,
      totalClients,
      totalEmployees,
      presentToday,
      pendingLeaves,
      openTasks,
      totalApplications,
      activePartners,
    ] = await Promise.all([
      db.lead.count(),
      db.lead.count({ where: { status: "NEW" } }),
      db.client.count(),
      db.user.count({
        where: {
          userRoles: {
            some: {
              role: {
                name: { in: ["EMPLOYEE", "DEVELOPER", "MANAGER", "DEPARTMENT_MANAGER"] },
              },
            },
          },
        },
      }),
      db.attendance.count({
        where: {
          date: { gte: todayStart, lte: todayEnd },
          status: "PRESENT",
        },
      }),
      db.leaveRequest.count({ where: { status: "PENDING" } }),
      db.task.count({ where: { status: { in: ["TODO", "IN_PROGRESS"] } } }),
      db.businessPartnerApplication.count(),
      db.partner.count({ where: { status: "APPROVED" } }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        leads: { total: totalLeads, uncontacted: uncontactedLeads },
        clients: { total: totalClients },
        workforce: {
          totalEmployees,
          presentToday,
          pendingLeaves,
          openTasks,
        },
        partners: {
          totalApplications,
          activePartners,
        },
      },
    });
  })
);

// ─── 2. EMPLOYEES (/api/v1/admin/employees) ─────────────────────────────────
const createEmployeeSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.string().email("Invalid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  department: z.string().optional().nullable(),
  designation: z.string().optional().nullable(),
  employeeId: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional().default("ACTIVE"),
  requiredDailyHours: z.number().positive().max(24).optional().default(8),
});

adminRouter.get(
  "/employees",
  asyncHandler(async (req: Request, res: Response) => {
    const search = String(req.query.search || "").trim();
    const statusFilter = String(req.query.status || "").trim();
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.max(1, parseInt(String(req.query.limit || "20"), 10));
    const skip = (page - 1) * limit;

    const where: any = {
      userRoles: {
        some: {
          role: {
            name: {
              in: [
                "EMPLOYEE",
                "DEVELOPER",
                "LEAD_DEVELOPER",
                "HR",
                "FINANCE",
                "MANAGER",
                "DEPARTMENT_MANAGER",
              ],
            },
          },
        },
      },
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { designation: { contains: search, mode: "insensitive" } },
      ];
    }

    if (statusFilter) {
      where.status = statusFilter;
    }

    const [employees, total] = await Promise.all([
      db.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          email: true,
          status: true,
          department: true,
          designation: true,
          requiredDailyMinutes: true,
          createdAt: true,
          userRoles: {
            include: { role: true },
          },
        },
      }),
      db.user.count({ where }),
    ]);

    res.status(200).json({
      data: employees,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  })
);

adminRouter.post(
  "/employees",
  asyncHandler(async (req: Request, res: Response) => {
    const data = createEmployeeSchema.parse(req.body);

    const existingUser = await db.user.findUnique({
      where: { email: data.email.toLowerCase().trim() },
    });
    if (existingUser) {
      throw new ApiError(409, "A user with this email address already exists.");
    }

    const passwordHash = await hashPassword(data.password);
    const requiredDailyMinutes = Math.round(data.requiredDailyHours * 60);

    const employeeRole = await db.role.findFirst({
      where: { name: "EMPLOYEE" },
    });

    const user = await db.user.create({
      data: {
        name: data.name.trim(),
        email: data.email.toLowerCase().trim(),
        passwordHash,
        department: data.department || null,
        designation: data.designation || null,
        status: data.status,
        requiredDailyMinutes,
        mustChangePassword: true,
        userRoles: employeeRole
          ? {
              create: {
                roleId: employeeRole.id,
              },
            }
          : undefined,
      },
      select: {
        id: true,
        name: true,
        email: true,
        department: true,
        designation: true,
        status: true,
      },
    });

    res.status(201).json({
      success: true,
      message: "Employee provisioned successfully.",
      user,
    });
  })
);

adminRouter.get(
  "/employees/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await db.user.findUnique({
      where: { id: req.params.id },
      include: {
        userRoles: { include: { role: true } },
      },
    });
    if (!user) throw new ApiError(404, "Employee not found.");

    res.status(200).json({ success: true, employee: user });
  })
);

adminRouter.patch(
  "/employees/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body || {};
    const updated = await db.user.update({
      where: { id: req.params.id },
      data: {
        name: body.name ? String(body.name).trim() : undefined,
        department: body.department !== undefined ? body.department : undefined,
        designation: body.designation !== undefined ? body.designation : undefined,
        status: body.status !== undefined ? body.status : undefined,
        requiredDailyMinutes:
          typeof body.requiredDailyHours === "number"
            ? Math.round(body.requiredDailyHours * 60)
            : undefined,
      },
      select: {
        id: true,
        name: true,
        email: true,
        department: true,
        designation: true,
        status: true,
      },
    });

    res.status(200).json({ success: true, message: "Employee updated successfully.", employee: updated });
  })
);

adminRouter.delete(
  "/employees/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.user.update({
      where: { id: req.params.id },
      data: { status: "INACTIVE" },
    });
    res.status(200).json({ success: true, message: "Employee deactivated successfully." });
  })
);

// ─── 3. ATTENDANCE (/api/v1/admin/attendance) ───────────────────────────────
adminRouter.get(
  "/attendance",
  asyncHandler(async (req: Request, res: Response) => {
    const dateStr = String(req.query.date || "").trim();
    const queryDate = dateStr ? new Date(dateStr) : new Date();

    const startOfDay = new Date(queryDate.getFullYear(), queryDate.getMonth(), queryDate.getDate());
    const endOfDay = new Date(queryDate.getFullYear(), queryDate.getMonth(), queryDate.getDate(), 23, 59, 59, 999);

    const records = await db.attendance.findMany({
      where: {
        date: { gte: startOfDay, lte: endOfDay },
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, department: true, designation: true },
        },
      },
      orderBy: { checkInAt: "asc" },
    });

    res.status(200).json({ success: true, records, date: startOfDay.toISOString() });
  })
);

// ─── 4. LEAVES (/api/v1/admin/leaves) ───────────────────────────────────────
adminRouter.get(
  "/leaves",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const where: any = {};
    if (status) where.status = status;

    const leaves = await db.leaveRequest.findMany({
      where,
      include: {
        user: { select: { id: true, name: true, email: true, department: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, leaves });
  })
);

adminRouter.post(
  "/leaves/:id/approve",
  asyncHandler(async (req: Request, res: Response) => {
    const leave = await db.leaveRequest.update({
      where: { id: req.params.id },
      data: {
        status: "APPROVED",
        approvedById: req.user!.id,
        approvedAt: new Date(),
      },
    });
    res.status(200).json({ success: true, message: "Leave approved successfully.", leave });
  })
);

adminRouter.post(
  "/leaves/:id/reject",
  asyncHandler(async (req: Request, res: Response) => {
    const { reason } = req.body || {};
    const leave = await db.leaveRequest.update({
      where: { id: req.params.id },
      data: {
        status: "REJECTED",
        rejectionReason: reason ? String(reason).trim() : null,
        approvedById: req.user!.id,
        approvedAt: new Date(),
      },
    });
    res.status(200).json({ success: true, message: "Leave rejected.", leave });
  })
);

// ─── 5. WORK REPORTS (/api/v1/admin/work-reports) ───────────────────────────
adminRouter.get(
  "/work-reports",
  asyncHandler(async (req: Request, res: Response) => {
    const reports = await db.workReport.findMany({
      include: {
        user: { select: { id: true, name: true, email: true, department: true } },
      },
      orderBy: { date: "desc" },
      take: 50,
    });
    res.status(200).json({ success: true, reports });
  })
);

// ─── 6. CERTIFICATES (/api/v1/admin/certificates) ───────────────────────────
adminRouter.get(
  "/certificates",
  asyncHandler(async (_req: Request, res: Response) => {
    const certificates = await db.employeeCertificate.findMany({
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: { issuedAt: "desc" },
    });
    res.status(200).json({ success: true, certificates });
  })
);

adminRouter.post(
  "/certificates",
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body || {};
    const certCode = `CERT-${Date.now().toString(36).toUpperCase()}`;

    const cert = await db.employeeCertificate.create({
      data: {
        certificateCode: certCode,
        userId: body.userId,
        title: body.title || "Certificate of Excellence",
        description: body.description || null,
        fileUrl: body.fileUrl || "https://assets.axivontech.in/certificates/placeholder.pdf",
        fileName: body.fileName || "certificate.pdf",
        mimeType: body.mimeType || "application/pdf",
        issuedAt: body.issuedAt ? new Date(body.issuedAt) : new Date(),
      },
    });

    res.status(201).json({ success: true, certificate: cert });
  })
);

// ─── 7. PARTNER LEADS & PROJECTS ───────────────────────────────────────────
adminRouter.get(
  "/partner-leads",
  asyncHandler(async (req: Request, res: Response) => {
    const leads = await db.lead.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.status(200).json({ success: true, leads });
  })
);

adminRouter.get(
  "/partner-projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.project.findMany({
      include: {
        client: { select: { id: true, fullName: true, companyName: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, projects });
  })
);

// ─── 8. ANNOUNCEMENTS (/api/v1/admin/announcements) ─────────────────────────
adminRouter.get(
  "/announcements",
  asyncHandler(async (_req: Request, res: Response) => {
    const announcements = await db.announcement.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        createdBy: { select: { id: true, name: true, email: true } },
      },
    });
    res.status(200).json({ success: true, data: announcements });
  })
);

adminRouter.post(
  "/announcements",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, content, priority, audienceType } = req.body || {};
    if (!title || !content) throw new ApiError(400, "Title and content are required.");

    const announcement = await db.announcement.create({
      data: {
        title: String(title).trim(),
        content: String(content).trim(),
        priority: priority || "NORMAL",
        audienceType: audienceType || "ALL",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, data: announcement });
  })
);

// ─── 9. AUDIT LOGS (/api/v1/admin/audit) ────────────────────────────────────
adminRouter.get(
  "/audit",
  asyncHandler(async (req: Request, res: Response) => {
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "50"), 10)));
    const logs = await db.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
    });
    res.status(200).json({ success: true, logs });
  })
);

// ─── 10. DEPARTMENTS (/api/v1/admin/departments) ───────────────────────────
adminRouter.get(
  "/departments",
  asyncHandler(async (req: Request, res: Response) => {
    const includeInactive = req.query.includeInactive === "true";
    const where = includeInactive ? {} : { status: "ACTIVE" };

    const departments = await db.department.findMany({
      where,
      orderBy: { name: "asc" },
      include: {
        manager: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatarUrl: true,
            designation: true,
            status: true,
          },
        },
      },
    });

    // Compute employee counts
    const departmentsWithCounts = await Promise.all(
      departments.map(async (dept) => {
        const count = await db.user.count({
          where: {
            OR: [
              { department: dept.name },
              { department: dept.code },
            ],
          },
        });
        return {
          ...dept,
          employeeCount: count,
        };
      })
    );

    res.status(200).json({ success: true, departments: departmentsWithCounts });
  })
);

adminRouter.post(
  "/departments",
  asyncHandler(async (req: Request, res: Response) => {
    const { name, code, description } = req.body || {};
    if (!name || !code) throw new ApiError(400, "Department name and code are required.");

    const existing = await db.department.findFirst({
      where: {
        OR: [
          { name: String(name).trim() },
          { code: String(code).trim().toUpperCase() },
        ],
      },
    });
    if (existing) throw new ApiError(409, "A department with this name or code already exists.");

    const department = await db.department.create({
      data: {
        name: String(name).trim(),
        code: String(code).trim().toUpperCase(),
        description: description ? String(description).trim() : null,
        status: "ACTIVE",
      },
    });

    res.status(201).json({ success: true, department });
  })
);

adminRouter.patch(
  "/departments/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { name, code, description, status, managerId } = req.body || {};

    const dept = await db.department.findUnique({ where: { id } });
    if (!dept) throw new ApiError(404, "Department not found.");

    const updated = await db.department.update({
      where: { id },
      data: {
        ...(name ? { name: String(name).trim() } : {}),
        ...(code ? { code: String(code).trim().toUpperCase() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(managerId !== undefined ? { managerId: managerId || null } : {}),
      },
      include: {
        manager: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatarUrl: true,
            designation: true,
            status: true,
          },
        },
      },
    });

    res.status(200).json({ success: true, department: updated });
  })
);

adminRouter.post(
  "/departments/:id/manager",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { name, email, designation, phone, password } = req.body || {};

    const dept = await db.department.findUnique({ where: { id } });
    if (!dept) throw new ApiError(404, "Department not found.");
    if (!name || !email || !password) throw new ApiError(400, "Name, email, and password are required.");

    let user = await db.user.findUnique({ where: { email: String(email).trim().toLowerCase() } });
    if (!user) {
      const passwordHash = await hashPassword(password);
      user = await db.user.create({
        data: {
          name: String(name).trim(),
          email: String(email).trim().toLowerCase(),
          passwordHash,
          phone: phone ? String(phone).trim() : null,
          designation: designation ? String(designation).trim() : "Department Manager",
          department: dept.name,
          status: "ACTIVE",
        },
      });

      const role = await db.role.findFirst({
        where: { name: { in: ["DEPARTMENT_MANAGER", "MANAGER", "EMPLOYEE"] } },
      });
      if (role) {
        await db.userRole.create({
          data: { userId: user.id, roleId: role.id },
        });
      }
    }

    const updatedDept = await db.department.update({
      where: { id },
      data: { managerId: user.id },
      include: {
        manager: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatarUrl: true,
            designation: true,
            status: true,
          },
        },
      },
    });

    res.status(200).json({ success: true, department: updatedDept, manager: user });
  })
);

adminRouter.delete(
  "/departments/:id/manager",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    await db.department.update({
      where: { id },
      data: { managerId: null },
    });
    res.status(200).json({ success: true, message: "Manager unassigned." });
  })
);

// ─── 11. TASKS (/api/v1/admin/tasks) ────────────────────────────────────────
adminRouter.get(
  "/tasks",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const priority = req.query.priority as string | undefined;
    const userId = (req.query.userId || req.query.assignedToId) as string | undefined;
    const projectId = req.query.projectId as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (priority && priority !== "ALL") where.priority = priority;
    if (userId) where.userId = userId;
    if (projectId) where.projectId = projectId;
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { description: { contains: search, mode: "insensitive" } },
      ];
    }

    const tasks = await db.task.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
        comments: {
          include: {
            user: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    res.status(200).json({ success: true, tasks, data: tasks });
  })
);

adminRouter.post(
  "/tasks",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, status, priority, dueDate, userId, assignedToId, projectId, milestoneId } = req.body || {};
    const targetUserId = userId || assignedToId;
    if (!title || !targetUserId) throw new ApiError(400, "Title and assignee are required.");

    const task = await db.task.create({
      data: {
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        status: status || "TODO",
        priority: priority || "MEDIUM",
        dueDate: dueDate ? new Date(dueDate) : null,
        userId: targetUserId,
        projectId: projectId || null,
        milestoneId: milestoneId || null,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
      },
    });

    res.status(201).json({ success: true, task });
  })
);

adminRouter.get(
  "/tasks/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const task = await db.task.findUnique({
      where: { id: req.params.id },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
        comments: {
          include: {
            user: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!task) throw new ApiError(404, "Task not found.");
    res.status(200).json({ success: true, task });
  })
);

adminRouter.patch(
  "/tasks/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, status, priority, dueDate, userId, assignedToId, projectId } = req.body || {};
    const targetUserId = userId || assignedToId;

    const task = await db.task.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(priority ? { priority } : {}),
        ...(dueDate !== undefined ? { dueDate: dueDate ? new Date(dueDate) : null } : {}),
        ...(targetUserId ? { userId: targetUserId } : {}),
        ...(projectId !== undefined ? { projectId: projectId || null } : {}),
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
      },
    });

    res.status(200).json({ success: true, task });
  })
);

adminRouter.delete(
  "/tasks/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.task.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Task deleted." });
  })
);

adminRouter.post(
  "/tasks/:id/comments",
  asyncHandler(async (req: Request, res: Response) => {
    const commentText = req.body?.comment || req.body?.text || req.body?.message;
    if (!commentText) throw new ApiError(400, "Comment text is required.");

    const comment = await db.taskComment.create({
      data: {
        taskId: req.params.id,
        userId: req.user!.id,
        content: String(commentText).trim(),
      },
      include: {
        user: { select: { id: true, name: true } },
      },
    });

    res.status(201).json({ success: true, comment });
  })
);

// ─── 12. PROJECTS (/api/v1/admin/projects) ──────────────────────────────────
adminRouter.get(
  "/projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.project.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        client: { select: { id: true, fullName: true, companyName: true, email: true } },
        milestones: { orderBy: { order: "asc" } },
        paymentRequests: true,
        contracts: true,
      },
    });
    res.status(200).json({ success: true, projects, data: projects });
  })
);

adminRouter.post(
  "/projects",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, name, clientId, description, serviceType, quotedAmount, budget, currency, startDate, dueDate, targetDate, status } = req.body || {};
    const finalTitle = title || name || "Untitled Project";

    const project = await db.project.create({
      data: {
        title: String(finalTitle).trim(),
        clientId: clientId || null,
        description: description ? String(description).trim() : null,
        serviceType: serviceType || "CUSTOM_SOFTWARE",
        quotedAmount: quotedAmount || budget || 0,
        currency: currency || "INR",
        startDate: startDate ? new Date(startDate) : null,
        dueDate: (dueDate || targetDate) ? new Date(dueDate || targetDate) : null,
        status: status || "IN_PROGRESS",
      },
      include: {
        client: { select: { id: true, fullName: true, companyName: true, email: true } },
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.get(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const project = await db.project.findUnique({
      where: { id: req.params.id },
      include: {
        client: true,
        milestones: { orderBy: { order: "asc" } },
        contracts: true,
        paymentRequests: true,
        tasks: {
          include: {
            user: { select: { id: true, name: true } },
          },
        },
        clientActivityLogs: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!project) throw new ApiError(404, "Project not found.");
    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, status, quotedAmount, progressPercentage, qaStatus, dueDate, startDate, clientUserId } = req.body || {};

    const project = await db.project.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(quotedAmount !== undefined ? { quotedAmount: Number(quotedAmount) } : {}),
        ...(progressPercentage !== undefined ? { progressPercentage: Number(progressPercentage) } : {}),
        ...(qaStatus !== undefined ? { qaStatus: qaStatus ? String(qaStatus) : null } : {}),
        ...(dueDate !== undefined ? { dueDate: dueDate ? new Date(dueDate) : null } : {}),
        ...(startDate !== undefined ? { startDate: startDate ? new Date(startDate) : null } : {}),
        ...(clientUserId !== undefined ? { clientUserId: clientUserId || null } : {}),
      },
      include: {
        client: true,
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.delete(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.project.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Project deleted." });
  })
);

// Project Milestones
adminRouter.get(
  "/projects/:id/milestones",
  asyncHandler(async (req: Request, res: Response) => {
    const milestones = await db.projectMilestone.findMany({
      where: { projectId: req.params.id },
      orderBy: { order: "asc" },
    });
    res.status(200).json({ success: true, milestones, data: milestones });
  })
);

adminRouter.post(
  "/projects/:id/milestones",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, paymentAmount, amount, paymentPercentage, percentage, targetDate, dueDate, status } = req.body || {};
    if (!title) throw new ApiError(400, "Milestone title is required.");

    const count = await db.projectMilestone.count({ where: { projectId: req.params.id } });
    const milestone = await db.projectMilestone.create({
      data: {
        projectId: req.params.id,
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        order: count + 1,
        paymentAmount: (paymentAmount || amount) ? Number(paymentAmount || amount) : null,
        paymentPercentage: (paymentPercentage || percentage) ? Number(paymentPercentage || percentage) : null,
        targetDate: (targetDate || dueDate) ? new Date(targetDate || dueDate) : null,
        status: status || "NOT_STARTED",
      },
    });

    res.status(201).json({ success: true, milestone, data: milestone });
  })
);

adminRouter.patch(
  "/projects/:id/milestones/:milestoneId",
  asyncHandler(async (req: Request, res: Response) => {
    const { milestoneId } = req.params;
    const { title, description, paymentAmount, amount, paymentPercentage, percentage, targetDate, dueDate, status } = req.body || {};

    const milestone = await db.projectMilestone.update({
      where: { id: milestoneId },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...((paymentAmount || amount) !== undefined ? { paymentAmount: Number(paymentAmount || amount) } : {}),
        ...((paymentPercentage || percentage) !== undefined ? { paymentPercentage: Number(paymentPercentage || percentage) } : {}),
        ...((targetDate || dueDate) !== undefined ? { targetDate: (targetDate || dueDate) ? new Date(targetDate || dueDate) : null } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, milestone, data: milestone });
  })
);

adminRouter.delete(
  "/projects/:id/milestones/:milestoneId",
  asyncHandler(async (req: Request, res: Response) => {
    await db.projectMilestone.delete({ where: { id: req.params.milestoneId } });
    res.status(200).json({ success: true, message: "Milestone deleted." });
  })
);

// Project Payment Requests
adminRouter.get(
  "/projects/:id/payment-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const paymentRequests = await db.paymentRequest.findMany({
      where: { projectId: req.params.id },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, paymentRequests, data: paymentRequests });
  })
);

adminRouter.post(
  "/projects/:id/payment-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const { label, amount, currency, milestoneId, expiresAt } = req.body || {};
    if (!amount) throw new ApiError(400, "Amount is required.");

    const defaultExpiry = new Date();
    defaultExpiry.setDate(defaultExpiry.getDate() + 14);

    const paymentRequest = await db.paymentRequest.create({
      data: {
        projectId: req.params.id,
        label: label ? String(label).trim() : "Project Milestone Payment",
        amount: Number(amount),
        currency: currency || "INR",
        milestoneId: milestoneId || null,
        expiresAt: expiresAt ? new Date(expiresAt) : defaultExpiry,
        status: "PENDING",
        createdByUserId: req.user!.id,
      },
    });

    res.status(201).json({ success: true, paymentRequest, data: paymentRequest });
  })
);

// ─── 13. CLIENTS (/api/v1/admin/clients) ────────────────────────────────────
adminRouter.get(
  "/clients",
  asyncHandler(async (req: Request, res: Response) => {
    const search = String(req.query.search || "").trim();
    const status = req.query.status as string | undefined;

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { companyName: { contains: search, mode: "insensitive" } },
      ];
    }

    const clients = await db.client.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        projects: {
          select: {
            id: true,
            title: true,
            status: true,
            quotedAmount: true,
          },
        },
        notes: {
          take: 5,
          orderBy: { createdAt: "desc" },
        },
      },
    });

    res.status(200).json({ success: true, clients, data: clients });
  })
);

adminRouter.post(
  "/clients",
  asyncHandler(async (req: Request, res: Response) => {
    const { fullName, email, phone, companyName, address, gstNumber, source, status } = req.body || {};
    if (!fullName || !email || !phone) throw new ApiError(400, "Full name, email, and phone are required.");

    const client = await db.client.create({
      data: {
        fullName: String(fullName).trim(),
        email: String(email).trim().toLowerCase(),
        phone: String(phone).trim(),
        companyName: companyName ? String(companyName).trim() : null,
        address: address ? String(address).trim() : null,
        gstNumber: gstNumber ? String(gstNumber).trim() : null,
        source: source || "MANUAL_ADMIN",
        status: status || "NEW",
        createdByUserId: req.user!.id,
      },
    });

    res.status(201).json({ success: true, client, data: client });
  })
);

adminRouter.get(
  "/clients/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const client = await db.client.findUnique({
      where: { id: req.params.id },
      include: {
        projects: {
          include: {
            milestones: { orderBy: { order: "asc" } },
            paymentRequests: true,
            contracts: true,
          },
        },
        notes: {
          include: {
            author: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "desc" },
        },
        activityLogs: {
          orderBy: { createdAt: "desc" },
          take: 20,
        },
      },
    });
    if (!client) throw new ApiError(404, "Client not found.");
    res.status(200).json({ success: true, client, data: client });
  })
);

adminRouter.patch(
  "/clients/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { fullName, email, phone, companyName, address, gstNumber, status } = req.body || {};

    const client = await db.client.update({
      where: { id: req.params.id },
      data: {
        ...(fullName ? { fullName: String(fullName).trim() } : {}),
        ...(email ? { email: String(email).trim().toLowerCase() } : {}),
        ...(phone ? { phone: String(phone).trim() } : {}),
        ...(companyName !== undefined ? { companyName: companyName ? String(companyName).trim() : null } : {}),
        ...(address !== undefined ? { address: address ? String(address).trim() : null } : {}),
        ...(gstNumber !== undefined ? { gstNumber: gstNumber ? String(gstNumber).trim() : null } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, client, data: client });
  })
);

adminRouter.delete(
  "/clients/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.client.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Client deleted." });
  })
);

adminRouter.post(
  "/clients/:id/notes",
  asyncHandler(async (req: Request, res: Response) => {
    const noteText = req.body?.note || req.body?.content;
    if (!noteText) throw new ApiError(400, "Note content is required.");

    const note = await db.clientNote.create({
      data: {
        clientId: req.params.id,
        authorUserId: req.user!.id,
        note: String(noteText).trim(),
      },
      include: {
        author: { select: { id: true, name: true } },
      },
    });

    res.status(201).json({ success: true, note, data: note });
  })
);

adminRouter.post(
  "/clients/:id/projects",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, name, description, serviceType, quotedAmount, budget, currency, startDate, dueDate } = req.body || {};
    const finalTitle = title || name || "New Client Project";

    const project = await db.project.create({
      data: {
        clientId: req.params.id,
        title: String(finalTitle).trim(),
        description: description ? String(description).trim() : null,
        serviceType: serviceType || "CUSTOM_SOFTWARE",
        quotedAmount: quotedAmount || budget || 0,
        currency: currency || "INR",
        startDate: startDate ? new Date(startDate) : null,
        dueDate: dueDate ? new Date(dueDate) : null,
        status: "IN_PROGRESS",
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/clients/:id/projects/:projectId",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, status, quotedAmount, progressPercentage } = req.body || {};

    const project = await db.project.update({
      where: { id: req.params.projectId },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(status ? { status } : {}),
        ...(quotedAmount !== undefined ? { quotedAmount: Number(quotedAmount) } : {}),
        ...(progressPercentage !== undefined ? { progressPercentage: Number(progressPercentage) } : {}),
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.post(
  "/clients/:id/contracts",
  asyncHandler(async (req: Request, res: Response) => {
    const { projectId, templateUsed, pdfUrl } = req.body || {};

    const contract = await db.contract.create({
      data: {
        projectId: projectId || null,
        templateUsed: templateUsed || "STANDARD_SERVICE_AGREEMENT",
        pdfUrl: pdfUrl || `/contracts/standard-agreement-${Date.now()}.pdf`,
        status: "DRAFT",
      },
    });

    res.status(201).json({ success: true, contract, data: contract });
  })
);

adminRouter.post(
  "/contracts/:id/send",
  asyncHandler(async (req: Request, res: Response) => {
    const contract = await db.contract.update({
      where: { id: req.params.id },
      data: {
        status: "SENT",
        sentAt: new Date(),
      },
    });
    res.status(200).json({ success: true, contract, message: "Contract sent to client." });
  })
);

adminRouter.post(
  "/clients/:id/payment-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const { projectId, label, amount, currency, milestoneId } = req.body || {};
    if (!amount) throw new ApiError(400, "Payment amount is required.");

    const defaultExpiry = new Date();
    defaultExpiry.setDate(defaultExpiry.getDate() + 14);

    const paymentRequest = await db.paymentRequest.create({
      data: {
        projectId: projectId || null,
        label: label ? String(label).trim() : "Invoice Payment Request",
        amount: Number(amount),
        currency: currency || "INR",
        milestoneId: milestoneId || null,
        expiresAt: defaultExpiry,
        status: "PENDING",
        createdByUserId: req.user!.id,
      },
    });

    res.status(201).json({ success: true, paymentRequest, data: paymentRequest });
  })
);

adminRouter.post(
  "/payment-requests/:id/resend",
  asyncHandler(async (req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Payment request reminder resent." });
  })
);

adminRouter.post(
  "/payment-requests/:id/mark-cash-paid",
  asyncHandler(async (req: Request, res: Response) => {
    const updated = await db.paymentRequest.update({
      where: { id: req.params.id },
      data: {
        status: "PAID",
        paymentMode: "CASH",
        paidAt: new Date(),
        cashReceivedById: req.user!.id,
      },
    });
    res.status(200).json({ success: true, paymentRequest: updated, message: "Payment marked as paid in cash." });
  })
);

// ─── 14. REVIEWS (/api/v1/admin/reviews) ────────────────────────────────────
adminRouter.get(
  "/reviews",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const service = req.query.service as string | undefined;

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (service && service !== "ALL") where.service = service;

    const reviews = await db.clientReview.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, reviews, data: reviews });
  })
);

adminRouter.patch(
  "/reviews/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status, isFeatured, rating, reviewText } = req.body || {};

    const review = await db.clientReview.update({
      where: { id: req.params.id },
      data: {
        ...(status ? { status } : {}),
        ...(isFeatured !== undefined ? { isFeatured: Boolean(isFeatured) } : {}),
        ...(rating !== undefined ? { rating: Number(rating) } : {}),
        ...(reviewText ? { reviewText: String(reviewText).trim() } : {}),
      },
    });

    res.status(200).json({ success: true, review, data: review });
  })
);

adminRouter.delete(
  "/reviews/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.clientReview.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Review deleted." });
  })
);

// ─── 15. CALENDAR (/api/v1/admin/calendar) ──────────────────────────────────
adminRouter.get(
  "/calendar",
  asyncHandler(async (req: Request, res: Response) => {
    const year = req.query.year ? parseInt(String(req.query.year), 10) : new Date().getFullYear();

    const holidays = await db.holiday.findMany({
      where: {
        date: {
          gte: new Date(year, 0, 1),
          lte: new Date(year, 11, 31, 23, 59, 59),
        },
      },
      orderBy: { date: "asc" },
    });

    res.status(200).json({
      success: true,
      holidays,
      settings: {
        workingDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        standardHours: 8,
      },
    });
  })
);

adminRouter.post(
  "/calendar/holidays",
  asyncHandler(async (req: Request, res: Response) => {
    const { name, date, category, isOptional, isCompanyHoliday, description } = req.body || {};
    if (!name || !date) throw new ApiError(400, "Holiday name and date are required.");

    const holidayDate = new Date(date);
    const holiday = await db.holiday.create({
      data: {
        name: String(name).trim(),
        date: holidayDate,
        category: category || "PUBLIC_HOLIDAY",
        isOptional: Boolean(isOptional),
        isCompanyHoliday: isCompanyHoliday !== undefined ? Boolean(isCompanyHoliday) : true,
        description: description ? String(description).trim() : null,
        year: holidayDate.getFullYear(),
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, holiday });
  })
);

adminRouter.patch(
  "/calendar/holidays/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { name, date, category, isOptional, isCompanyHoliday, description } = req.body || {};

    const holiday = await db.holiday.update({
      where: { id: req.params.id },
      data: {
        ...(name ? { name: String(name).trim() } : {}),
        ...(date ? { date: new Date(date), year: new Date(date).getFullYear() } : {}),
        ...(category ? { category } : {}),
        ...(isOptional !== undefined ? { isOptional: Boolean(isOptional) } : {}),
        ...(isCompanyHoliday !== undefined ? { isCompanyHoliday: Boolean(isCompanyHoliday) } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
      },
    });

    res.status(200).json({ success: true, holiday });
  })
);

adminRouter.delete(
  "/calendar/holidays/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.holiday.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Holiday deleted." });
  })
);

adminRouter.get(
  "/calendar/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      settings: {
        workingDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        standardHours: 8,
      },
    });
  })
);

adminRouter.patch(
  "/calendar/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Calendar settings updated." });
  })
);

adminRouter.post(
  "/calendar/sync",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Calendar synced successfully." });
  })
);

// ─── 16. DOCUMENTS (/api/v1/admin/documents) ────────────────────────────────
adminRouter.get(
  "/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const category = req.query.category as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = { isArchived: false };
    if (category) where.category = category;
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { description: { contains: search, mode: "insensitive" } },
      ];
    }

    const documents = await db.document.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        uploadedBy: { select: { id: true, name: true, email: true } },
      },
    });

    res.status(200).json({ success: true, documents, data: documents });
  })
);

adminRouter.post(
  "/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, category, fileUrl, visibility, visibilityScope } = req.body || {};
    if (!title || !fileUrl) throw new ApiError(400, "Title and file URL are required.");

    const document = await db.document.create({
      data: {
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        category: category || "COMPANY_POLICY",
        fileUrl: String(fileUrl).trim(),
        visibility: visibility || "COMPANY",
        visibilityScope: visibilityScope ? String(visibilityScope).trim() : null,
        uploadedById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, document });
  })
);

adminRouter.delete(
  "/documents/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.document.update({
      where: { id: req.params.id },
      data: { isArchived: true },
    });
    res.status(200).json({ success: true, message: "Document archived." });
  })
);

adminRouter.post(
  "/documents/:id/archive",
  asyncHandler(async (req: Request, res: Response) => {
    await db.document.update({
      where: { id: req.params.id },
      data: { isArchived: true },
    });
    res.status(200).json({ success: true, message: "Document archived." });
  })
);

// ─── 17. NOTIFICATIONS (/api/v1/admin/notifications) ────────────────────────
adminRouter.get(
  "/notifications",
  asyncHandler(async (req: Request, res: Response) => {
    const notifications = await db.notification.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.status(200).json({ success: true, notifications, data: notifications });
  })
);

adminRouter.get(
  "/notifications/history",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, history: [] });
  })
);

adminRouter.get(
  "/notifications/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      settings: {
        emailNotifications: true,
        inAppNotifications: true,
        taskReminders: true,
        attendanceAlerts: true,
      },
    });
  })
);

adminRouter.patch(
  "/notifications/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Notification preferences saved." });
  })
);

adminRouter.post(
  "/notifications/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Notification preferences saved." });
  })
);

adminRouter.post(
  "/notifications/send",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, message, priority } = req.body || {};
    if (!title || !message) throw new ApiError(400, "Title and message are required.");

    // Broadcast to internal staff
    const users = await db.user.findMany({
      where: { status: "ACTIVE" },
      select: { id: true },
    });

    await Promise.all(
      users.map((u) =>
        db.notification.create({
          data: {
            userId: u.id,
            type: "ANNOUNCEMENT",
            title: String(title).trim(),
            message: String(message).trim(),
            priority: priority || "NORMAL",
          },
        })
      )
    );

    res.status(200).json({ success: true, message: "Broadcast sent." });
  })
);

// ─── 18. PARTNERS & REFERRALS & COMMISSIONS (/api/v1/admin/partners) ─────────
adminRouter.get(
  "/partners",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { phone: { contains: search, mode: "insensitive" } },
      ];
    }

    const partners = await db.partner.findMany({
      where,
      orderBy: { appliedAt: "desc" },
      include: {
        referrals: true,
        commissions: true,
        referredProjects: { select: { id: true, title: true, status: true } },
      },
    });

    res.status(200).json({ success: true, partners, data: partners });
  })
);

adminRouter.patch(
  "/partners/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status } = req.body || {};
    const partner = await db.partner.update({
      where: { id: req.params.id },
      data: {
        status,
        ...(status === "APPROVED" ? { approvedAt: new Date() } : {}),
      },
    });
    res.status(200).json({ success: true, partner });
  })
);

adminRouter.get(
  "/partners/referrals",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (search) {
      where.OR = [
        { prospectName: { contains: search, mode: "insensitive" } },
        { prospectContact: { contains: search, mode: "insensitive" } },
      ];
    }

    const referrals = await db.referral.findMany({
      where,
      orderBy: { submittedAt: "desc" },
      include: {
        partner: { select: { id: true, fullName: true, email: true } },
      },
    });

    res.status(200).json({ success: true, referrals, data: referrals });
  })
);

adminRouter.patch(
  "/partners/referrals/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status } = req.body || {};
    const referral = await db.referral.update({
      where: { id: req.params.id },
      data: { status },
    });
    res.status(200).json({ success: true, referral });
  })
);

adminRouter.post(
  "/partners/referrals/:id/convert",
  asyncHandler(async (req: Request, res: Response) => {
    const referral = await db.referral.findUnique({
      where: { id: req.params.id },
      include: { partner: true },
    });
    if (!referral) throw new ApiError(404, "Referral not found.");

    // Create client
    const client = await db.client.create({
      data: {
        fullName: referral.prospectName,
        email: referral.prospectContact.includes("@") ? referral.prospectContact : `referral-${Date.now()}@inquiry.axivontech.in`,
        phone: referral.prospectContact,
        source: "PARTNER_REFERRAL",
        status: "NEW",
        createdByUserId: req.user!.id,
      },
    });

    // Create project
    const project = await db.project.create({
      data: {
        clientId: client.id,
        title: `${referral.prospectName} - ${referral.serviceNeeded || "Custom Project"}`,
        referredByPartnerId: referral.partnerId,
        status: "IN_PROGRESS",
      },
    });

    // Update referral
    await db.referral.update({
      where: { id: referral.id },
      data: { status: "CONVERTED" },
    });

    res.status(200).json({
      success: true,
      data: { client, project },
    });
  })
);

adminRouter.get(
  "/partners/commissions",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;

    const commissions = await db.commission.findMany({
      where,
      orderBy: { calculatedAt: "desc" },
      include: {
        partner: { select: { id: true, fullName: true, email: true } },
        project: { select: { id: true, title: true } },
      },
    });

    res.status(200).json({ success: true, commissions, data: commissions });
  })
);

adminRouter.patch(
  "/partners/commissions/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { action } = req.body || {};

    const data: Record<string, any> = {};
    if (action === "APPROVE") {
      data.status = "APPROVED";
      data.approvedAt = new Date();
      data.approvedById = req.user!.id;
    } else if (action === "PAY") {
      data.status = "PAID";
    }

    const commission = await db.commission.update({
      where: { id: req.params.id },
      data,
    });

    res.status(200).json({ success: true, commission });
  })
);

// ─── 19. BUSINESS PARTNER APPLICATIONS (/api/v1/admin/business-partner/applications)
adminRouter.get(
  "/business-partner/applications",
  asyncHandler(async (req: Request, res: Response) => {
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "50"), 10)));
    const applications = await db.businessPartnerApplication.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      include: {
        statusHistory: { orderBy: { createdAt: "desc" } },
        meetings: { orderBy: { meetingDate: "asc" } },
      },
    });
    res.status(200).json({ success: true, applications, data: applications });
  })
);

adminRouter.get(
  "/business-partner/applications/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const application = await db.businessPartnerApplication.findUnique({
      where: { id: req.params.id },
      include: {
        statusHistory: { orderBy: { createdAt: "desc" } },
        meetings: { orderBy: { meetingDate: "asc" } },
      },
    });
    if (!application) throw new ApiError(404, "Application not found.");
    res.status(200).json(application);
  })
);

adminRouter.put(
  "/business-partner/applications/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status, reason } = req.body || {};
    const appRecord = await db.businessPartnerApplication.findUnique({ where: { id: req.params.id } });
    if (!appRecord) throw new ApiError(404, "Application not found.");

    await db.businessPartnerApplication.update({
      where: { id: req.params.id },
      data: {
        status,
        decisionReason: reason || null,
        reviewedById: req.user!.id,
        reviewedAt: new Date(),
      },
    });

    await db.applicationStatusHistory.create({
      data: {
        applicationId: req.params.id,
        previousStatus: appRecord.status,
        newStatus: status,
        reason: reason || null,
        changedById: req.user!.id,
      },
    });

    res.status(200).json({ success: true, message: "Application status updated." });
  })
);

adminRouter.get(
  "/business-partner/applications/:id/notes",
  asyncHandler(async (req: Request, res: Response) => {
    const history = await db.applicationStatusHistory.findMany({
      where: { applicationId: req.params.id },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, notes: history });
  })
);

adminRouter.post(
  "/business-partner/applications/:id/notes",
  asyncHandler(async (req: Request, res: Response) => {
    const { note } = req.body || {};
    const appRecord = await db.businessPartnerApplication.findUnique({ where: { id: req.params.id } });
    if (!appRecord) throw new ApiError(404, "Application not found.");

    const entry = await db.applicationStatusHistory.create({
      data: {
        applicationId: req.params.id,
        previousStatus: appRecord.status,
        newStatus: appRecord.status,
        reason: note ? String(note).trim() : "Internal note added",
        changedById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, note: entry });
  })
);

adminRouter.post(
  "/business-partner/applications/:id/meetings",
  asyncHandler(async (req: Request, res: Response) => {
    const { meetingDate, durationMinutes, meetingType, locationOrLink, notes } = req.body || {};
    if (!meetingDate) throw new ApiError(400, "Meeting date is required.");

    const meeting = await db.applicationMeeting.create({
      data: {
        applicationId: req.params.id,
        meetingDate: new Date(meetingDate),
        durationMinutes: durationMinutes ? Number(durationMinutes) : 30,
        meetingType: meetingType || "ONLINE",
        locationOrLink: locationOrLink ? String(locationOrLink).trim() : null,
        notes: notes ? String(notes).trim() : null,
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, meeting });
  })
);

// ─── 20. CAREERS (/api/v1/admin/careers) ────────────────────────────────────
adminRouter.get(
  "/careers/jobs",
  asyncHandler(async (_req: Request, res: Response) => {
    const jobs = await db.jobPosting.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { applications: true } },
      },
    });
    res.status(200).json({ success: true, jobs });
  })
);

adminRouter.post(
  "/careers/jobs",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, department, employmentType, workArrangement, location, experienceLevel, summary, description, responsibilities, qualifications, skills, status, isFeatured } = req.body || {};
    if (!title || !department || !summary || !description) {
      throw new ApiError(400, "Title, department, summary, and description are required.");
    }

    const baseSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

    const job = await db.jobPosting.create({
      data: {
        slug,
        title: String(title).trim(),
        department: String(department).trim(),
        employmentType: employmentType || "Internship",
        workArrangement: workArrangement || "Remote",
        location: location || "Remote (India)",
        experienceLevel: experienceLevel || "0–1 Years / Freshers Welcome",
        summary: String(summary).trim(),
        description: String(description).trim(),
        responsibilities: Array.isArray(responsibilities) ? responsibilities : [],
        qualifications: Array.isArray(qualifications) ? qualifications : [],
        skills: Array.isArray(skills) ? skills : [],
        status: status || "DRAFT",
        isFeatured: Boolean(isFeatured),
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, job });
  })
);

adminRouter.patch(
  "/careers/jobs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, department, employmentType, workArrangement, location, experienceLevel, summary, description, responsibilities, qualifications, skills, status, isFeatured } = req.body || {};

    const job = await db.jobPosting.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(department ? { department: String(department).trim() } : {}),
        ...(employmentType ? { employmentType } : {}),
        ...(workArrangement ? { workArrangement } : {}),
        ...(location ? { location } : {}),
        ...(experienceLevel ? { experienceLevel } : {}),
        ...(summary ? { summary: String(summary).trim() } : {}),
        ...(description ? { description: String(description).trim() } : {}),
        ...(responsibilities !== undefined ? { responsibilities: Array.isArray(responsibilities) ? responsibilities : [] } : {}),
        ...(qualifications !== undefined ? { qualifications: Array.isArray(qualifications) ? qualifications : [] } : {}),
        ...(skills !== undefined ? { skills: Array.isArray(skills) ? skills : [] } : {}),
        ...(status ? { status } : {}),
        ...(isFeatured !== undefined ? { isFeatured: Boolean(isFeatured) } : {}),
      },
    });

    res.status(200).json({ success: true, job });
  })
);

adminRouter.delete(
  "/careers/jobs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.jobPosting.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Job deleted." });
  })
);

adminRouter.get(
  "/careers/applications",
  asyncHandler(async (req: Request, res: Response) => {
    const jobId = req.query.jobId as string | undefined;
    const status = req.query.status as string | undefined;

    const where: Record<string, any> = {};
    if (jobId && jobId !== "ALL") where.jobId = jobId;
    if (status && status !== "ALL") where.status = status;

    const applications = await db.careerApplication.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        job: { select: { id: true, title: true, department: true } },
      },
    });

    res.status(200).json({ success: true, applications, data: applications });
  })
);

adminRouter.patch(
  "/careers/applications/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status, adminNotes, rating } = req.body || {};

    const application = await db.careerApplication.update({
      where: { id: req.params.id },
      data: {
        ...(status ? { status } : {}),
        ...(adminNotes !== undefined ? { adminNotes: adminNotes ? String(adminNotes).trim() : null } : {}),
        ...(rating !== undefined ? { rating: Number(rating) } : {}),
        reviewedById: req.user!.id,
        reviewedAt: new Date(),
      },
    });

    res.status(200).json({ success: true, application });
  })
);

adminRouter.delete(
  "/careers/applications/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.careerApplication.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Application deleted." });
  })
);

adminRouter.get(
  "/careers/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    let setting = await db.careersPageSetting.findUnique({ where: { id: "default" } });
    if (!setting) {
      setting = await db.careersPageSetting.create({
        data: { id: "default", careersPageEnabled: true },
      });
    }
    res.status(200).json({ success: true, setting, settings: setting });
  })
);

adminRouter.patch(
  "/careers/settings",
  asyncHandler(async (req: Request, res: Response) => {
    const updateData = { ...req.body };
    delete updateData.id;

    const setting = await db.careersPageSetting.upsert({
      where: { id: "default" },
      create: { id: "default", ...updateData },
      update: { ...updateData, updatedById: req.user!.id },
    });

    res.status(200).json({ success: true, setting, settings: setting });
  })
);

adminRouter.get(
  "/careers/stats",
  asyncHandler(async (_req: Request, res: Response) => {
    const [
      totalJobs, publishedJobs, draftJobs, closedJobs, archivedJobs,
      totalApps, newApps, underReviewApps, shortlistedApps, interviewApps, selectedApps, rejectedApps
    ] = await Promise.all([
      db.jobPosting.count().catch(() => 0),
      db.jobPosting.count({ where: { status: "PUBLISHED" } }).catch(() => 0),
      db.jobPosting.count({ where: { status: "DRAFT" } }).catch(() => 0),
      db.jobPosting.count({ where: { status: "CLOSED" } }).catch(() => 0),
      db.jobPosting.count({ where: { status: "ARCHIVED" } }).catch(() => 0),
      db.careerApplication.count().catch(() => 0),
      db.careerApplication.count({ where: { status: "NEW" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "UNDER_REVIEW" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "SHORTLISTED" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "INTERVIEW" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "SELECTED" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "REJECTED" } }).catch(() => 0),
    ]);

    const statsData = {
      jobs: {
        total: totalJobs,
        published: publishedJobs,
        draft: draftJobs,
        closed: closedJobs,
        archived: archivedJobs,
      },
      applications: {
        total: totalApps,
        new: newApps,
        underReview: underReviewApps,
        shortlisted: shortlistedApps,
        interview: interviewApps,
        selected: selectedApps,
        rejected: rejectedApps,
      },
      totalJobs,
      publishedJobs,
      draftJobs,
      closedJobs,
      archivedJobs,
      totalApplications: totalApps,
      shortlisted: shortlistedApps,
      underReview: underReviewApps,
    };

    res.status(200).json({
      success: true,
      stats: statsData,
      ...statsData,
    });
  })
);

// ─── 21. SECURITY & CAPTCHA STATUS ──────────────────────────────────────────
adminRouter.get(
  "/security/captcha-status",
  asyncHandler(async (_req: Request, res: Response) => {
    const secretKeyConfigured = Boolean(process.env.RECAPTCHA_SECRET_KEY);
    const siteKeyConfigured = Boolean(process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY);
    res.status(200).json({
      success: true,
      enabled: secretKeyConfigured && siteKeyConfigured,
      configured: secretKeyConfigured,
      siteKey: process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY || null,
    });
  })
);

// ─── 22. CONTENT CMS & PORTFOLIO ────────────────────────────────────────────
adminRouter.get(
  "/content/summary",
  asyncHandler(async (_req: Request, res: Response) => {
    const [articles, portfolio, services, faqs, media] = await Promise.all([
      db.websiteArticle.count(),
      db.portfolioProject.count(),
      db.websiteService.count(),
      db.websiteFaq.count(),
      db.mediaAsset.count(),
    ]);

    res.status(200).json({
      success: true,
      summary: {
        articles,
        portfolio,
        services,
        faqs,
        media,
      },
    });
  })
);

adminRouter.get(
  "/content/settings",
  asyncHandler(async (req: Request, res: Response) => {
    const key = String(req.query.key || "").trim();
    if (!key) throw new ApiError(400, "Setting key is required.");

    const setting = await db.websiteSetting.findUnique({ where: { key } });
    res.status(200).json({ success: true, data: setting?.data || null });
  })
);

adminRouter.put(
  "/content/settings",
  asyncHandler(async (req: Request, res: Response) => {
    const { key, data } = req.body || {};
    if (!key) throw new ApiError(400, "Setting key is required.");

    const setting = await db.websiteSetting.upsert({
      where: { key: String(key).trim() },
      create: {
        key: String(key).trim(),
        data: data || {},
        updatedById: req.user!.id,
      },
      update: {
        data: data || {},
        updatedById: req.user!.id,
      },
    });

    res.status(200).json({ success: true, setting, message: "Settings saved." });
  })
);

adminRouter.get(
  "/content/blog",
  asyncHandler(async (_req: Request, res: Response) => {
    const articles = await db.websiteArticle.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, articles });
  })
);

adminRouter.post(
  "/content/blog",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, excerpt, contentHtml, category, featuredImage, status, featured } = req.body || {};
    if (!title || !featuredImage) throw new ApiError(400, "Title and featured image are required.");

    const baseSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

    const article = await db.websiteArticle.create({
      data: {
        slug,
        title: String(title).trim(),
        excerpt: excerpt ? String(excerpt).trim() : "",
        contentHtml: contentHtml ? String(contentHtml).trim() : "",
        category: category || "Web & Custom Software",
        featuredImage: String(featuredImage).trim(),
        status: status || "DRAFT",
        featured: Boolean(featured),
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, article });
  })
);

adminRouter.patch(
  "/content/blog/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, excerpt, contentHtml, category, featuredImage, status, featured } = req.body || {};

    const article = await db.websiteArticle.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(excerpt !== undefined ? { excerpt: String(excerpt).trim() } : {}),
        ...(contentHtml !== undefined ? { contentHtml: String(contentHtml).trim() } : {}),
        ...(category ? { category } : {}),
        ...(featuredImage ? { featuredImage: String(featuredImage).trim() } : {}),
        ...(status ? { status } : {}),
        ...(featured !== undefined ? { featured: Boolean(featured) } : {}),
      },
    });

    res.status(200).json({ success: true, article });
  })
);

adminRouter.delete(
  "/content/blog/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.websiteArticle.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Article deleted." });
  })
);

adminRouter.get(
  "/content/faqs",
  asyncHandler(async (_req: Request, res: Response) => {
    const faqs = await db.websiteFaq.findMany({
      orderBy: { displayOrder: "asc" },
    });
    res.status(200).json({ success: true, faqs });
  })
);

adminRouter.post(
  "/content/faqs",
  asyncHandler(async (req: Request, res: Response) => {
    const { question, answer, category, page, displayOrder, status } = req.body || {};
    if (!question || !answer) throw new ApiError(400, "Question and answer are required.");

    const faq = await db.websiteFaq.create({
      data: {
        question: String(question).trim(),
        answer: String(answer).trim(),
        category: category || "GENERAL",
        page: page || "GLOBAL",
        displayOrder: displayOrder ? Number(displayOrder) : 0,
        status: status || "PUBLISHED",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, faq });
  })
);

adminRouter.patch(
  "/content/faqs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { question, answer, category, page, displayOrder, status } = req.body || {};

    const faq = await db.websiteFaq.update({
      where: { id: req.params.id },
      data: {
        ...(question ? { question: String(question).trim() } : {}),
        ...(answer ? { answer: String(answer).trim() } : {}),
        ...(category ? { category } : {}),
        ...(page ? { page } : {}),
        ...(displayOrder !== undefined ? { displayOrder: Number(displayOrder) } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, faq });
  })
);

adminRouter.delete(
  "/content/faqs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.websiteFaq.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "FAQ deleted." });
  })
);

adminRouter.get(
  "/content/services",
  asyncHandler(async (_req: Request, res: Response) => {
    const services = await db.websiteService.findMany({
      orderBy: { displayOrder: "asc" },
    });
    res.status(200).json({ success: true, services });
  })
);

adminRouter.post(
  "/content/services",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, shortDescription, heroDescription, icon, badge, displayOrder, status } = req.body || {};
    if (!title || !shortDescription) throw new ApiError(400, "Title and description are required.");

    const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

    const service = await db.websiteService.create({
      data: {
        slug,
        title: String(title).trim(),
        shortDescription: String(shortDescription).trim(),
        heroDescription: heroDescription ? String(heroDescription).trim() : String(shortDescription).trim(),
        icon: icon || "Code",
        badge: badge ? String(badge).trim() : null,
        displayOrder: displayOrder ? Number(displayOrder) : 0,
        status: status || "PUBLISHED",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, service });
  })
);

adminRouter.patch(
  "/content/services/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, shortDescription, heroDescription, icon, badge, displayOrder, status } = req.body || {};

    const service = await db.websiteService.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(shortDescription ? { shortDescription: String(shortDescription).trim() } : {}),
        ...(heroDescription ? { heroDescription: String(heroDescription).trim() } : {}),
        ...(icon ? { icon } : {}),
        ...(badge !== undefined ? { badge: badge ? String(badge).trim() : null } : {}),
        ...(displayOrder !== undefined ? { displayOrder: Number(displayOrder) } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, service });
  })
);

adminRouter.delete(
  "/content/services/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.websiteService.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Service deleted." });
  })
);

adminRouter.get(
  "/content/media",
  asyncHandler(async (_req: Request, res: Response) => {
    const assets = await db.mediaAsset.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, assets });
  })
);

adminRouter.post(
  "/content/media",
  asyncHandler(async (req: Request, res: Response) => {
    const { filename, originalName, url, fileType, fileSize, altText } = req.body || {};
    if (!url) throw new ApiError(400, "Media URL is required.");

    const asset = await db.mediaAsset.create({
      data: {
        filename: filename || `asset-${Date.now()}`,
        originalName: originalName || filename || "upload",
        url: String(url).trim(),
        fileType: fileType || "image/jpeg",
        fileSize: fileSize ? Number(fileSize) : 0,
        altText: altText ? String(altText).trim() : null,
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, asset, data: asset });
  })
);

adminRouter.post(
  "/content/media/upload",
  asyncHandler(async (req: Request, res: Response) => {
    const { url, filename } = req.body || {};
    const asset = await db.mediaAsset.create({
      data: {
        filename: filename || `asset-${Date.now()}`,
        originalName: filename || "uploaded-file",
        url: String(url || "/uploads/placeholder.jpg").trim(),
        fileType: "image/jpeg",
        fileSize: 1024,
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, asset, data: asset });
  })
);

adminRouter.patch(
  "/content/media/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { altText, caption } = req.body || {};
    const asset = await db.mediaAsset.update({
      where: { id: req.params.id },
      data: {
        ...(altText !== undefined ? { altText: altText ? String(altText).trim() : null } : {}),
        ...(caption !== undefined ? { caption: caption ? String(caption).trim() : null } : {}),
      },
    });
    res.status(200).json({ success: true, asset });
  })
);

adminRouter.delete(
  "/content/media/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.mediaAsset.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Media asset deleted." });
  })
);

// Portfolio & Demo Projects
adminRouter.get(
  "/portfolio-projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.portfolioProject.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, projects, data: projects });
  })
);

adminRouter.post(
  "/portfolio-projects",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, liveUrl, status, featured, projectType } = req.body || {};
    if (!title || !shortDescription) throw new ApiError(400, "Title and short description are required.");

    const baseSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

    const project = await db.portfolioProject.create({
      data: {
        slug,
        title: String(title).trim(),
        category: category || "Enterprise Software",
        industry: industry || "Technology",
        shortDescription: String(shortDescription).trim(),
        fullDescription: fullDescription ? String(fullDescription).trim() : String(shortDescription).trim(),
        thumbnail: thumbnail ? String(thumbnail).trim() : null,
        coverImage: coverImage ? String(coverImage).trim() : null,
        liveUrl: liveUrl ? String(liveUrl).trim() : null,
        status: status || "PUBLISHED",
        featured: Boolean(featured),
        projectType: projectType || "COMPLETED",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/portfolio-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, liveUrl, status, featured, projectType } = req.body || {};

    const project = await db.portfolioProject.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(category ? { category } : {}),
        ...(industry ? { industry } : {}),
        ...(shortDescription ? { shortDescription: String(shortDescription).trim() } : {}),
        ...(fullDescription ? { fullDescription: String(fullDescription).trim() } : {}),
        ...(thumbnail !== undefined ? { thumbnail: thumbnail ? String(thumbnail).trim() : null } : {}),
        ...(coverImage !== undefined ? { coverImage: coverImage ? String(coverImage).trim() : null } : {}),
        ...(liveUrl !== undefined ? { liveUrl: liveUrl ? String(liveUrl).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(featured !== undefined ? { featured: Boolean(featured) } : {}),
        ...(projectType ? { projectType } : {}),
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.delete(
  "/portfolio-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.portfolioProject.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Project deleted." });
  })
);

// Demo projects alias
adminRouter.get(
  "/demo-projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.portfolioProject.findMany({
      where: { projectType: "DEMO" },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, projects, data: projects });
  })
);

adminRouter.post(
  "/demo-projects",
  asyncHandler(async (req: Request, res: Response) => {
    req.body.projectType = "DEMO";
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, demoUrl, liveUrl, status, featured } = req.body || {};
    if (!title || !shortDescription) throw new ApiError(400, "Title and short description are required.");

    const baseSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

    const project = await db.portfolioProject.create({
      data: {
        slug,
        title: String(title).trim(),
        category: category || "Interactive Demo",
        industry: industry || "Technology",
        shortDescription: String(shortDescription).trim(),
        fullDescription: fullDescription ? String(fullDescription).trim() : String(shortDescription).trim(),
        thumbnail: thumbnail ? String(thumbnail).trim() : null,
        coverImage: coverImage ? String(coverImage).trim() : null,
        demoUrl: demoUrl ? String(demoUrl).trim() : null,
        liveUrl: liveUrl ? String(liveUrl).trim() : null,
        status: status || "PUBLISHED",
        featured: Boolean(featured),
        projectType: "DEMO",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/demo-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, demoUrl, liveUrl, status, featured } = req.body || {};

    const project = await db.portfolioProject.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(category ? { category } : {}),
        ...(industry ? { industry } : {}),
        ...(shortDescription ? { shortDescription: String(shortDescription).trim() } : {}),
        ...(fullDescription ? { fullDescription: String(fullDescription).trim() } : {}),
        ...(thumbnail !== undefined ? { thumbnail: thumbnail ? String(thumbnail).trim() : null } : {}),
        ...(coverImage !== undefined ? { coverImage: coverImage ? String(coverImage).trim() : null } : {}),
        ...(demoUrl !== undefined ? { demoUrl: demoUrl ? String(demoUrl).trim() : null } : {}),
        ...(liveUrl !== undefined ? { liveUrl: liveUrl ? String(liveUrl).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(featured !== undefined ? { featured: Boolean(featured) } : {}),
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.delete(
  "/demo-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.portfolioProject.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Demo project deleted." });
  })
);
