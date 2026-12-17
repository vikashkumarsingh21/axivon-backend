import { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole, blockCompletedInternWrites } from "../../middleware/auth";
import {
  requireEmployee,
  getCompanyCalendarDate,
  getCompanyDateString,
  getCompanyTimezone,
} from "../../lib/api/foundation";
import { AttendanceService } from "../../lib/services/attendance.service";
import { closeStaleAttendance, getEmployeeUnregularizedMissedCheckouts } from "../../lib/attendance/stale-attendance";
import { hashPassword, verifyPassword } from "../../lib/auth/password";
import { isSameCalendarDay } from "../../lib/date-utils";
import { getLeaveBalancesSummary } from "../../lib/leave/balance";

export const employeeRouter = Router();

// Protect all employee endpoints with authentication and workforce role enforcement
employeeRouter.use(requireAuth);
employeeRouter.use(
  requireRole(
    "EMPLOYEE",
    "DEVELOPER",
    "LEAD_DEVELOPER",
    "HR",
    "FINANCE",
    "DEPARTMENT_MANAGER",
    "MANAGER",
    "EXECUTIVE",
    "ADMIN",
    "FOUNDER",
    "CO_FOUNDER",
    "USER"
  )
);
employeeRouter.use(blockCompletedInternWrites);

// ─── 1. DASHBOARD (GET /api/v1/employee/dashboard) ──────────────────────────
employeeRouter.get(
  "/dashboard",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);

    const now = new Date();
    const today = getCompanyCalendarDate();

    await closeStaleAttendance(now, { userId: user.id }).catch((err) => {
      console.warn("[closeStaleAttendance warning]:", err);
    });

    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
    const fourteenDaysAhead = new Date(today.getTime() + 14 * 24 * 60 * 60 * 1000);

    const dayOfWeek = today.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(today);
    monday.setDate(monday.getDate() + diffToMonday);
    monday.setHours(0, 0, 0, 0);

    const [
      attendances,
      workReports,
      weekWorkReports,
      allUserTasksRaw,
      pendingLeaveCount,
      upcomingApprovedLeave,
      unreadNotifs,
      recentAnnouncements,
      upcomingHolidays,
      leaveBalances,
    ] = await Promise.all([
      db.attendance.findMany({
        where: {
          userId: user.id,
          OR: [
            { date: { gte: yesterday, lte: tomorrow } },
            { checkInAt: { gte: yesterday, lte: tomorrow } },
          ],
        },
        include: { breaks: true },
        orderBy: { date: "desc" },
      }),
      db.workReport.findMany({
        where: { userId: user.id, date: { gte: yesterday, lte: tomorrow } },
        orderBy: { date: "desc" },
      }),
      db.workReport.findMany({
        where: { userId: user.id, date: { gte: monday } },
        orderBy: { date: "desc" },
      }),
      db.task.findMany({
        where: { userId: user.id },
        select: {
          id: true,
          title: true,
          status: true,
          priority: true,
          dueDate: true,
          createdAt: true,
        },
        orderBy: [{ dueDate: "asc" }, { priority: "desc" }],
      }),
      db.leaveRequest.count({
        where: { userId: user.id, status: "PENDING" },
      }),
      db.leaveRequest.findFirst({
        where: {
          userId: user.id,
          status: "APPROVED",
          startDate: { gte: today },
        },
        orderBy: { startDate: "asc" },
      }),
      db.notification.findMany({
        where: { userId: user.id, isRead: false },
        orderBy: { createdAt: "desc" },
        take: 5,
      }),
      db.announcement.findMany({
        orderBy: { createdAt: "desc" },
        take: 5,
        include: {
          reads: { where: { userId: user.id } },
        },
      }),
      db.holiday.findMany({
        where: { date: { gte: today, lte: fourteenDaysAhead } },
        orderBy: { date: "asc" },
      }),
      getLeaveBalancesSummary(user.id, today.getFullYear()),
    ]);

    const activeTasks = allUserTasksRaw.filter((t) => t.status !== "COMPLETED");
    const todayAttendance = attendances.find((a) => isSameCalendarDay(a.date, today)) || null;
    const todayReport = workReports.find((r) => isSameCalendarDay(r.date, today)) || null;

    res.status(200).json({
      success: true,
      data: {
        profile: {
          id: user.id,
          name: user.name,
          email: user.email,
          department: user.department,
          designation: user.designation,
          employeeId: user.employeeId,
          role: user.role,
        },
        attendance: {
          today: todayAttendance,
          isCheckedIn: !!todayAttendance?.checkInAt && !todayAttendance?.checkOutAt,
        },
        workReport: {
          todaySubmitted: !!todayReport,
          today: todayReport,
          weekCount: weekWorkReports.length,
        },
        tasks: {
          activeCount: activeTasks.length,
          items: activeTasks.slice(0, 10),
        },
        leave: {
          pendingCount: pendingLeaveCount,
          upcoming: upcomingApprovedLeave,
          balances: leaveBalances,
        },
        notifications: unreadNotifs,
        announcements: recentAnnouncements,
        holidays: upcomingHolidays,
      },
    });
  })
);

