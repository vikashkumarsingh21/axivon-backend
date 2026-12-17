import { Router } from "express";
import { requireAuth, blockCompletedInternWrites } from "../../middleware/auth";
import { asyncHandler } from "../../middleware/error";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/api-error";
import { z } from "zod";
import {
  getUserProfileSettings,
  updateUserProfileSettings,
  requestEmailChange,
  cancelPendingEmailChange,
  ensureAllowedProfileRole,
} from "@/lib/services/profile-settings.service";
export const accountRouter = Router();

accountRouter.get(
  "/me/profile",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    ensureAllowedProfileRole(req.user!.role);

    const profile = await getUserProfileSettings(req.user!.id);
    return res.json({ success: true, profile });
  }),
);

accountRouter.patch(
  "/me/profile",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    ensureAllowedProfileRole(req.user!.role);

    const body = req.body;
    const ipAddress = req.ip || "unknown-ip";
    const userAgent = req.get("user-agent") || "unknown";

    const updatedProfile = await updateUserProfileSettings(req.user!.id, body, {
      ipAddress,
      userAgent,
    });

    return res.json({
      success: true,
      message: "Profile information updated successfully",
      profile: updatedProfile,
    });
  }),
);

accountRouter.post(
  "/me/profile/email-change/request",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    ensureAllowedProfileRole(req.user!.role);

    const body = req.body;
    const ipAddress = req.ip || "unknown-ip";
    const userAgent = req.get("user-agent") || "unknown";

    const result = await requestEmailChange(req.user!.id, body, {
      ipAddress,
      userAgent,
    });

    return res.json(result);
  }),
);

accountRouter.post(
  "/me/profile/email-change/cancel",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    ensureAllowedProfileRole(req.user!.role);

    const ipAddress = req.ip || "unknown-ip";
    const userAgent = req.get("user-agent") || "unknown";

    const result = await cancelPendingEmailChange(req.user!.id, {
      ipAddress,
      userAgent,
    });

    return res.json(result);
  }),
);

accountRouter.get(
  ["/me/preferences", "/preferences"],
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const pref = await db.userPreference.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        emailNotifications: true,
        inAppNotifications: true,
        timezone: "UTC",
        theme: "dark",
      },
    });

    return res.json({ data: pref });
  }),
);

accountRouter.patch(
  ["/me/preferences", "/preferences"],
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const body = req.body;
    const updated = await db.userPreference.upsert({
      where: { userId },
      update: {
        emailNotifications: body.emailNotifications ?? undefined,
        inAppNotifications: body.inAppNotifications ?? undefined,
        timezone: body.timezone ?? undefined,
        theme: body.theme ?? undefined,
      },
      create: {
        userId,
        emailNotifications: body.emailNotifications ?? true,
        inAppNotifications: body.inAppNotifications ?? true,
        timezone: body.timezone || "UTC",
        theme: body.theme || "dark",
      },
    });

    return res.json({ data: updated });
  }),
);

accountRouter.get(
  "/me/notifications",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const { searchParams } = new URL(req.url, "http://localhost");
    const page = Math.max(1, parseInt(searchParams.get("page") || "1") || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number.parseInt(searchParams.get("limit") || "20") || 20),
    );
    const unreadOnly = searchParams.get("unread") === "true";
    const skip = (page - 1) * limit;

    const where: any = { userId };
    if (unreadOnly) where.isRead = false;

    const [notifications, total, unreadCount] = await Promise.all([
      db.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      db.notification.count({ where }),
      db.notification.count({ where: { userId, isRead: false } }),
    ]);

    return res.json({
      data: notifications,
      meta: {
        total,
        unreadCount,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    });
  }),
);

