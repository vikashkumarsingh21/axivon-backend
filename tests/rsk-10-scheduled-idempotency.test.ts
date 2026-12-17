import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";

const leases = new Map<string, Date>();

let held = false;
let offline = false;
(globalThis as any).prismaGlobal = {
  $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
    if (offline) throw new Error("store offline");
    let owned = false;
    try {
      return await run({
        $queryRaw: async (parts: TemplateStringsArray, key: string, ms: number) => {
          if (parts.join("").includes("pg_try_advisory_xact_lock")) {
            if (held) return [{ acquired: false }];
            held = owned = true;
            return [{ acquired: true }];
          }
          if ((leases.get(key)?.getTime() ?? 0) > Date.now()) return [];
          leases.set(key, new Date(Date.now() + ms));
          return [{ key }];
        },
      });
    } finally {
      if (owned) held = false;
    }
  },
};

import {
  runWithScheduledIdempotency,
  SCHEDULED_JOB_OWNERSHIP,
} from "../src/lib/jobs/scheduled-lock";

test("RSK-10: overlapping worker_scheduled and http_cron invocations execute exactly once per lease window", async () => {
  leases.clear();
  let executions = 0;

  // Simulate Worker scheduled() and HTTP /cron/reminders firing concurrently
  const [workerRun, httpCronRun] = await Promise.all([
    runWithScheduledIdempotency("reminders", "worker_scheduled", async () => {
      executions += 1;
      return { sent: 3 };
    }),
    runWithScheduledIdempotency("reminders", "http_cron", async () => {
      executions += 1;
      return { sent: 3 };
    }),
  ]);

  assert.equal(executions, 1);
  const executedRuns = [workerRun, httpCronRun].filter((r) => r.executed);
  const skippedRuns = [workerRun, httpCronRun].filter((r) => !r.executed);
  assert.equal(executedRuns.length, 1);
  assert.equal(skippedRuns.length, 1);
  assert.equal((skippedRuns[0] as any).reason, "OVERLAP_IDEMPOTENT_SKIP");

  // Dry-run bypasses the lease
  const dryRun = await runWithScheduledIdempotency(
    "reminders",
    "http_cron",
    async () => {
      executions += 1;
      return { dryRun: true };
    },
    { bypass: true },
  );
  assert.equal(dryRun.executed, true);
  assert.equal(executions, 2);

  // Ownership map covers all scheduled entry points
  assert.equal(SCHEDULED_JOB_OWNERSHIP["close-attendance"].primaryOwner, "worker_scheduled");
  assert.equal(SCHEDULED_JOB_OWNERSHIP["reminders"].primaryOwner, "worker_scheduled");
  assert.equal(SCHEDULED_JOB_OWNERSHIP["cleanup-users"].primaryOwner, "http_cron");
  assert.equal(
    SCHEDULED_JOB_OWNERSHIP["automation-scheduler-tick"].primaryOwner,
    "automation_scheduler",
  );
});

test("a job still running past its cooldown owns the lock; a failed store cannot start a job", async () => {
  leases.clear();
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const first = runWithScheduledIdempotency("reminders", "worker_scheduled", async () => {
    started();
    await pending;
  }, { cooldownMs: 0 });
  await entered;
  try {
    const retry = await runWithScheduledIdempotency("reminders", "http_cron", () => assert.fail("duplicate run"));
    assert.equal(retry.executed, false);
  } finally { release(); await first; }
  offline = true;
  try {
    await assert.rejects(runWithScheduledIdempotency("reminders", "http_cron", () => assert.fail("unguarded run")), /store offline/);
  } finally { offline = false; }
});