// ─── 2. ATTENDANCE (GET & POST /api/v1/employee/attendance) ─────────────────
employeeRouter.get(
  "/attendance",
  asyncHandler(async (req: Request, res: Response) => {
    const { user } = await requireEmployee(req);
    const timezone = await getCompanyTimezone();
    const policy = await AttendanceService.getPolicy();
    const requiredMinutes = user.requiredDailyMinutes || policy.defaultRequiredMinutes || 480;

    const view = req.query.view as string | undefined;
    const now = new Date();
    const todayCalendarDate = getCompanyCalendarDate(now, timezone);

    await closeStaleAttendance(now, { userId: user.id });
    const unregularizedMissedCheckouts = await getEmployeeUnregularizedMissedCheckouts(user.id);

    const records = await db.attendance.findMany({
      where: { userId: user.id },
      include: {
        breaks: { orderBy: { startTime: "asc" } },
        regularization: true,
      },
      orderBy: [{ date: "desc" }, { checkInAt: "desc" }],
      take: 90,
    });

    const todayRecord = records.find(
      (r) => isSameCalendarDay(r.date, todayCalendarDate) || (r.checkInAt && isSameCalendarDay(r.checkInAt, todayCalendarDate))
    );
    const activeSession = todayRecord && !todayRecord.checkOutAt && !!todayRecord.checkInAt ? todayRecord : null;

    const dayOfWeek = todayCalendarDate.getUTCDay();
    const isWeeklyOff = Array.isArray(policy?.weeklyOffDays)
      ? policy.weeklyOffDays.includes(dayOfWeek)
      : false;

    const todayCalc = AttendanceService.calculateDay({
      checkInAt: todayRecord?.checkInAt || null,
      checkOutAt: todayRecord?.checkOutAt || null,
      breaks: todayRecord?.breaks || [],
      requiredDailyMinutes: todayRecord?.requiredDailyMinutes || requiredMinutes,
      policy,
      isLeave: false,
      isHoliday: false,
      isWeeklyOff,
      referenceTime: now,
    });

    const ongoingBreak = todayRecord?.breaks?.find((b) => !b.endTime);
    const liveTimer = {
      isWorking: todayCalc.isWorking,
      isOnBreak: todayCalc.isOnBreak,
      activeBreak: ongoingBreak
        ? {
            id: ongoingBreak.id,
            startTime: ongoingBreak.startTime,
            type: ongoingBreak.type,
            elapsedSeconds: Math.max(0, Math.floor((now.getTime() - new Date(ongoingBreak.startTime).getTime()) / 1000)),
          }
        : null,
      checkInAt: todayRecord?.checkInAt || null,
      checkOutAt: todayRecord?.checkOutAt || null,
      serverTime: now.toISOString(),
      netMinutes: todayCalc.netMinutes,
      breakMinutes: todayCalc.breakMinutes,
      requiredMinutes: todayRecord?.requiredDailyMinutes || requiredMinutes,
      remainingMinutes: todayCalc.remainingMinutes,
      status: todayRecord?.checkInAt ? (activeSession ? "IN_PROGRESS" : todayCalc.completionStatus) : "NOT_STARTED",
    };

    if (view === "live") {
      res.status(200).json({ success: true, live: liveTimer, data: liveTimer });
      return;
    }

    res.status(200).json({
      success: true,
      live: liveTimer,
      records,
      unregularizedMissedCheckouts,
    });
  })
);