accountRouter.get(
  "/me/notification-preferences",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const pref = await db.userPreference.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        emailNotifications: true,
        inAppNotifications: true,
        timezone: "Asia/Kolkata",
        theme: "dark",
      },
    });

    // Load granular preferences if configured
    let granularPrefs = {
      attendanceReminders: true,
      workReportReminders: true,
      taskReminders: true,
      announcements: true,
      pushNotifications: true,
    };

    try {
      const extraSetting = await db.organizationSetting.findUnique({
        where: { key: `user_pref_granular:${userId}` },
      });
      if (extraSetting?.value && typeof extraSetting.value === "object") {
        granularPrefs = { ...granularPrefs, ...(extraSetting.value as any) };
      }
    } catch {
      // Ignored, fallback to defaults
    }

    return res.json({
      success: true,
      data: {
        emailNotifications: pref.emailNotifications,
        inAppNotifications: pref.inAppNotifications,
        timezone: pref.timezone || "Asia/Kolkata",
        ...granularPrefs,
      },
    });
  }),
);

accountRouter.patch(
  "/me/notification-preferences",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const body = req.body;

    // Update base UserPreference
    const updatedPref = await db.userPreference.upsert({
      where: { userId },
      update: {
        emailNotifications:
          body.emailNotifications !== undefined
            ? !!body.emailNotifications
            : undefined,
        inAppNotifications:
          body.inAppNotifications !== undefined
            ? !!body.inAppNotifications
            : undefined,
        timezone: body.timezone || undefined,
      },
      create: {
        userId,
        emailNotifications: body.emailNotifications ?? true,
        inAppNotifications: body.inAppNotifications ?? true,
        timezone: body.timezone || "Asia/Kolkata",
      },
    });

    // Update granular preferences
    const granularData: Record<string, boolean> = {};
    if (body.attendanceReminders !== undefined)
      granularData.attendanceReminders = !!body.attendanceReminders;
    if (body.workReportReminders !== undefined)
      granularData.workReportReminders = !!body.workReportReminders;
    if (body.taskReminders !== undefined)
      granularData.taskReminders = !!body.taskReminders;
    if (body.announcements !== undefined)
      granularData.announcements = !!body.announcements;
    if (body.pushNotifications !== undefined)
      granularData.pushNotifications = !!body.pushNotifications;

    if (Object.keys(granularData).length > 0) {
      const existing = await db.organizationSetting.findUnique({
        where: { key: `user_pref_granular:${userId}` },
      });
      const merged = {
        attendanceReminders: true,
        workReportReminders: true,
        taskReminders: true,
        announcements: true,
        pushNotifications: true,
        ...((existing?.value as any) || {}),
        ...granularData,
      };

      await db.organizationSetting.upsert({
        where: { key: `user_pref_granular:${userId}` },
        create: {
          key: `user_pref_granular:${userId}`,
          value: merged as any,
        },
        update: {
          value: merged as any,
        },
      });
    }

    return res.json({
      success: true,
      message: "Notification preferences updated successfully",
      data: {
        emailNotifications: updatedPref.emailNotifications,
        inAppNotifications: updatedPref.inAppNotifications,
        timezone: updatedPref.timezone,
        ...granularData,
      },
    });
  }),
);
const createReminderSchema = z.object({
  title: z.string().min(1, "Title is required"),
  description: z.string().optional(),
  dueAt: z.coerce.date(),
  type: z
    .enum(["TASK", "LEAVE", "APPROVAL", "DOCUMENT", "CUSTOM"])
    .optional()
    .default("CUSTOM"),
});

accountRouter.get(
  "/reminders",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const reminders = await db.reminder.findMany({
      where: { userId },
      orderBy: [{ status: "asc" }, { dueAt: "asc" }],
    });

    return res.json({ data: reminders });
  }),
);

accountRouter.post(
  "/reminders",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const body = req.body;
    const data = createReminderSchema.parse(body);

    const reminder = await db.reminder.create({
      data: {
        userId,
        title: data.title,
        description: data.description || null,
        dueAt: new Date(data.dueAt),
        type: data.type,
        status: "PENDING",
      },
    });

    return res.status(201).json({ data: reminder });
  }),
);

