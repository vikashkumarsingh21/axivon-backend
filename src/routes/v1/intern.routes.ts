import { isOutboundEmailConfigured, isEmailTestMode } from "../../lib/email/config";
import { Request, Router } from "express";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import {
  getCompanyCalendarDate,
  getCompanyTimezone,
} from "../../lib/api/foundation";
import { requireAuth, requireRole } from "../../middleware/auth";
import { asyncHandler } from "../../middleware/error";

import {
  computeInternMetrics,
  MILESTONE_DEFINITIONS,
  PORTFOLIO_SECTION_KEYS,
  taskState,
  verdict,
} from "../../lib/intern/metrics";
import { websiteUrl } from "../../config/website-url";
import { generateOfferLetterPdfBuffer } from "../../lib/intern/offer-letter-pdf";
import { getVaultObject, putVaultObject } from "../../lib/storage/vault";
import { dispatchEmailAfterResponse, dispatchEmailWithStatus } from "../../lib/email/dispatch";

export const internRouter = Router();
export const internshipAdminRouter = Router();
export { taskState };
type Tx = Prisma.TransactionClient;
const fail = (status: number, code: string, message: string): never => {
  throw new ApiError(status, message, undefined, code);
};
const blocked = () =>
  fail(403, "INTERNSHIP_COMPLETED", "Your internship is completed");
const attempts = { orderBy: { submittedAt: "desc" as const } };
const ordered = {
  orderBy: { position: "asc" as const },
  include: { attempts },
};
const taskList = (tx: Tx, userId: string) =>
  tx.internAssignment.findMany({ where: { userId }, ...ordered });
const curriculumList = (tx: Tx, userId: string) =>
  tx.internAssignment.findMany({
    where: { userId, position: { gte: 1 } },
    ...ordered,
  });