const attendanceActionSchema = z.object({
  action: z.enum(["check-in", "check-out", "break-start", "break-end"]),
  breakType: z.enum(["LUNCH", "TEA", "SHORT_BREAK", "PERSONAL", "OTHER"]).optional().default("LUNCH"),
  notes: z.string().max(500).optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  deviceInfo: z.string().max(255).optional(),
});

employeeRouter.post(
  "/attendance",
  asyncHandler(async (req: Request, res: Response) => {
    const { user } = await requireEmployee(req);
    const body = attendanceActionSchema.parse(req.body);

    const now = new Date();
    const today = getCompanyCalendarDate(now);

    let record = await db.attendance.findFirst({
      where: {
        userId: user.id,
        date: today,
      },
      include: { breaks: true },
    });

    if (body.action === "check-in") {
      if (record && record.checkInAt) {
        throw new ApiError(400, "Already checked in for today.");
      }
      if (!record) {
        record = await db.attendance.create({
          data: {
            userId: user.id,
            date: today,
            checkInAt: now,
            status: "PRESENT",
          },
          include: { breaks: true },
        });
      } else {
        record = await db.attendance.update({
          where: { id: record.id },
          data: { checkInAt: now, status: "PRESENT" },
          include: { breaks: true },
        });
      }
      res.status(200).json({ success: true, message: "Checked in successfully.", record });
      return;
    }

    if (!record || !record.checkInAt) {
      throw new ApiError(400, "You must check in before performing other attendance actions.");
    }

    if (body.action === "check-out") {
      if (record.checkOutAt) {
        throw new ApiError(400, "Already checked out for today.");
      }
      // Close open breaks if any
      const openBreak = record.breaks.find((b) => !b.endTime);
      if (openBreak) {
        await db.attendanceBreak.update({
          where: { id: openBreak.id },
          data: { endTime: now, durationMinutes: Math.floor((now.getTime() - new Date(openBreak.startTime).getTime()) / 60000) },
        });
      }

      const updated = await db.attendance.update({
        where: { id: record.id },
        data: { checkOutAt: now },
        include: { breaks: true },
      });
      res.status(200).json({ success: true, message: "Checked out successfully.", record: updated });
      return;
    }

    if (body.action === "break-start") {
      const openBreak = record.breaks.find((b) => !b.endTime);
      if (openBreak) {
        throw new ApiError(400, "You already have an ongoing break.");
      }
      await db.attendanceBreak.create({
        data: {
          attendanceId: record.id,
          startTime: now,
          type: body.breakType,
        },
      });
      res.status(200).json({ success: true, message: "Break started." });
      return;
    }

    if (body.action === "break-end") {
      const openBreak = record.breaks.find((b) => !b.endTime);
      if (!openBreak) {
        throw new ApiError(400, "No active break to end.");
      }
      const duration = Math.floor((now.getTime() - new Date(openBreak.startTime).getTime()) / 60000);
      await db.attendanceBreak.update({
        where: { id: openBreak.id },
        data: { endTime: now, durationMinutes: duration },
      });
      res.status(200).json({ success: true, message: "Break ended." });
      return;
    }

    throw new ApiError(400, "Invalid attendance action.");
  })
);

