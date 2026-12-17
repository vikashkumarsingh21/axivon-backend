import { db } from "../db";
import { logStructured, queueErrorAlert } from "../observability";

export type ScheduledInvocationSource =
  | "worker_scheduled"
  | "http_cron"
  | "automation_scheduler";

export const SCHEDULED_JOB_OWNERSHIP: Record<
  string,
  { primaryOwner: ScheduledInvocationSource; allowedFallback?: ScheduledInvocationSource; defaultCooldownMs: number; timezone: string }
> = {
  "close-attendance": {
    primaryOwner: "worker_scheduled",
    allowedFallback: "http_cron",
    defaultCooldownMs: 55_000,
    timezone: "UTC (IST business-day logic inside closeStaleAttendance)",
  },
  reminders: {
    primaryOwner: "worker_scheduled",
    allowedFallback: "http_cron",
    defaultCooldownMs: 55_000,
    timezone: "UTC (IST reminder windows inside reminders.ts)",
  },
  "cleanup-users": {
    primaryOwner: "http_cron",
    defaultCooldownMs: 55_000,
    timezone: "UTC",
  },
  "automation-scheduler-tick": {
    primaryOwner: "automation_scheduler",
    defaultCooldownMs: 15_000,
    timezone: "UTC",
  },
};

export async function runWithScheduledIdempotency<T>(
  jobKey: string,
  source: ScheduledInvocationSource,
  fn: () => Promise<T>,
  options?: { cooldownMs?: number; bypass?: boolean },
): Promise<{ executed: true; source: ScheduledInvocationSource; result: T } | { executed: false; skipped: true; reason: "OVERLAP_IDEMPOTENT_SKIP"; source: ScheduledInvocationSource }> {
  if (options?.bypass) {
    return { executed: true, source, result: await fn() };
  }

  const ownership = SCHEDULED_JOB_OWNERSHIP[jobKey];
  const cooldownMs = options?.cooldownMs ?? ownership?.defaultCooldownMs ?? 55_000;
  const lockKey = `sched_lease:${jobKey}`;
  // A transaction-scoped lock covers the callback even after the cooldown has elapsed.
  // The persisted cooldown also suppresses a redelivery after the first callback commits.
  return db.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey}, 0)) AS acquired
    `;
    const skipped = { executed: false, skipped: true, reason: "OVERLAP_IDEMPOTENT_SKIP", source } as const;
    const emitOverlapAlert = (stage: "advisory_lock" | "cooldown_bucket") => {
      const payload = {
        jobKey,
        source,
        primaryOwner: ownership?.primaryOwner ?? "unknown",
        stage,
        cooldownMs,
      };
      logStructured("warn", "scheduler.overlap_detected", payload);
      queueErrorAlert({
        title: "Scheduled Job Overlap Detected",
        method: "CRON",
        path: `/internal/scheduler/${jobKey}`,
        statusCode: 409,
        errorName: "SchedulerOverlapAlert",
        message: `Overlapping scheduled invocation skipped for ${jobKey} from ${source} (${stage})`,
      });
    };
    if (!lock?.acquired) {
      emitOverlapAlert("advisory_lock");
      return skipped;
    }
    const rows = await tx.$queryRaw<Array<{ key: string }>>`
      INSERT INTO "RateLimitBucket" ("key", "count", "windowStart", "expiresAt")
      VALUES (${lockKey}, 1, clock_timestamp(), clock_timestamp() + ${cooldownMs} * interval '1 millisecond')
      ON CONFLICT ("key") DO UPDATE SET
        "windowStart" = EXCLUDED."windowStart", "expiresAt" = EXCLUDED."expiresAt", "count" = 1
      WHERE "RateLimitBucket"."expiresAt" <= clock_timestamp()
      RETURNING "key"
    `;
    if (!rows.length) {
      emitOverlapAlert("cooldown_bucket");
      return skipped;
    }
    const result = await fn();
    return { executed: true, source, result } as const;
  }, { timeout: 15 * 60_000 });
}