const identity = { name: true, email: true, status: true };
async function enrollment(tx: Tx, userId: string) {
  const item = await tx.internEnrollment.findUnique({
    where: { userId },
    include: { user: { select: identity } },
  });
  if (!item) throw new ApiError(404, "Enrollment unavailable");
  return item;
}
// All progress transitions and program closure take the same database lock.
async function lock(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id} FOR UPDATE`;
}
async function writable<T>(
  req: Request,
  operation: (tx: Tx, id: string) => Promise<T>,
) {
  const id = req.user!.id;
  return db.$transaction(async (tx) => {
    await lock(tx, id);
    const item = await enrollment(tx, id);
    if (item.user.status === "COMPLETED") return blocked();
    if (item.user.status !== "ACTIVE")
      return fail(403, "INACTIVE", "Account inactive");
    return operation(tx, id);
  });
}

internRouter.use(requireAuth, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (req.user?.role !== "INTERN" || req.user.mustChangePassword)
    return res.status(403).json({ message: "Intern access required" });
  next();
});
internshipAdminRouter.use(
  requireAuth,
  requireRole("ADMIN"),
  (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  },
);
for (const router of [internRouter, internshipAdminRouter]) {
  router.use((req, res, next) => {
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
      !req.is("application/json")
    ) {
      return res.status(415).json({ message: "Use application/json" });
    }
    next();
  });
}
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(s);
    return Number.isFinite(+d) && d.toISOString().startsWith(s);
  }, "Enter a valid date");
const url = z
  .string()
  .max(1500)
  .url()
  .refine((s) => {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return false;
    }
    return u.protocol === "https:" && !u.username && !u.password;
  }, "Use an HTTPS URL without credentials");
const work = z
  .object({
    url,
    liveUrl: url.optional().or(z.literal("")),
    documentUrl: url.optional().or(z.literal("")),
    notes: z.string().trim().max(2000).default(""),
  })
  .strict();
const proof = z
  .object({
    channel: z.enum([
      "LINKEDIN",
      "BLOG_POST",
      "BACKLINK",
      "MAPS_AUDIT",
      "OUTREACH",
    ]),
    url: url.optional().or(z.literal("")),
    notes: z.string().trim().max(2000).default(""),
  })
  .strict()
  .refine(
    (v) => !!v.url || v.notes.length >= 20,
    "Provide a proof link or at least 20 characters of private notes",
  );
internRouter.get(
  "/dashboard",
  asyncHandler(async (req, res) => {
    const id = req.user!.id;
    const [profile, allTasks, attendanceRows, showcaseCount] = await Promise.all([
      enrollment(db, id),
      taskList(db, id),
      db.attendance.findMany({
        where: { userId: id },
        select: { date: true },
        orderBy: { date: "desc" },
      }),
      db.internShowcase.count({ where: { userId: id } }),
    ]);
    const tasks = allTasks.filter((t) => t.position >= 1);
    const metrics = computeInternMetrics({
      tasks: allTasks,
      attendanceDates: attendanceRows.map((r) => r.date),
      showcaseCount,
    });
    res.json({
      profile,
      tasks: tasks.map((t) => ({
        ...t,
        state: taskState(tasks, t),
        proofStatus: verdict(t, "PROOF") || "REQUIRED",
      })),
      metrics,
    });
  }),
);
internRouter.get(
  ["/tasks", "/tasks/:id"],
  asyncHandler(async (req, res) => {
    const tasks = await curriculumList(db, req.user!.id);
    const rows = tasks.map((t) => ({
      ...t,
      state: taskState(tasks, t),
      proofStatus: verdict(t, "PROOF") || "REQUIRED",
    }));
    if (!req.params.id) return res.json(rows);
    const row = rows.find((t) => t.id === req.params.id);
    if (!row) throw new ApiError(404, "Task unavailable");
    res.json(row);
  }),
);
internRouter.post(
  "/tasks/:id/start",
  asyncHandler(async (req, res) => {
    const result = await writable(req, async (tx, userId) => {
      const tasks = await curriculumList(tx, userId);
      const task = tasks.find((t) => t.id === req.params.id);
      if (!task) throw new ApiError(404, "Task unavailable");
      const state = taskState(tasks, task);
      if (state === "LOCKED")
        return fail(409, "TASK_LOCKED", "Complete the previous task first");
      if (task.startedAt) return task;
      return tx.internAssignment.update({
        where: { id: task.id },
        data: { startedAt: new Date() },
      });
    });
    res.json(result);
  }),
);
for (const kind of ["PROOF", "WORK"] as const) {
  internRouter.post(
    "/tasks/:id/" + (kind === "PROOF" ? "proof" : "submissions"),
    asyncHandler(async (req, res) => {
      const data =
        kind === "PROOF" ? proof.parse(req.body) : work.parse(req.body);
      const result = await writable(req, async (tx, userId) => {
        const tasks = await curriculumList(tx, userId);
        const task = tasks.find((t) => t.id === req.params.id);
        if (!task) throw new ApiError(404, "Task unavailable");
        if (taskState(tasks, task) === "LOCKED")
          return fail(409, "TASK_LOCKED", "Complete the previous task first");
        const prior = verdict(task, kind);
        if (prior && prior !== "CHANGES_REQUESTED")
          return fail(
            409,
            "ALREADY_SUBMITTED",
            "This attempt is already on record",
          );
        if (kind === "PROOF" && task.position !== 3)
          throw new ApiError(400, "This task has no community prerequisite");
        if (kind === "WORK" && task.position === 3) {
          if (verdict(task, "PROOF") !== "VERIFIED")
            return fail(
              409,
              "PROOF_REQUIRED",
              "Community proof needs approval first",
            );
          if (
            !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(
              data.url || "",
            )
          )
            throw new ApiError(400, "Enter a GitHub repository URL");
        }
        return tx.internAttempt.create({
          data: {
            taskId: task.id,
            kind,
            notes: data.notes,
            url: data.url || null,
            liveUrl: "liveUrl" in data && data.liveUrl ? data.liveUrl : null,
            documentUrl:
              "documentUrl" in data && data.documentUrl
                ? data.documentUrl
                : null,
            channel: "channel" in data ? String(data.channel) : null,
          },
        });
      });
      res.status(201).json(result);
    }),
  );
}
internRouter.get(
  "/profile",
  asyncHandler(async (req, res) =>
    res.json(await enrollment(db, req.user!.id)),
  ),
);
internRouter.patch(
  "/profile",
  asyncHandler(async (req, res) => {
    const data = z
      .object({
        headline: z.string().trim().max(160),
        bio: z.string().trim().max(1200),
      })
      .strict()
      .parse(req.body);
    res.json(
      await writable(req, (tx, userId) =>
        tx.internEnrollment.update({ where: { userId }, data }),
      ),
    );
  }),
);
internRouter.get(
  "/attendance",
  asyncHandler(async (req, res) => {
    res.json(
      await db.attendance.findMany({
        where: { userId: req.user!.id },
        orderBy: { date: "desc" },
        take: 60,
        skip: pageOffset(req),
      }),
    );
  }),
);
function pageOffset(req: Request) {
  return z.coerce
    .number()
    .int()
    .min(0)
    .max(100000)
    .default(0)
    .parse(req.query.offset);
}
internRouter.post(
  "/attendance",
  asyncHandler(async (req, res) => {
    const { action } = z
      .object({ action: z.enum(["check-in", "check-out"]) })
      .strict()
      .parse(req.body);
    const day = getCompanyCalendarDate(new Date(), await getCompanyTimezone());
    res.json(
      await writable(req, async (tx, userId) => {
        const where = { userId_date: { userId, date: day } };
        const current = await tx.attendance.findUnique({
          where,
          include: { breaks: true },
        });
        const now = new Date();
        if (action === "check-in" && !current) {
          const user = await tx.user.findUniqueOrThrow({
            where: { id: userId },
            select: { requiredDailyMinutes: true },
          });
          return tx.attendance.create({
            data: {
              userId,
              date: day,
              checkInAt: now,
              requiredDailyMinutes: user.requiredDailyMinutes,
            },
          });
        }
        if (action !== "check-out" || !current || current.checkOutAt)
          throw new ApiError(
            409,
            "Attendance has already changed. Refresh today's record.",
          );
        const grossMinutes = Math.max(
          0,
          Math.floor((+now - +current.checkInAt) / 60000),
        );
        let breakMinutes = 0;
        for (const b of current.breaks) {
          const durationMinutes = Math.max(
            0,
            Math.floor((+(b.endTime || now) - +b.startTime) / 60000),
          );
          breakMinutes += durationMinutes;
          if (!b.endTime)
            await tx.attendanceBreak.update({
              where: { id: b.id },
              data: { endTime: now, durationMinutes },
            });
        }
        const netMinutes = Math.max(0, grossMinutes - breakMinutes);
        const remainingMinutes = Math.max(
          0,
          (current.requiredDailyMinutes ?? 480) - netMinutes,
        );
        return tx.attendance.update({
          where,
          data: {
            checkOutAt: now,
            grossMinutes,
            breakMinutes,
            netMinutes,
            totalMinutes: netMinutes,
            remainingMinutes,
            completionStatus: remainingMinutes ? "INCOMPLETE" : "COMPLETE",
          },
        });
      }),
    );
  }),
);
internRouter.get(
  "/work-reports",
  asyncHandler(async (req, res) =>
    res.json(
      await db.workReport.findMany({
        where: { userId: req.user!.id },
        orderBy: { date: "desc" },
        take: 60,
        skip: pageOffset(req),
      }),
    ),
  ),
);
internRouter.post(
  "/work-reports",
  asyncHandler(async (req, res) => {
    const notes = z.string().trim().max(3000);
    const data = z
      .object({
        date,
        summary: notes.min(1),
        workPerformed: notes.min(1),
        tasksCompleted: notes.optional(),
        challenges: notes.optional(),
        nextSteps: notes.optional(),
        hoursWorked: z.number().min(0).max(24).optional(),
      })
      .strict()
      .parse(req.body);
    const timezone = await getCompanyTimezone();
    const today = getCompanyCalendarDate(new Date(), timezone);
    res.status(201).json(
      await writable(req, async (tx, userId) => {
        const day = new Date(data.date);
        const program = await enrollment(tx, userId);
        const firstDay = getCompanyCalendarDate(program.startsAt, timezone);
        const lastDay = getCompanyCalendarDate(program.endsAt, timezone);
        if (day > today || day < firstDay || day > lastDay)
          throw new ApiError(400, "Choose a past or current internship date");
        if (
          await tx.workReport.findUnique({
            where: { userId_date: { userId, date: day } },
          })
        )
          throw new ApiError(409, "A report already exists for that date");
        return tx.workReport.create({ data: { ...data, userId, date: day } });
      }),
    );
  }),
);

internRouter.get(
  "/certificates",
  asyncHandler(async (req, res) => {
    const rows = await db.employeeCertificate.findMany({
      where: { userId: req.user!.id },
      orderBy: { issuedAt: "desc" },
      select: {
        id: true,
        title: true,
        issuedAt: true,
        certificateCode: true,
        fileUrl: true,
      },
    });
    res.json(
      await Promise.all(rows.map(async (row) => ({
        ...row,
        fileUrl: await certificateLink(row.fileUrl),
      }))),
    );
  }),
);

internRouter.get(
  "/online-presence",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;
    const allTasks = await taskList(db, userId);
    const curriculum = allTasks.filter((t) => t.position >= 1);
    const milestoneContainer = allTasks.find((t) => t.position === 0);

    const boosters = curriculum
      .filter((t) => t.position === 3 || t.attempts.some((a) => a.kind === "PROOF"))
      .map((t) => {
        const latest = t.attempts.find((a) => a.kind === "PROOF");
        return {
          taskId: t.id,
          position: t.position,
          taskTitle: t.title,
          taskState: taskState(curriculum, t),
          status: latest?.status || "REQUIRED",
          points: 50,
          attempt: latest || null,
        };
      });

    const milestones = MILESTONE_DEFINITIONS.map((def) => {
      const latest = milestoneContainer?.attempts.find(
        (a) => a.kind === "MILESTONE" && a.channel === def.channel,
      );
      return {
        ...def,
        status: latest?.status || "REQUIRED",
        attempt: latest || null,
      };
    });

    res.json({ boosters, milestones });
  }),
);

const milestoneSubmitSchema = z
  .object({
    channel: z.enum([
      "F0_LINKEDIN_EXP",
      "F1_JOINING_POST",
      "F2_MAPS_AUDIT",
      "F3_DIRECTORY_REVIEW",
    ]),
    url: url.optional().or(z.literal("")),
    notes: z.string().trim().max(2000).default(""),
  })
  .strict()
  .refine(
    (v) => !!v.url || v.notes.length >= 20,
    "Provide a proof link or at least 20 characters of private notes",
  );

internRouter.post(
  "/online-presence/milestones",
  asyncHandler(async (req, res) => {
    const data = milestoneSubmitSchema.parse(req.body);
    const result = await writable(req, async (tx, userId) => {
      let container = await tx.internAssignment.findUnique({
        where: { userId_position: { userId, position: 0 } },
        include: { attempts },
      });
      if (!container) {
        container = await tx.internAssignment.create({
          data: {
            userId,
            position: 0,
            title: "Program Milestones",
            brief: "Onboarding and community milestones (F0-F3).",
          },
          include: { attempts },
        });
      }
      const existing = container.attempts.find(
        (a) => a.kind === "MILESTONE" && a.channel === data.channel,
      );
      if (existing && existing.status !== "CHANGES_REQUESTED") {
        return fail(
          409,
          "ALREADY_SUBMITTED",
          "This milestone is already submitted or verified",
        );
      }
      return tx.internAttempt.create({
        data: {
          taskId: container.id,
          kind: "MILESTONE",
          channel: data.channel,
          url: data.url || null,
          notes: data.notes,
        },
      });
    });
    res.status(201).json(result);
  }),
);

internRouter.get(
  "/leaderboard",
  asyncHandler(async (req, res) => {
    const orgId = req.user!.organizationId ?? null;
    const enrollments = await db.internEnrollment.findMany({
      where: { user: { organizationId: orgId, status: { in: ["ACTIVE", "COMPLETED"] } } },
      include: {
        user: { select: { id: true, name: true, status: true } },
        tasks: { include: { attempts: true } },
        projects: { select: { id: true } },
      },
    });
    const attendanceAll = await db.attendance.findMany({
      where: { userId: { in: enrollments.map((e) => e.userId) } },
      select: { userId: true, date: true },
    });
    const attendanceByUser = new Map<string, Date[]>();
    for (const row of attendanceAll) {
      const list = attendanceByUser.get(row.userId) || [];
      list.push(row.date);
      attendanceByUser.set(row.userId, list);
    }

    const ranked = enrollments
      .map((e) => {
        const metrics = computeInternMetrics({
          tasks: e.tasks,
          attendanceDates: attendanceByUser.get(e.userId) || [],
          showcaseCount: e.projects.length,
        });
        const durationDays = Math.max(
          1,
          Math.round((+e.endsAt - +e.startsAt) / 86400000),
        );
        return {
          userId: e.userId,
          name: e.user.name,
          track: e.track,
          durationMonths: Math.max(1, Math.round(durationDays / 30)),
          points: metrics.totalPoints,
          verifiedTasks: metrics.verifiedTasks,
          totalTasks: metrics.totalTasks,
          badgesCount: metrics.earnedBadgesCount,
          streak: metrics.currentStreak,
        };
      })
      .sort((a, b) =>
        b.points !== a.points
          ? b.points - a.points
          : b.verifiedTasks !== a.verifiedTasks
            ? b.verifiedTasks - a.verifiedTasks
            : a.name.localeCompare(b.name),
      )
      .map((entry, idx) => ({ ...entry, rank: idx + 1 }));

    const own = ranked.find((r) => r.userId === req.user!.id) || null;
    res.json({
      ownRank: own?.rank || null,
      ownPoints: own?.points || 0,
      totalInterns: ranked.length,
      entries: ranked,
    });
  }),
);

internRouter.get(
  "/badges",
  asyncHandler(async (req, res) => {
    const id = req.user!.id;
    const [allTasks, attendanceRows, showcaseCount] = await Promise.all([
      taskList(db, id),
      db.attendance.findMany({
        where: { userId: id },
        select: { date: true },
      }),
      db.internShowcase.count({ where: { userId: id } }),
    ]);
    const metrics = computeInternMetrics({
      tasks: allTasks,
      attendanceDates: attendanceRows.map((r) => r.date),
      showcaseCount,
    });
    res.json({
      earnedCount: metrics.earnedBadgesCount,
      totalCount: metrics.badges.length,
      badges: metrics.badges,
    });
  }),
);

internRouter.get(
  "/points-history",
  asyncHandler(async (req, res) => {
    const id = req.user!.id;
    const [allTasks, attendanceRows, showcaseCount] = await Promise.all([
      taskList(db, id),
      db.attendance.findMany({
        where: { userId: id },
        select: { date: true },
      }),
      db.internShowcase.count({ where: { userId: id } }),
    ]);
    const metrics = computeInternMetrics({
      tasks: allTasks,
      attendanceDates: attendanceRows.map((r) => r.date),
      showcaseCount,
    });
    res.json({
      totalPoints: metrics.totalPoints,
      currentStreak: metrics.currentStreak,
      bestStreak: metrics.bestStreak,
      history: metrics.pointsHistory,
    });
  }),
);

const additionItemSchema = z
  .object({
    id: z.string().min(1).max(64),
    category: z.enum([
      "OWN_PROJECT",
      "OTHER_EXPERIENCE",
      "EDUCATION",
      "CERTIFICATION",
      "ACHIEVEMENT",
    ]),
    title: z.string().trim().min(1).max(160),
    subtitle: z.string().trim().max(160).default(""),
    url: url.optional().or(z.literal("")),
    date: z.string().trim().max(40).default(""),
    description: z.string().trim().max(600).default(""),
    visible: z.boolean().default(true),
  })
  .strict();

internRouter.get(
  "/portfolio",
  asyncHandler(async (req, res) => {
    const id = req.user!.id;
    const [profile, portfolio, allTasks, attendanceRows, showcaseCount, certs] =
      await Promise.all([
        enrollment(db, id),
        db.internPortfolio.findUnique({ where: { userId: id } }),
        taskList(db, id),
        db.attendance.findMany({ where: { userId: id }, select: { date: true } }),
        db.internShowcase.count({ where: { userId: id } }),
        db.employeeCertificate.findMany({
          where: { userId: id },
          orderBy: { issuedAt: "desc" },
          select: { id: true, title: true, issuedAt: true, certificateCode: true },
        }),
      ]);
    const curriculum = allTasks.filter((t) => t.position >= 1);
    const verifiedWork = curriculum
      .filter((t) => verdict(t, "WORK") === "VERIFIED")
      .map((t) => {
        const w = t.attempts.find(
          (a) => a.kind === "WORK" && a.status === "VERIFIED",
        );
        return {
          id: t.id,
          position: t.position,
          title: t.title,
          url: w?.url || null,
          liveUrl: w?.liveUrl || null,
          documentUrl: w?.documentUrl || null,
          verifiedAt: (w?.reviewedAt || w?.submittedAt)?.toISOString() || null,
        };
      });
    const metrics = computeInternMetrics({
      tasks: allTasks,
      attendanceDates: attendanceRows.map((r) => r.date),
      showcaseCount,
    });
    const additions = Array.isArray(portfolio?.additions)
      ? portfolio.additions
      : [];
    const portfolioState = {
      userId: id,
      slug: portfolio?.slug || id,
      published: portfolio?.published || false,
      photo: portfolio?.photo || null,
      additions,
      hidden: portfolio?.hidden || [],
    };
    const checklist = [
      { key: "photo", label: "Profile photo added", done: !!portfolioState.photo },
      { key: "headline", label: "Headline written", done: !!profile.headline.trim() },
      { key: "bio", label: "About section written", done: profile.bio.trim().length >= 30 },
      { key: "verifiedTask", label: "At least 1 verified task", done: verifiedWork.length >= 1 },
      { key: "ownProject", label: "Added self-reported entry", done: additions.length >= 1 },
      { key: "published", label: "Portfolio published", done: portfolioState.published },
    ];
    const completeness = Math.round(
      (checklist.filter((c) => c.done).length / checklist.length) * 100,
    );
    res.json({
      profile,
      portfolio: portfolioState,
      verifiedWork,
      badges: metrics.badges.filter((b) => b.earned),
      certificates: certs,
      checklist,
      completeness,
    });
  }),
);

const portfolioPatchSchema = z
  .object({
    published: z.boolean().optional(),
    photo: z
      .string()
      .max(2000000)
      .refine(
        (v) =>
          v === "" ||
          /^https:\/\/.+/.test(v) ||
          /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
        "Provide an HTTPS image URL or PNG/JPEG/WebP data URI",
      )
      .nullable()
      .optional(),
    headline: z.string().trim().max(160).optional(),
    bio: z.string().trim().max(1200).optional(),
    additions: z.array(additionItemSchema).max(30).optional(),
    hidden: z.array(z.enum(PORTFOLIO_SECTION_KEYS)).optional(),
  })
  .strict();

internRouter.patch(
  "/portfolio",
  asyncHandler(async (req, res) => {
    const data = portfolioPatchSchema.parse(req.body);
    const updated = await writable(req, async (tx, userId) => {
      if (data.headline !== undefined || data.bio !== undefined) {
        await tx.internEnrollment.update({
          where: { userId },
          data: {
            ...(data.headline !== undefined ? { headline: data.headline } : {}),
            ...(data.bio !== undefined ? { bio: data.bio } : {}),
          },
        });
      }
      return tx.internPortfolio.upsert({
        where: { userId },
        create: {
          userId,
          published: data.published ?? false,
          photo: data.photo || null,
          additions: (data.additions ?? []) as unknown as Prisma.InputJsonValue,
          hidden: data.hidden ?? [],
        },
        update: {
          ...(data.published !== undefined ? { published: data.published } : {}),
          ...(data.photo !== undefined ? { photo: data.photo || null } : {}),
          ...(data.additions !== undefined
            ? { additions: data.additions as unknown as Prisma.InputJsonValue }
            : {}),
          ...(data.hidden !== undefined ? { hidden: data.hidden } : {}),
        },
      });
    });
    res.json(updated);
  }),
);

internRouter.get(
  "/launchpad",
  asyncHandler(async (req, res) => {
    const orgId = req.user!.organizationId ?? null;
    const viewerId = req.user!.id;
    const stackFilter = String(req.query.stack || "").trim().toLowerCase();
    const sort = String(req.query.sort || "newest");

    const rows = await db.internShowcase.findMany({
      where: { enrollment: { user: { organizationId: orgId } } },
      include: {
        enrollment: {
          include: { user: { select: { id: true, name: true } } },
        },
        reactions: true,
      },
      orderBy: { createdAt: "desc" },
    });

    let items = rows.map((r) => {
      const viewsCount = r.reactions.filter((x) => x.viewed).length;
      const votesCount = r.reactions.filter((x) => x.voted).length;
      const mine = r.reactions.find((x) => x.viewerId === viewerId);
      return {
        id: r.id,
        userId: r.userId,
        assignmentId: r.assignmentId,
        title: r.title,
        stack: r.stack,
        liveUrl: r.liveUrl,
        createdAt: r.createdAt.toISOString(),
        authorName: r.enrollment.user.name,
        authorTrack: r.enrollment.track,
        viewsCount,
        votesCount,
        viewerVoted: mine?.voted || false,
        viewerViewed: mine?.viewed || false,
      };
    });

    if (stackFilter && stackFilter !== "all") {
      items = items.filter((i) => i.stack.toLowerCase().includes(stackFilter));
    }
    if (sort === "upvoted") {
      items.sort((a, b) => b.votesCount - a.votesCount);
    } else if (sort === "viewed") {
      items.sort((a, b) => b.viewsCount - a.viewsCount);
    }

    const myVerifiedTasks = await db.internAssignment.findMany({
      where: { userId: viewerId, position: { gte: 1 } },
      include: { attempts: true },
      orderBy: { position: "asc" },
    });
    const publishableTasks = myVerifiedTasks
      .filter((t) => verdict(t, "WORK") === "VERIFIED")
      .map((t) => ({
        id: t.id,
        title: t.title,
        liveUrl:
          t.attempts.find((a) => a.kind === "WORK" && a.status === "VERIFIED")
            ?.liveUrl || "",
      }));

    res.json({ items, publishableTasks });
  }),
);

internRouter.post(
  "/launchpad",
  asyncHandler(async (req, res) => {
    const data = z
      .object({
        assignmentId: z.string().min(1),
        title: z.string().trim().min(2).max(160),
        stack: z.string().trim().min(1).max(120),
        liveUrl: url,
      })
      .strict()
      .parse(req.body);
    const created = await writable(req, async (tx, userId) => {
      const task = await tx.internAssignment.findFirst({
        where: { id: data.assignmentId, userId, position: { gte: 1 } },
        include: { attempts: true },
      });
      if (!task || verdict(task, "WORK") !== "VERIFIED") {
        return fail(409, "TASK_NOT_VERIFIED", "Only verified tasks can be published to Launchpad");
      }
      return tx.internShowcase.upsert({
        where: { assignmentId: task.id },
        create: {
          userId,
          assignmentId: task.id,
          title: data.title,
          stack: data.stack,
          liveUrl: data.liveUrl,
        },
        update: {
          title: data.title,
          stack: data.stack,
          liveUrl: data.liveUrl,
        },
      });
    });
    res.status(201).json(created);
  }),
);

internRouter.post(
  "/launchpad/:id/vote",
  asyncHandler(async (req, res) => {
    const projectId = String(req.params.id);
    const result = await writable(req, async (tx, viewerId) => {
      const project = await tx.internShowcase.findUnique({ where: { id: projectId } });
      if (!project) throw new ApiError(404, "Project not found");
      const existing = await tx.internProjectReaction.findUnique({
        where: { projectId_viewerId: { projectId, viewerId } },
      });
      return tx.internProjectReaction.upsert({
        where: { projectId_viewerId: { projectId, viewerId } },
        create: { projectId, viewerId, voted: true, viewed: true },
        update: { voted: !(existing?.voted ?? false), viewed: true },
      });
    });
    res.json(result);
  }),
);

internRouter.post(
  "/launchpad/:id/view",
  asyncHandler(async (req, res) => {
    const projectId = String(req.params.id);
    const result = await writable(req, async (tx, viewerId) => {
      const project = await tx.internShowcase.findUnique({ where: { id: projectId } });
      if (!project) throw new ApiError(404, "Project not found");
      return tx.internProjectReaction.upsert({
        where: { projectId_viewerId: { projectId, viewerId } },
        create: { projectId, viewerId, viewed: true, voted: false },
        update: { viewed: true },
      });
    });
    res.json(result);
  }),
);

internRouter.get(
  "/referrals",
  asyncHandler(async (req, res) => {
    const id = req.user!.id;
    const [referrals, allTasks, attendanceRows, showcaseCount] = await Promise.all([
      db.internReferral.findMany({
        where: { userId: id },
        orderBy: { createdAt: "desc" },
      }),
      taskList(db, id),
      db.attendance.findMany({ where: { userId: id }, select: { date: true } }),
      db.internShowcase.count({ where: { userId: id } }),
    ]);
    const metrics = computeInternMetrics({
      tasks: allTasks,
      attendanceDates: attendanceRows.map((r) => r.date),
      showcaseCount,
    });
    const openReferrals = referrals.filter((r) => r.status === "SUBMITTED").length;
    const totalEarningsRupees = referrals.reduce((s, r) => s + r.paidRupees, 0);
    res.json({
      points: metrics.totalPoints,
      openReferrals,
      totalReferrals: referrals.length,
      totalEarningsRupees,
      referrals,
    });
  }),
);

internRouter.post(
  "/referrals",
  asyncHandler(async (req, res) => {
    const data = z
      .object({
        business: z.string().trim().min(2).max(160),
        contact: z.string().trim().min(3).max(160),
        service: z.string().trim().min(2).max(120),
      })
      .strict()
      .parse(req.body);
    const created = await writable(req, (tx, userId) =>
      tx.internReferral.create({
        data: { userId, ...data },
      }),
    );
    res.status(201).json(created);
  }),
);

internRouter.get(
  "/documents",
  asyncHandler(async (req, res) => {
    const id = req.user!.id;
    const [profile, allTasks, reports, certs, attendanceCount] = await Promise.all([
      enrollment(db, id),
      taskList(db, id),
      db.workReport.findMany({
        where: { userId: id },
        orderBy: { date: "asc" },
        select: {
          id: true,
          date: true,
          summary: true,
          workPerformed: true,
          tasksCompleted: true,
          hoursWorked: true,
          status: true,
        },
      }),
      db.employeeCertificate.findMany({
        where: { userId: id },
        orderBy: { issuedAt: "desc" },
        select: { id: true, title: true, issuedAt: true, certificateCode: true, fileUrl: true },
      }),
      db.attendance.count({ where: { userId: id } }),
    ]);
    const curriculum = allTasks.filter((t) => t.position >= 1);
    const verifiedCount = curriculum.filter((t) => verdict(t, "WORK") === "VERIFIED").length;
    const completionPct = curriculum.length
      ? Math.round((verifiedCount / curriculum.length) * 100)
      : 0;
    const score = Math.min(100, Math.round(completionPct * 0.7 + Math.min(30, attendanceCount * 2)));
    const tier =
      score >= 85 ? "Distinction" : score >= 65 ? "Merit" : score >= 40 ? "Pass" : "In Progress";

    const offerCert = certs.find((c) =>
      c.certificateCode.startsWith("AXV/IOL/") || c.fileUrl.startsWith("/api/v1/intern/offer-files/"),
    );

    const offerUrl = await certificateLink(offerCert?.fileUrl ?? null);
    res.json({
      profile,
      offerLetter: {
        ready: Boolean(offerUrl),
        referenceCode:
          offerCert?.certificateCode || `AXV-OL-${id.slice(-6).toUpperCase()}`,
        issuedAt: offerCert?.issuedAt || profile.startsAt,
        fileUrl: offerUrl,
      },
      workbook: {
        ready: reports.length > 0,
        entriesCount: reports.length,
        entries: reports,
      },
      completionCertificate: {
        ready: profile.user.status === "COMPLETED" || certs.length > 0,
        completionPct,
        issuedCertificates: await Promise.all(certs.map(async (c) => ({
          ...c,
          fileUrl: await certificateLink(c.fileUrl),
        }))),
      },
      reportCard: {
        ready: curriculum.length > 0,
        verifiedCount,
        totalTasks: curriculum.length,
        attendanceDays: attendanceCount,
        workReportsCount: reports.length,
        score,
        tier,
      },
    });
  }),
);

const taskInput = z
  .object({
    title: z.string().trim().min(1).max(160),
    brief: z.string().trim().min(1).max(8000),
    dueDate: date.optional(),
  })
  .strict();
const org = (req: Request) => req.user!.organizationId ?? null;
async function adminTarget(tx: Tx, req: Request) {
  const id = String(req.params.id);
  await lock(tx, id);
  const target = await tx.internEnrollment.findFirst({
    where: { userId: id, user: { organizationId: org(req) } },
    include: { user: { select: identity } },
  });
  if (!target) throw new ApiError(404, "Enrollment unavailable");
  return target;
}
internshipAdminRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const rows = await db.internEnrollment.findMany({
      where: { user: { organizationId: org(req) } },
      include: {
        user: {
          select: {
            ...identity,
            certificates: {
              where: { certificateCode: { startsWith: "AXV/IOL/" } },
              orderBy: { issuedAt: "desc" },
              take: 1,
              select: {
                certificateCode: true,
                issuedAt: true,
                fileUrl: true,
              },
            },
          },
        },
        tasks: { include: { attempts: true } },
        projects: { select: { id: true } },
        portfolio: { select: { slug: true, published: true } },
      },
      orderBy: { userId: "asc" },
      take: 60,
      skip: pageOffset(req),
    });
    const attendanceAll = await db.attendance.findMany({
      where: { userId: { in: rows.map((r) => r.userId) } },
      select: { userId: true, date: true },
    });
    const attByUser = new Map<string, Date[]>();
    for (const a of attendanceAll) {
      const list = attByUser.get(a.userId) || [];
      list.push(a.date);
      attByUser.set(a.userId, list);
    }
    res.json(
      rows.map((r) => {
        const metrics = computeInternMetrics({
          tasks: r.tasks,
          attendanceDates: attByUser.get(r.userId) || [],
          showcaseCount: r.projects.length,
        });
        return {
          userId: r.userId,
          track: r.track,
          startsAt: r.startsAt,
          endsAt: r.endsAt,
          headline: r.headline,
          bio: r.bio,
          user: {
            name: r.user.name,
            email: r.user.email,
            status: r.user.status,
          },
          portfolio: r.portfolio
            ? { slug: r.portfolio.slug, published: r.portfolio.published }
            : null,
          latestOfferLetter: r.user.certificates[0] || null,
          metrics: {
            totalPoints: metrics.totalPoints,
            verifiedTasks: metrics.verifiedTasks,
            totalTasks: metrics.totalTasks,
            completionPct: metrics.totalTasks
              ? Math.round((metrics.verifiedTasks / metrics.totalTasks) * 100)
              : 0,
            currentStreak: metrics.currentStreak,
            earnedBadgesCount: metrics.earnedBadgesCount,
          },
        };
      }),
    );
  }),
);
internshipAdminRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const data = z
      .object({
        email: z.string().email(),
        track: z.string().trim().min(1).max(120),
        startsAt: date,
        endsAt: date,
      })
      .strict()
      .parse(req.body);
    if (data.endsAt < data.startsAt)
      throw new ApiError(400, "End date precedes start date");
    res.status(201).json(
      await db.$transaction(async (tx) => {
        const account = await tx.user.findFirst({
          where: {
            email: data.email.trim().toLowerCase(),
            organizationId: org(req),
          },
          select: { id: true },
        });
        if (!account) throw new ApiError(404, "Account unavailable");
        await lock(tx, account.id);
        const user = await tx.user.findUniqueOrThrow({
          where: { id: account.id },
          include: { userRoles: { include: { role: true } }, internship: true },
        });
        if (
          user.organizationId !== org(req) ||
          user.status !== "ACTIVE" ||
          user.internship ||
          user.userRoles.some(
            (r) => !["USER", "EMPLOYEE", "INTERN"].includes(r.role.name),
          )
        )
          throw new ApiError(
            409,
            "An active, eligible workforce account is required",
          );
        const role = await tx.role.upsert({
          where: { name: "INTERN" },
          create: { name: "INTERN" },
          update: {},
        });
        await tx.userRole.deleteMany({
          where: { userId: user.id, roleId: { not: role.id } },
        });
        await tx.userRole.upsert({
          where: { userId_roleId: { userId: user.id, roleId: role.id } },
          create: { userId: user.id, roleId: role.id },
          update: {},
        });
        await tx.session.deleteMany({ where: { userId: user.id } });
        await tx.refreshToken.deleteMany({ where: { userId: user.id } });
        return tx.internEnrollment.create({
          data: {
            userId: user.id,
            track: data.track,
            startsAt: new Date(data.startsAt),
            endsAt: new Date(data.endsAt),
          },
        });
      }),
    );
  }),
);
internshipAdminRouter.post(
  "/:id/tasks",
  asyncHandler(async (req, res) => {
    const data = taskInput.parse(req.body);
    res.status(201).json(
      await db.$transaction(async (tx) => {
        const p = await adminTarget(tx, req);
        if (p.user.status !== "ACTIVE") return blocked();
        const position =
          1 +
          (await tx.internAssignment.count({
            where: { userId: p.userId, position: { gte: 1 } },
          }));
        return tx.internAssignment.create({
          data: {
            ...data,
            dueDate: data.dueDate ? new Date(data.dueDate) : null,
            userId: p.userId,
            position,
          },
        });
      }),
    );
  }),
);
internshipAdminRouter.get(
  "/:id/submissions",
  asyncHandler(async (req, res) => {
    const p = await db.internEnrollment.findFirst({
      where: {
        userId: String(req.params.id),
        user: { organizationId: org(req) },
      },
    });
    if (!p) throw new ApiError(404, "Enrollment unavailable");
    res.json(await taskList(db, p.userId));
  }),
);
internshipAdminRouter.post(
  "/:id/submissions/:attemptId/review",
  asyncHandler(async (req, res) => {
    const data = z
      .object({
        status: z.enum(["VERIFIED", "CHANGES_REQUESTED"]),
        feedback: z.string().trim().max(2000).default(""),
      })
      .strict()
      .parse(req.body);
    if (data.status === "CHANGES_REQUESTED" && !data.feedback)
      throw new ApiError(400, "Explain the requested changes");
    res.json(
      await db.$transaction(async (tx) => {
        const p = await adminTarget(tx, req);
        if (p.user.status !== "ACTIVE") return blocked();
        const result = await tx.internAttempt.updateMany({
          where: {
            id: String(req.params.attemptId),
            task: { userId: p.userId },
            status: "SUBMITTED",
          },
          data: { ...data, reviewerId: req.user!.id, reviewedAt: new Date() },
        });
        if (!result.count)
          throw new ApiError(409, "This submission is unavailable for review");
        return { reviewed: true };
      }),
    );
  }),
);
internshipAdminRouter.get(
  "/:id/attendance",
  asyncHandler(async (req, res) => {
    const p = await db.internEnrollment.findFirst({
      where: {
        userId: String(req.params.id),
        user: { organizationId: org(req) },
      },
    });
    if (!p) throw new ApiError(404, "Enrollment unavailable");
    res.json(
      await db.attendance.findMany({
        where: { userId: p.userId },
        orderBy: { date: "desc" },
        take: 60,
        skip: pageOffset(req),
      }),
    );
  }),
);
internshipAdminRouter.patch(
  "/:id/attendance/:attendanceId",
  asyncHandler(async (req, res) => {
    const data = z
      .object({
        status: z
          .enum([
            "PRESENT",
            "HALF_DAY",
            "LATE",
            "ABSENT",
            "ON_LEAVE",
            "COMPLETE",
            "INCOMPLETE",
          ])
          .optional(),
        notes: z.string().trim().max(1000).optional(),
      })
      .strict()
      .parse(req.body);
    res.json(
      await db.$transaction(async (tx) => {
        const p = await adminTarget(tx, req);
        const existing = await tx.attendance.findFirst({
          where: { id: String(req.params.attendanceId), userId: p.userId },
        });
        if (!existing) throw new ApiError(404, "Attendance record not found");
        return tx.attendance.update({
          where: { id: existing.id },
          data: {
            ...(data.status ? { status: data.status } : {}),
            ...(data.notes !== undefined ? { notes: data.notes } : {}),
            regularizedAt: new Date(),
            regularizedById: req.user!.id,
          },
        });
      }),
    );
  }),
);
internshipAdminRouter.get(
  "/:id/work-reports",
  asyncHandler(async (req, res) => {
    const p = await db.internEnrollment.findFirst({
      where: {
        userId: String(req.params.id),
        user: { organizationId: org(req) },
      },
    });
    if (!p) throw new ApiError(404, "Enrollment unavailable");
    res.json(
      await db.workReport.findMany({
        where: { userId: p.userId },
        orderBy: { date: "desc" },
        take: 60,
        skip: pageOffset(req),
      }),
    );
  }),
);
internshipAdminRouter.post(
  "/:id/work-reports/:reportId/review",
  asyncHandler(async (req, res) => {
    const data = z
      .object({ status: z.enum(["REVIEWED", "SUBMITTED"]) })
      .strict()
      .parse(req.body);
    res.json(
      await db.$transaction(async (tx) => {
        const p = await adminTarget(tx, req);
        const existing = await tx.workReport.findFirst({
          where: { id: String(req.params.reportId), userId: p.userId },
        });
        if (!existing) throw new ApiError(404, "Work report not found");
        return tx.workReport.update({
          where: { id: existing.id },
          data: { status: data.status },
        });
      }),
    );
  }),
);
internshipAdminRouter.post(
  "/:id/complete",
  asyncHandler(async (req, res) => {
    const completed = await db.$transaction(async (tx) => {
      const p = await adminTarget(tx, req);
      if (p.user.status !== "ACTIVE")
        throw new ApiError(409, "Internship is already closed or inactive");
      const tasks = await curriculumList(tx, p.userId);
      if (
        !tasks.length ||
        tasks.some((t) => verdict(t, "WORK") !== "VERIFIED")
      )
        throw new ApiError(409, "Verify all assigned work before completion");
      const user = await tx.user.findUniqueOrThrow({
        where: { id: p.userId },
        select: { mustChangePassword: true },
      });
      if (user.mustChangePassword)
        throw new ApiError(
          409,
          "The intern must finish password setup before completion",
        );
      return tx.user.update({
        where: { id: p.userId },
        data: { status: "COMPLETED" },
        select: identity,
      });
    });

    if (completed.email) {
      dispatchEmailAfterResponse({
        to: completed.email,
        templateKey: "PROJECT_STATUS_UPDATE",
        eventKey: `internship_completed:${completed.email}:${Date.now()}`,
        variables: {
          clientName: completed.name,
          name: completed.name,
          projectTitle: "Axivon Internship Program",
          statusLabel: "Completed",
          statusNotes:
            "Congratulations on completing your internship milestones with Axivon Technologies. Your verified portfolio, offer record, and issued certificates remain accessible in read-only mode in your portal.",
          link: `${websiteUrl(req.hostname)}/intern`,
        },
        metadata: { type: "INTERNSHIP_COMPLETED" },
      });
    }

    res.json(completed);
  }),
);
internshipAdminRouter.post(
  "/:id/reopen",
  asyncHandler(async (req, res) => {
    res.json(
      await db.$transaction(async (tx) => {
        const p = await adminTarget(tx, req);
        if (p.user.status !== "COMPLETED")
          throw new ApiError(409, "Only completed internships can be reopened");
        return tx.user.update({
          where: { id: p.userId },
          data: { status: "ACTIVE" },
          select: identity,
        });
      }),
    );
  }),
);

const offerLetterItemSchema = z.object({
  candidateName: z.string().trim().min(2).max(160),
  candidateEmail: z.string().trim().email(),
  designation: z.string().trim().min(2).max(160),
  startDate: date,
  endDate: date,
  issueDate: date.optional(),
  referenceNumber: z.string().trim().max(80).optional(),
  duration: z.string().trim().max(80).optional(),
  reportingTo: z.string().trim().max(120).optional(),
  workMode: z.string().trim().max(80).optional(),
  stipend: z.string().trim().max(120).optional(),
  applicationId: z.string().optional(),
  userId: z.string().optional(),
}).refine((item) => item.endDate >= item.startDate, "End date must be on or after the start date.");

function offerIdentity(item: z.infer<typeof offerLetterItemSchema>) {
  const { referenceNumber, ...fields } = item;
  const fingerprint = createHash("sha256").update(JSON.stringify({
    ...fields, candidateEmail: fields.candidateEmail.toLowerCase(),
  })).digest("hex");
  return { reference: referenceNumber || `AXV/IOL/HR/${item.startDate.slice(0, 4)}/${fingerprint.slice(0, 24)}`, fingerprint };
}

async function offerDetails(item: z.infer<typeof offerLetterItemSchema>) {
  if (!item.applicationId) return { ...item, isInternship: true };
  const application = await db.careerApplication.findUnique({
    where: { id: item.applicationId },
    select: {
      email: true, fullName: true,
      job: { select: { department: true, employmentType: true, workArrangement: true } },
    },
  });
  if (!application || application.email.trim().toLowerCase() !== item.candidateEmail.toLowerCase()) {
    throw new ApiError(409, "The application and recipient email do not match.");
  }
  return {
    ...item,
    candidateName: application.fullName,
    department: application.job?.department,
    workMode: item.workMode || application.job?.workArrangement,
    isInternship: /intern/i.test(application.job?.employmentType || item.designation),
  };
}

const offerKey = (id: string) => `offers/${id}.pdf`;
const internOfferUrl = (id: string) => `/api/v1/intern/offer-files/${id}`;
async function certificateLink(fileUrl: string | null) {
  if (!fileUrl) return null;
  const own = /^\/api\/v1\/intern\/offer-files\/([a-zA-Z0-9_-]+)$/.exec(fileUrl);
  if (!own) return url.safeParse(fileUrl).success ? fileUrl : null;
  return await getVaultObject(offerKey(own[1])) ? fileUrl : null;
}

for (const router of [internRouter, internshipAdminRouter]) {
  router.get("/offer-files/:id", asyncHandler(async (req, res) => {
    const record = await db.offerLetterIssuance.findFirst({
      where: { id: req.params.id, ...(router === internRouter ? { recipientId: req.user!.id } : {}) },
    });
    const file = record?.storedAt && await getVaultObject(offerKey(record.id));
    if (!file) throw new ApiError(404, "Offer file unavailable.");
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": `${req.query.download === "1" ? "attachment" : "inline"}; filename="offer-letter.pdf"`,
      "Cache-Control": "private, no-store" }).send(Buffer.from(file.body));
  }));
}

internshipAdminRouter.post(
  "/offer-letters/preview",
  asyncHandler(async (req, res) => {
    const item = offerLetterItemSchema.parse(req.body);
    const issueDate = item.issueDate || new Date().toISOString().slice(0, 10);
    const referenceNumber =
      offerIdentity(item).reference;
    const details = await offerDetails(item);
    const pdfBuffer = await generateOfferLetterPdfBuffer({ ...details, referenceNumber, issueDate });
    res
      .set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="offer-letter-preview.pdf"`,
        "Cache-Control": "private, no-store",
      })
      .send(pdfBuffer);
  }),
);