// ─── 3. ATTENDANCE REGULARIZATION (POST /api/v1/employee/attendance/regularize) ──
employeeRouter.post(
  "/attendance/regularize",
  asyncHandler(async (req: Request, res: Response) => {
    const { user } = await requireEmployee(req);
    const { attendanceId, requestedCheckIn, requestedCheckOut, reason } = req.body || {};

    if (!attendanceId || !reason?.trim()) {
      throw new ApiError(400, "attendanceId and reason are required.");
    }

    const reg = await db.regularizationRequest.create({
      data: {
        userId: user.id,
        attendanceId,
        date: new Date(),
        requestedCheckIn: requestedCheckIn ? new Date(requestedCheckIn) : new Date(),
        requestedCheckOut: requestedCheckOut ? new Date(requestedCheckOut) : new Date(),
        reason: reason.trim(),
        status: "PENDING",
      },
    });

    res.status(201).json({ success: true, message: "Regularization request submitted.", regularization: reg });
  })
);

// ─── 4. TASKS (GET & PATCH /api/v1/employee/tasks) ───────────────────────────
employeeRouter.get(
  "/tasks",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const status = req.query.status as string | undefined;

    const where: any = { userId: user.id };
    if (status && status !== "ALL") where.status = status;

    const tasks = await db.task.findMany({
      where,
      orderBy: [{ dueDate: "asc" }, { priority: "desc" }],
      include: {
        comments: {
          include: { user: { select: { id: true, name: true } } },
          orderBy: { createdAt: "desc" },
        },
      },
    });

    res.status(200).json({ success: true, tasks });
  })
);

employeeRouter.patch(
  "/tasks/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const { status } = req.body || {};

    if (!status) throw new ApiError(400, "status is required.");

    const task = await db.task.findFirst({
      where: { id: req.params.id, userId: user.id },
    });
    if (!task) throw new ApiError(404, "Task not found or access denied.");

    const updated = await db.task.update({
      where: { id: req.params.id },
      data: {
        status,
        ...(status === "COMPLETED" ? { completedAt: new Date() } : {}),
      },
    });

    res.status(200).json({ success: true, task: updated });
  })
);

// ─── 5. WORK REPORTS (GET & POST /api/v1/employee/work-reports) ──────────────
employeeRouter.get(
  "/work-reports",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const reports = await db.workReport.findMany({
      where: { userId: user.id },
      orderBy: { date: "desc" },
      take: 60,
    });
    res.status(200).json({ success: true, reports });
  })
);

const workReportSchema = z.object({
  summary: z.string().min(5).optional(),
  tasksCompleted: z.string().optional().nullable(),
  workPerformed: z.string().min(5, "Work performed must be at least 5 characters"),
  challenges: z.string().optional().nullable(),
  nextSteps: z.string().optional().nullable(),
  hoursWorked: z.number().min(0.5).max(24).optional().default(8),
});

employeeRouter.post(
  "/work-reports",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const body = workReportSchema.parse(req.body);
    const today = getCompanyCalendarDate();

    const existing = await db.workReport.findFirst({
      where: { userId: user.id, date: today },
    });
    if (existing) {
      throw new ApiError(400, "Work report already submitted for today.");
    }

    const report = await db.workReport.create({
      data: {
        userId: user.id,
        date: today,
        summary: body.summary || body.workPerformed.slice(0, 100),
        tasksCompleted: body.tasksCompleted || null,
        workPerformed: body.workPerformed,
        challenges: body.challenges || null,
        nextSteps: body.nextSteps || null,
        hoursWorked: body.hoursWorked,
      },
    });

    res.status(201).json({ success: true, message: "Work report submitted.", report });
  })
);

