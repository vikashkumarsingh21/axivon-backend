import { Router, Request, Response } from "express";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import {
  runAttendanceReminders,
  runWorkReportReminders,
  runTaskDeadlineReminders,
  runPendingApprovalReminders,
} from "../../lib/notifications/reminders";
import { closeStaleAttendance } from "../../lib/attendance/stale-attendance";
import { JobRunner } from "../../lib/jobs/runner";

export const cronRouter = Router();

function verifyCronAuth(req: Request) {
  const authHeader = req.headers.authorization;
  const cronSecretHeader = req.headers["x-cron-secret"];
  const querySecret = req.query.secret as string | undefined;

  const expectedSecret = process.env.CRON_SECRET || process.env.INTERNAL_API_SECRET;
  const isDevOrTest = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : null;
  const suppliedSecret = cronSecretHeader || querySecret || bearerToken;

  if (!isDevOrTest && expectedSecret && suppliedSecret !== expectedSecret) {
    throw new ApiError(401, "Unauthorized: Invalid cron secret", undefined, "UNAUTHORIZED");
  }
}

// ─── 1. CLOSE STALE ATTENDANCE (/api/v1/cron/close-attendance) ──────────────
const handleCloseAttendance = asyncHandler(async (req: Request, res: Response) => {
  verifyCronAuth(req);

  const nowParam = req.query.now as string | undefined;
  const dryRunParam = req.query.dryRun === "true";
  const userIdParam = (req.query.userId as string) || undefined;

  let targetNow = new Date();
  if (nowParam) {
    const parsed = new Date(nowParam);
    if (!isNaN(parsed.getTime())) {
      targetNow = parsed;
    }
  }

  const result = await closeStaleAttendance(targetNow, {
    dryRun: dryRunParam,
    userId: userIdParam,
  });

  res.status(200).json(result);
});

cronRouter.get("/close-attendance", handleCloseAttendance);
cronRouter.post("/close-attendance", handleCloseAttendance);

// ─── 2. REMINDERS (/api/v1/cron/reminders) ──────────────────────────────────
const handleReminders = asyncHandler(async (req: Request, res: Response) => {
  verifyCronAuth(req);

  const type = (req.query.type as string) || "all";
  const dryRun = req.query.dryRun === "true";
  const nowParam = req.query.now as string | undefined;
  const now = nowParam ? new Date(nowParam) : new Date();

  const results: Record<string, any> = {};

  if (type === "all" || type === "attendance") {
    results.attendance = await runAttendanceReminders({ now, dryRun });
  }

  if (type === "all" || type === "work_report") {
    results.workReports = await runWorkReportReminders({ now, dryRun });
  }

  if (type === "all" || type === "tasks") {
    results.tasks = await runTaskDeadlineReminders({ now, dryRun });
  }

  if (type === "all" || type === "approvals") {
    results.approvals = await runPendingApprovalReminders({ now, dryRun });
  }

  res.status(200).json({
    success: true,
    executionTime: now.toISOString(),
    dryRun,
    results,
  });
});

cronRouter.get("/reminders", handleReminders);
cronRouter.post("/reminders", handleReminders);

// ─── 3. USER CLEANUP & JOBS (/api/v1/cron/cleanup-users) ────────────────────
const handleCleanupUsers = asyncHandler(async (req: Request, res: Response) => {
  verifyCronAuth(req);

  const job = await JobRunner.enqueue("INACTIVE_USER_CLEANUP");
  const results = await JobRunner.processPending();

  res.status(200).json({ success: true, enqueued: job, processed: results });
});

cronRouter.get("/cleanup-users", handleCleanupUsers);
cronRouter.post("/cleanup-users", handleCleanupUsers);
