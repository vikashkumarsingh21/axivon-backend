import type { Request } from "express";
import { db } from "@/lib/db";
import { validateActiveUser, hasPermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import { AttendanceService } from "@/lib/services/attendance.service";
import { NotificationService } from "@/lib/events/bus";

export async function GET(req: Request) {
  const adminId = req.user!.id;
  const user = await validateActiveUser(adminId);

  const isExecutiveOrAdmin = user.userRoles.some((ur) =>
    ["ADMIN", "FOUNDER", "CO_FOUNDER"].includes(ur.role.name),
  );
  const hasAttPerm =
    (await hasPermission(user.id, "attendance.regularization.review")) ||
    (await hasPermission(user.id, "attendance:manage")) ||
    (await hasPermission(user.id, "admin:access"));

  if (!isExecutiveOrAdmin && !hasAttPerm) {
    throw new ApiError(
      403,
      "Forbidden: Insufficient permissions to review regularizations",
    );
  }

  const { searchParams } = new URL(req.originalUrl, "http://localhost");
  const status = searchParams.get("status") || undefined;

  const requests = await db.regularizationRequest.findMany({
    where: status ? { status } : undefined,
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          department: true,
          employeeId: true,
          requiredDailyMinutes: true,
        },
      },
      attendance: true,
      reviewedBy: {
        select: { id: true, name: true, email: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return Response.json({ success: true, data: requests });
}

export async function POST(req: Request) {
  const adminId = req.user!.id;
  const user = await validateActiveUser(adminId);

  const isExecutiveOrAdmin = user.userRoles.some((ur) =>
    ["ADMIN", "FOUNDER", "CO_FOUNDER"].includes(ur.role.name),
  );
  const hasAttPerm =
    (await hasPermission(user.id, "attendance.regularization.review")) ||
    (await hasPermission(user.id, "attendance:manage"));

  if (!isExecutiveOrAdmin && !hasAttPerm) {
    throw new ApiError(
      403,
      "Forbidden: Insufficient permissions to review regularizations",
    );
  }

  const body = req.body;
  const { requestId, action, reviewNotes } = body;

  if (!requestId || !["APPROVED", "REJECTED"].includes(action)) {
    throw new ApiError(
      400,
      "requestId and valid action ('APPROVED' | 'REJECTED') are required",
    );
  }

  const reg = await db.regularizationRequest.findUnique({
    where: { id: requestId },
    include: { user: true },
  });

  if (!reg) {
    throw new ApiError(404, "Regularization request not found");
  }

  if (reg.status !== "PENDING") {
    throw new ApiError(400, `Request has already been marked as ${reg.status}`);
  }

  const policy = await AttendanceService.getPolicy();
  const reqMins =
    reg.user.requiredDailyMinutes || policy.defaultRequiredMinutes || 480;

  // Update regularization record
  const updatedReg = await db.regularizationRequest.update({
    where: { id: requestId },
    data: {
      status: action,
      reviewedById: user.id,
      reviewNotes: reviewNotes || null,
      reviewedAt: new Date(),
    },
  });

  // If APPROVED, update/create Attendance record atomically
  if (action === "APPROVED") {
    // Find existing attendance to preserve breaks and check-in if applicable
    const existingAtt = await db.attendance.findUnique({
      where: {
        userId_date: {
          userId: reg.userId,
          date: reg.date,
        },
      },
      include: { breaks: true },
    });

    const calc = AttendanceService.calculateDay({
      checkInAt: reg.requestedCheckIn,
      checkOutAt: reg.requestedCheckOut,
      breaks: existingAtt?.breaks || [],
      requiredDailyMinutes: reqMins,
      policy,
    });

    // Determine final attendance status: LATE, HALF_DAY, PRESENT, or INCOMPLETE
    let resolvedStatus = "PRESENT";
    if (calc.isLate) {
      resolvedStatus = "LATE";
    } else if (calc.completionStatus === "HALF_DAY") {
      resolvedStatus = "HALF_DAY";
    } else if (calc.completionStatus === "COMPLETE") {
      resolvedStatus = "PRESENT";
    } else {
      resolvedStatus = "INCOMPLETE";
    }

    const att = await db.attendance.upsert({
      where: {
        userId_date: {
          userId: reg.userId,
          date: reg.date,
        },
      },
      update: {
        checkInAt: reg.requestedCheckIn,
        checkOutAt: reg.requestedCheckOut,
        grossMinutes: calc.grossMinutes,
        breakMinutes: calc.breakMinutes,
        netMinutes: calc.netMinutes,
        totalMinutes: calc.netMinutes,
        requiredDailyMinutes: reqMins,
        remainingMinutes: calc.remainingMinutes,
        lateMinutes: calc.lateMinutes,
        earlyExitMinutes: calc.earlyExitMinutes,
        isLate: calc.isLate,
        isEarlyExit: calc.isEarlyExit,
        status: resolvedStatus,
        completionStatus: calc.completionStatus,
        notes: `Regularized by Admin (${user.name}): ${reg.reason}`,
        regularizedAt: new Date(),
        regularizedById: user.id,
      },
      create: {
        userId: reg.userId,
        date: reg.date,
        checkInAt: reg.requestedCheckIn,
        checkOutAt: reg.requestedCheckOut,
        grossMinutes: calc.grossMinutes,
        breakMinutes: calc.breakMinutes,
        netMinutes: calc.netMinutes,
        totalMinutes: calc.netMinutes,
        requiredDailyMinutes: reqMins,
        remainingMinutes: calc.remainingMinutes,
        lateMinutes: calc.lateMinutes,
        earlyExitMinutes: calc.earlyExitMinutes,
        isLate: calc.isLate,
        isEarlyExit: calc.isEarlyExit,
        status: resolvedStatus,
        completionStatus: calc.completionStatus,
        notes: `Regularized by Admin (${user.name}): ${reg.reason}`,
        regularizedAt: new Date(),
        regularizedById: user.id,
      },
    });

    // Link regularization with attendance
    await db.regularizationRequest.update({
      where: { id: requestId },
      data: { attendanceId: att.id },
    });
  }

  // Send in-app notification to employee
  await NotificationService.create({
    userId: reg.userId,
    type: "REGULARIZATION_UPDATE",
    title: `Attendance Regularization ${action}`,
    message: `Your regularization request for ${reg.date.toISOString().split("T")[0]} has been ${action.toLowerCase()} by ${user.name}. ${reviewNotes ? `Notes: ${reviewNotes}` : ""}`,
    entityType: "REGULARIZATION",
    entityId: reg.id,
    priority: action === "APPROVED" ? "NORMAL" : "HIGH",
  });

  return Response.json({
    success: true,
    data: updatedReg,
    message: `Regularization request has been ${action.toLowerCase()}`,
  });
}