// ─── 6. LEAVES (GET & POST & DELETE /api/v1/employee/leave) ──────────────────
employeeRouter.get(
  "/leave",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const [leaves, balances] = await Promise.all([
      db.leaveRequest.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
      }),
      getLeaveBalancesSummary(user.id, new Date().getFullYear()),
    ]);
    res.status(200).json({ success: true, leaves, balances });
  })
);

const leaveSchema = z.object({
  leaveType: z.string().min(1),
  startDate: z.string().min(1),
  endDate: z.string().min(1),
  reason: z.string().min(5, "Please give a valid reason"),
  isHalfDay: z.boolean().optional().default(false),
  halfDayType: z.string().optional().nullable(),
});

employeeRouter.post(
  "/leave",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const body = leaveSchema.parse(req.body);

    const leave = await db.leaveRequest.create({
      data: {
        userId: user.id,
        leaveType: body.leaveType,
        startDate: new Date(body.startDate),
        endDate: new Date(body.endDate),
        reason: body.reason,
        isHalfDay: body.isHalfDay,
        halfDayType: body.halfDayType || null,
        status: "PENDING",
      },
    });

    const startStr = new Date(body.startDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    const endStr = new Date(body.endDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    const diffDays = Math.max(1, Math.ceil((new Date(body.endDate).getTime() - new Date(body.startDate).getTime()) / 86_400_000) + 1);
    const totalDaysLabel = body.isHalfDay ? "0.5" : String(diffDays);

    try {
      const { dispatchEmailAfterResponse, getEmailConfig } = await import("../../lib/email/dispatch");
      const { getDepartmentManagersForUser } = await import("../../lib/notifications/reminders");
      const managerIds = await getDepartmentManagersForUser(user.id).catch(() => [] as string[]);
      const managers = managerIds.length && db.user?.findMany
        ? await db.user.findMany({
            where: { id: { in: managerIds }, status: "ACTIVE" },
            select: { email: true, name: true },
          }).catch(() => [])
        : [];
      const recipients = managers.filter((m) => m.email);
      if (recipients.length > 0) {
        for (const mgr of recipients) {
          dispatchEmailAfterResponse({
            to: mgr.email,
            templateKey: "LEAVE_REQUEST_SUBMITTED",
            eventKey: `leave_submitted:${leave.id}:${mgr.email}`,
            variables: {
              managerName: mgr.name || "Department Leadership",
              employeeName: user.name,
              leaveType: body.leaveType,
              startDate: startStr,
              endDate: endStr,
              totalDays: totalDaysLabel,
              reason: body.reason,
            },
            metadata: { leaveId: leave.id, employeeId: user.id, type: "LEAVE_REQUEST_SUBMITTED" },
          });
        }
      } else {
        dispatchEmailAfterResponse({
          to: getEmailConfig().internalNotificationEmail,
          templateKey: "LEAVE_REQUEST_SUBMITTED",
          eventKey: `leave_submitted:${leave.id}:internal`,
          variables: {
            managerName: "HR & Operations",
            employeeName: user.name,
            leaveType: body.leaveType,
            startDate: startStr,
            endDate: endStr,
            totalDays: totalDaysLabel,
            reason: body.reason,
          },
          metadata: { leaveId: leave.id, employeeId: user.id, type: "LEAVE_REQUEST_SUBMITTED" },
        });
      }
    } catch {
      // Non-blocking notification failure
    }

    res.status(201).json({ success: true, message: "Leave request submitted.", leave });
  })
);

employeeRouter.delete(
  "/leave/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const leave = await db.leaveRequest.findFirst({
      where: { id: req.params.id, userId: user.id, status: "PENDING" },
    });
    if (!leave) throw new ApiError(404, "Pending leave request not found.");

    await db.leaveRequest.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Leave request cancelled." });
  })
);