internshipAdminRouter.post(
  "/offer-letters/send",
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        items: z.array(offerLetterItemSchema).min(1).max(50),
      })
      .strict()
      .parse(req.body);

    if (!isOutboundEmailConfigured() || isEmailTestMode()) {
      throw new ApiError(503, "Company email delivery must be configured for candidate dispatch.");
    }
    const results: Array<{
      candidateName: string;
      candidateEmail: string;
      referenceNumber: string;
      status: "SENT" | "FAILED";
      stage: "GENERATED" | "STORED" | "DISPATCHED" | "FAILED";
      states: {
        generated: boolean;
        stored: boolean;
        dispatched: boolean;
        failed: boolean;
      };
      pdfUrl: string | null;
      error: string | null;
    }> = [];

    for (const item of body.items) {
      const { reference: referenceNumber, fingerprint } = offerIdentity(item);
      let issuanceId: string | undefined;
      let claim: string | undefined;
      let generated = false;
      let stored = false;
      let dispatched = false;
      let pdfUrl: string | null = null;
      let storageError: string | null = null;

      try {
        const details = await offerDetails(item);
        const recipientEmail = item.candidateEmail.trim().toLowerCase();
        const matchedUser = await db.user.findUnique({ where: { email: recipientEmail }, select: { id: true } });
        if (item.userId && matchedUser?.id !== item.userId) throw new ApiError(409, "Candidate account and email do not match.");
        const existing = await db.employeeCertificate.findUnique({
          where: { certificateCode: referenceNumber }, select: { id: true, userId: true, fileUrl: true },
        });
        if (existing && existing.userId !== matchedUser?.id) throw new ApiError(409, "This offer reference belongs to another candidate.");
        const record = await db.offerLetterIssuance.upsert({
          where: { reference: referenceNumber }, update: {},
          create: { reference: referenceNumber, fingerprint, recipientId: matchedUser?.id ?? null },
        });
        if (record.fingerprint !== fingerprint) throw new ApiError(409, "This reference belongs to another offer.");
        issuanceId = record.id;
        const issueDate = item.issueDate ?? record.createdAt.toISOString().slice(0, 10);
        if (!record.dispatchedAt) {
          claim = crypto.randomUUID();
          const claimed = await db.offerLetterIssuance.updateMany({
            where: { id: record.id, dispatchedAt: null, dispatchClaim: null }, data: { dispatchClaim: claim },
          });
          if (!claimed.count) throw new Error("Dispatch is already recorded or in progress. Refresh before retrying.");
        }
        const key = offerKey(record.id);
        const previous = record.storedAt ? await getVaultObject(key) : null;
        let pdfBuffer: Buffer;
        if (previous) {
          pdfBuffer = Buffer.from(previous.body);
          generated = true;
          stored = true;
        } else {
          if (record.dispatchedAt) throw new ApiError(409, "The original issued file is unavailable.");
          pdfBuffer = await generateOfferLetterPdfBuffer({ ...details, referenceNumber, issueDate });
          generated = true;
          await db.offerLetterIssuance.update({
            where: { id: record.id }, data: { generatedAt: record.generatedAt ?? new Date() },
          });
          try {
            await putVaultObject({ key, body: pdfBuffer, contentType: "application/pdf", uploadedBy: req.user!.id });
            const file = await getVaultObject(key);
            if (!file || !pdfBuffer.equals(file.body)) throw new Error("Offer verification failed.");
            await db.offerLetterIssuance.update({ where: { id: record.id }, data: { storedAt: new Date() } });
            stored = true;
          } catch {
            storageError = "Offer file could not be retrieved from storage.";
            throw new Error(storageError);
          }
        }
        pdfUrl = `/api/v1/admin/internships/offer-files/${record.id}`;

        const safeFileName = `Axivon-Offer-Letter-${referenceNumber.replace(/[^a-zA-Z0-9_-]/g, "-")}.pdf`;
        if (matchedUser && stored && pdfUrl) {
          await db.employeeCertificate.upsert({
            where: { certificateCode: referenceNumber },
            update: { fileUrl: internOfferUrl(record.id) },
            create: {
              userId: matchedUser.id, title: `${details.isInternship ? "Internship Offer Letter" : "Offer Letter"} - ${item.designation}`, category: "INTERNSHIP",
              certificateCode: referenceNumber, issuedAt: new Date(issueDate), fileUrl: internOfferUrl(record.id),
              fileName: safeFileName, mimeType: "application/pdf", issuedById: req.user!.id,
            },
          });
        }
        if (record.dispatchedAt) {
          results.push({ candidateName: item.candidateName, candidateEmail: item.candidateEmail, referenceNumber,
            status: "SENT", stage: "DISPATCHED", states: { generated, stored, dispatched: true, failed: false }, pdfUrl, error: null });
          continue;
        }
        const emailStatus = await dispatchEmailWithStatus({
          to: item.candidateEmail,
          templateKey: "INTERNSHIP_OFFER_LETTER",
          eventKey: `offer-letter:${referenceNumber}`,
          variables: {
            candidateName: details.candidateName,
            designation: details.designation,
            isInternship: details.isInternship,
            portalUrl: matchedUser && item.userId ? websiteUrl(req.hostname) + "/intern" : null,
            referenceNumber,
            startDate: item.startDate,
            endDate: item.endDate,
            pdfUrl: null,
          },
          attachments: [
            {
              filename: safeFileName,
              contentBase64: pdfBuffer.toString("base64"),
              contentType: "application/pdf",
            },
          ],
        });
        dispatched = Boolean(emailStatus.emailSent);
        await db.offerLetterIssuance.updateMany({
          where: { id: record.id, dispatchClaim: claim },
          data: { dispatchClaim: null, dispatchedAt: dispatched ? new Date() : null, failedAt: dispatched ? null : new Date() },
        });

        if (item.applicationId && dispatched) {
          await db.careerApplication
            .update({
              where: { id: item.applicationId },
              data: {
                reviewedById: req.user!.id,
                reviewedAt: new Date(),
              },
            })
            .catch(() => {});
        }

        const stage: "GENERATED" | "STORED" | "DISPATCHED" | "FAILED" = dispatched
          ? "DISPATCHED"
          : stored
            ? "STORED"
            : generated
              ? "GENERATED"
              : "FAILED";

        results.push({
          candidateName: item.candidateName,
          candidateEmail: item.candidateEmail,
          referenceNumber,
          status: dispatched ? "SENT" : "FAILED",
          stage,
          states: {
            generated,
            stored,
            dispatched,
            failed: !dispatched,
          },
          pdfUrl: stored ? pdfUrl : null,
          error: emailStatus.emailError || storageError,
        });
      } catch (err: unknown) {
        if (issuanceId && claim && !dispatched) {
          await db.offerLetterIssuance.updateMany({ where: { id: issuanceId, dispatchClaim: claim ?? null, dispatchedAt: null },
            data: { dispatchClaim: null, failedAt: new Date() } });
        }
        results.push({
          candidateName: item.candidateName,
          candidateEmail: item.candidateEmail,
          referenceNumber,
          status: "FAILED",
          stage: stored ? "STORED" : generated ? "GENERATED" : "FAILED",
          states: {
            generated,
            stored,
            dispatched,
            failed: true,
          },
          pdfUrl: stored ? pdfUrl : null,
          error: (err as Error)?.message || "Offer letter dispatch failed",
        });
      }
    }

    res.status(200).json({ results });
  }),
);