accountRouter.patch(
  "/reminders/:id",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    const { id } = req.params;

    const reminder = await db.reminder.findUnique({ where: { id } });
    if (!reminder) throw new ApiError(404, "Reminder not found");
    if (reminder.userId !== userId)
      throw new ApiError(403, "Forbidden: IDOR protection");

    const body = req.body;
    const updated = await db.reminder.update({
      where: { id },
      data: {
        status: body.status || "COMPLETED",
        completedAt:
          (body.status || "COMPLETED") === "COMPLETED" ? new Date() : null,
      },
    });

    return res.json({ data: updated });
  }),
);

accountRouter.delete(
  "/reminders/:id",
  requireAuth,
  blockCompletedInternWrites,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    const { id } = req.params;

    const reminder = await db.reminder.findUnique({ where: { id } });
    if (!reminder) throw new ApiError(404, "Reminder not found");
    if (reminder.userId !== userId)
      throw new ApiError(403, "Forbidden: IDOR protection");

    await db.reminder.delete({ where: { id } });
    return res.json({ success: true });
  }),
);

accountRouter.get(
  "/search",
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    const userRole = req.user!.role;
    if (!userId) throw new ApiError(401, "Unauthorized");

    const { searchParams } = new URL(req.url, "http://localhost");
    const query = (searchParams.get("q") || "").trim();
    if (!query || query.length < 2) {
      return res.json({ data: [] });
    }

    const results: any[] = [];
    const mode = "insensitive" as const;
    const take = 5;

    const isAdmin = ["ADMIN", "FOUNDER", "CO_FOUNDER"].includes(userRole || "");

    // 1. Tasks
    const taskWhere: any = {
      OR: [
        { title: { contains: query, mode } },
        { description: { contains: query, mode } },
      ],
    };
    if (!isAdmin) taskWhere.userId = userId;
    const tasks = await db.task.findMany({
      where: taskWhere,
      take,
      select: { id: true, title: true, status: true },
    });
    tasks.forEach((t) =>
      results.push({
        type: "Task",
        id: t.id,
        title: t.title,
        subtitle: t.status,
        link: isAdmin ? "/admin/tasks" : "/employee/tasks",
      }),
    );

    // 2. Announcements (PUBLISHED only for employees)
    const annWhere: any = {
      OR: [
        { title: { contains: query, mode } },
        { content: { contains: query, mode } },
      ],
    };
    if (!isAdmin) {
      annWhere.status = "PUBLISHED";
      annWhere.AND = [
        {
          OR: [
            { audienceType: "ALL" },
            { audienceType: "ROLE", audienceScope: userRole },
            ...(req.user!.department
              ? [
                  {
                    audienceType: "DEPARTMENT",
                    audienceScope: req.user!.department,
                  },
                ]
              : []),
          ],
        },
      ];
    }
    const announcements = await db.announcement.findMany({
      where: annWhere,
      take,
      select: { id: true, title: true, status: true, createdAt: true },
    });
    announcements.forEach((a) =>
      results.push({
        type: "Announcement",
        id: a.id,
        title: a.title,
        subtitle: a.status,
        link: isAdmin ? "/admin/announcements" : "/employee/announcements",
      }),
    );

    // 3. Employees (admin only)
    if (isAdmin) {
      const users = await db.user.findMany({
        where: {
          OR: [
            { name: { contains: query, mode } },
            { email: { contains: query, mode } },
            { department: { contains: query, mode } },
          ],
        },
        take,
        select: { id: true, name: true, email: true, department: true },
      });
      users.forEach((u) =>
        results.push({
          type: "Employee",
          id: u.id,
          title: u.name,
          subtitle: u.email,
          link: `/admin/employees`,
        }),
      );

      // 4. Projects
      const projects = await db.project.findMany({
        where: {
          OR: [
            { name: { contains: query, mode } },
            { description: { contains: query, mode } },
          ],
        },
        take,
        select: { id: true, name: true, status: true },
      });
      projects.forEach((p) =>
        results.push({
          type: "Project",
          id: p.id,
          title: p.name,
          subtitle: p.status,
          link: "/admin/projects",
        }),
      );

      // 5. Leads (CRM)
      const leads = await db.lead.findMany({
        where: {
          OR: [
            { name: { contains: query, mode } },
            { email: { contains: query, mode } },
            { companyName: { contains: query, mode } },
          ],
        },
        take,
        select: { id: true, name: true, companyName: true, status: true },
      });
      leads.forEach((l) =>
        results.push({
          type: "Lead",
          id: l.id,
          title: l.name,
          subtitle: l.companyName || l.status,
          link: `/admin/crm/leads/${l.id}`,
        }),
      );

      // 6. Clients (CRM)
      const clients = await db.crmClient.findMany({
        where: {
          OR: [
            { companyName: { contains: query, mode } },
            { contactName: { contains: query, mode } },
            { email: { contains: query, mode } },
            { industry: { contains: query, mode } },
          ],
        },
        take,
        select: {
          id: true,
          companyName: true,
          contactName: true,
          email: true,
          industry: true,
        },
      });
      clients.forEach((c) =>
        results.push({
          type: "Client",
          id: c.id,
          title: c.companyName,
          subtitle: c.industry || c.contactName,
          link: `/admin/clients/${c.id}`,
        }),
      );

      // 7. Opportunities (CRM)
      const opportunities = await db.opportunity.findMany({
        where: {
          OR: [
            { name: { contains: query, mode } },
            { description: { contains: query, mode } },
          ],
        },
        take,
        select: { id: true, name: true, stage: true, value: true },
      });
      opportunities.forEach((o) =>
        results.push({
          type: "Opportunity",
          id: o.id,
          title: o.name,
          subtitle: o.stage,
          link: `/admin/crm/pipeline`,
        }),
      );

      // 8. Documents
      const documents = await db.document.findMany({
        where: {
          isArchived: false,
          OR: [
            { title: { contains: query, mode } },
            { description: { contains: query, mode } },
          ],
        },
        take,
        select: { id: true, title: true, mimeType: true, visibility: true },
      });
      documents.forEach((d) =>
        results.push({
          type: "Document",
          id: d.id,
          title: d.title,
          subtitle: d.mimeType || d.visibility,
          link: `/admin/documents`,
        }),
      );
    } else {
      // 3. User's Assigned Projects
      const userProjects = await db.project.findMany({
        where: {
          OR: [
            { members: { some: { userId } } },
            { tasks: { some: { userId } } },
          ],
          AND: [
            {
              OR: [
                { name: { contains: query, mode } },
                { description: { contains: query, mode } },
              ],
            },
          ],
        },
        take,
        select: { id: true, name: true, status: true },
      });
      userProjects.forEach((p) =>
        results.push({
          type: "Project",
          id: p.id,
          title: p.name,
          subtitle: p.status,
          link: "/employee/projects",
        }),
      );

      // 4. Company & Department Documents
      const accessibleDocs = await db.document.findMany({
        where: {
          isArchived: false,
          AND: [
            {
              OR: [
                { visibility: "COMPANY" },
                ...(req.user!.department
                  ? [
                      {
                        visibility: "DEPARTMENT",
                        visibilityScope: req.user!.department,
                      },
                    ]
                  : []),
              ],
            },
          ],
          OR: [
            { title: { contains: query, mode } },
            { description: { contains: query, mode } },
          ],
        },
        take,
        select: { id: true, title: true, category: true },
      });
      accessibleDocs.forEach((d) =>
        results.push({
          type: "Document",
          id: d.id,
          title: d.title,
          subtitle: d.category.replace("_", " "),
          link: "/employee/documents",
        }),
      );
    }

    return res.json({ data: results, count: results.length });
  }),
);