// ─── 7. CERTIFICATES (/api/v1/employee/certificates) ─────────────────────────
employeeRouter.get(
  "/certificates",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const certificates = await db.employeeCertificate.findMany({
      where: { userId: user.id },
      orderBy: { issuedAt: "desc" },
    });
    res.status(200).json({ success: true, certificates });
  })
);

employeeRouter.get(
  "/certificates/:id/download",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const cert = await db.employeeCertificate.findFirst({
      where: { id: req.params.id, userId: user.id },
    });
    if (!cert) throw new ApiError(404, "Certificate not found.");
    res.status(200).json({ success: true, fileUrl: cert.fileUrl, fileName: cert.fileName });
  })
);

// ─── 8. ANNOUNCEMENTS (/api/v1/employee/announcements) ───────────────────────
employeeRouter.get(
  "/announcements",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const announcements = await db.announcement.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        reads: { where: { userId: user.id } },
      },
      take: 20,
    });
    res.status(200).json({ success: true, announcements });
  })
);

employeeRouter.post(
  "/announcements/read",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const { announcementId } = req.body || {};
    if (!announcementId) throw new ApiError(400, "announcementId is required.");

    await db.announcementRead.upsert({
      where: {
        announcementId_userId: {
          announcementId,
          userId: user.id,
        },
      },
      create: {
        announcementId,
        userId: user.id,
      },
      update: {},
    });

    res.status(200).json({ success: true, message: "Marked as read." });
  })
);

// ─── 9. DOCUMENTS (/api/v1/employee/documents) ───────────────────────────────
employeeRouter.get(
  "/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const documents = await db.document.findMany({
      where: {
        isArchived: false,
      },
      include: {
        acknowledgments: { where: { userId: user.id } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, documents });
  })
);

employeeRouter.post(
  "/documents/acknowledge",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const { documentId } = req.body || {};
    if (!documentId) throw new ApiError(400, "documentId is required.");

    await db.documentAcknowledgment.upsert({
      where: {
        documentId_userId: {
          documentId,
          userId: user.id,
        },
      },
      create: {
        documentId,
        userId: user.id,
      },
      update: {
        acknowledgedAt: new Date(),
      },
    });

    res.status(200).json({ success: true, message: "Document acknowledged." });
  })
);

// ─── 10. PROFILE & ME (/api/v1/employee/me & /profile) ──────────────────────
employeeRouter.get(
  "/me",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    res.status(200).json({
      success: true,
      user: {
        ...user,
        internshipCompleted: user.status === "COMPLETED",
      },
    });
  })
);

employeeRouter.get(
  "/profile",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const profile = await db.user.findUnique({
      where: { id: user.id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        department: true,
        designation: true,
        employeeId: true,
        avatarUrl: true,
        address: true,
        status: true,
      },
    });
    res.status(200).json({ success: true, profile });
  })
);

employeeRouter.patch(
  "/profile",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const { phone, address } = req.body || {};

    const updated = await db.user.update({
      where: { id: user.id },
      data: {
        ...(phone !== undefined ? { phone: String(phone).trim() } : {}),
        ...(address !== undefined ? { address: String(address).trim() } : {}),
      },
    });

    res.status(200).json({ success: true, message: "Profile updated.", user: updated });
  })
);

employeeRouter.post(
  "/profile/password",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const { currentPassword, newPassword } = req.body || {};

    if (!currentPassword || !newPassword || newPassword.length < 8) {
      throw new ApiError(400, "Current password and new password (min 8 chars) are required.");
    }

    const dbUser = await db.user.findUnique({ where: { id: user.id } });
    if (!dbUser || !dbUser.passwordHash) {
      throw new ApiError(400, "User account password not found.");
    }

    const isValid = await verifyPassword(currentPassword, dbUser.passwordHash);
    if (!isValid) {
      throw new ApiError(400, "Incorrect current password.");
    }

    const newHash = await hashPassword(newPassword);
    await db.user.update({
      where: { id: user.id },
      data: { passwordHash: newHash },
    });

    res.status(200).json({ success: true, message: "Password updated successfully." });
  })
);

// ─── 11. NOTIFICATIONS (/api/v1/employee/notifications) ──────────────────────
employeeRouter.get(
  "/notifications",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const notifications = await db.notification.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.status(200).json({ success: true, notifications });
  })
);

employeeRouter.patch(
  "/notifications/:id/read",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    await db.notification.updateMany({
      where: { id: req.params.id, userId: user.id },
      data: { isRead: true },
    });
    res.status(200).json({ success: true, message: "Notification marked as read." });
  })
);

// ─── 12. SUPPORT (/api/v1/employee/support) ──────────────────────────────────
employeeRouter.get(
  "/support",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const tickets = await db.supportTicket.findMany({
      where: { userId: user.id },
      include: {
        replies: { orderBy: { createdAt: "asc" } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, tickets });
  })
);

employeeRouter.post(
  "/support",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const { subject, message, priority } = req.body || {};

    if (!subject?.trim() || !message?.trim()) {
      throw new ApiError(400, "Subject and message are required.");
    }

    const ticketNumber = `TKT-${Date.now().toString(36).toUpperCase()}`;
    const ticket = await db.supportTicket.create({
      data: {
        ticketNumber,
        userId: user.id,
        subject: subject.trim(),
        message: message.trim(),
        priority: priority || "MEDIUM",
        status: "OPEN",
      },
    });

    res.status(201).json({ success: true, ticket });
  })
);

employeeRouter.post(
  "/support/reply",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const { ticketId, message } = req.body || {};

    if (!ticketId || !message?.trim()) {
      throw new ApiError(400, "ticketId and message are required.");
    }

    const ticket = await db.supportTicket.findFirst({
      where: { id: ticketId, userId: user.id },
    });
    if (!ticket) throw new ApiError(404, "Ticket not found or access denied.");

    const reply = await db.supportTicketReply.create({
      data: {
        ticketId,
        userId: user.id,
        message: message.trim(),
        isStaffReply: false,
      },
    });

    res.status(201).json({ success: true, reply });
  })
);

// ─── 13. CALENDAR (/api/v1/employee/calendar) ────────────────────────────────
employeeRouter.get(
  "/calendar",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const now = new Date();
    const yearStart = new Date(now.getFullYear(), 0, 1);
    const yearEnd = new Date(now.getFullYear(), 11, 31, 23, 59, 59);

    const [holidays, leaves] = await Promise.all([
      db.holiday.findMany({
        where: { date: { gte: yearStart, lte: yearEnd } },
        orderBy: { date: "asc" },
      }),
      db.leaveRequest.findMany({
        where: {
          userId: user.id,
          status: "APPROVED",
          startDate: { gte: yearStart },
        },
        orderBy: { startDate: "asc" },
      }),
    ]);

    res.status(200).json({ success: true, holidays, leaves });
  })
);

// ─── 14. PROJECTS (/api/v1/employee/projects) ────────────────────────────────
employeeRouter.get(
  "/projects",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const projects = await db.project.findMany({
      where: {
        members: { some: { userId: user.id } },
      },
      include: {
        milestones: { orderBy: { order: "asc" } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, projects });
  })
);

// ─── 15. ONBOARDING & SETTINGS (/api/v1/employee/onboarding & /settings) ─────
employeeRouter.get(
  "/onboarding",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const dbUser = await db.user.findUnique({
      where: { id: user.id },
      select: {
        id: true,
        name: true,
        email: true,
        mustChangePassword: true,
        status: true,
      },
    });
    res.status(200).json({ success: true, onboarding: dbUser });
  })
);

employeeRouter.get(
  "/settings",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await requireEmployee(req);
    const pref = await db.userPreference.findUnique({
      where: { userId: user.id },
    });
    res.status(200).json({ success: true, preferences: pref || {} });
  })
);
