import { Prisma } from "@prisma/client";

export type Tx = Prisma.TransactionClient;

export type TaskWithAttempts = Prisma.InternAssignmentGetPayload<{
  include: { attempts: true };
}>;

export const MILESTONE_DEFINITIONS = [
  {
    channel: "F0_LINKEDIN_EXP",
    code: "F0",
    title: "Add Axivon Internship to LinkedIn Experience",
    description:
      "Add your Software / AI Engineering Intern role at Axivon Technologies on LinkedIn.",
    points: 40,
  },
  {
    channel: "F1_JOINING_POST",
    code: "F1",
    title: "Day-1 Joining Post on LinkedIn",
    description:
      "Share a short announcement post about starting your internship at Axivon Technologies.",
    points: 40,
  },
  {
    channel: "F2_MAPS_AUDIT",
    code: "F2",
    title: "Google Maps Listing Accuracy Audit",
    description:
      "Review listing details (hours, address, accessibility) and submit your audit notes or link.",
    points: 40,
  },
  {
    channel: "F3_DIRECTORY_REVIEW",
    code: "F3",
    title: "Directory Listing & Outreach Proof",
    description:
      "Complete an approved directory review or consent-based community outreach note.",
    points: 40,
  },
] as const;

export const PORTFOLIO_SECTION_KEYS = [
  "internship",
  "featuredProject",
  "internshipWork",
  "writing",
  "badges",
  "skills",
  "education",
  "ownProjects",
  "otherExperience",
  "certifications",
  "achievements",
] as const;

export function verdict(task: TaskWithAttempts, kind: string) {
  return task.attempts.find((a) => a.kind === kind)?.status;
}

export function taskState(tasks: TaskWithAttempts[], task: TaskWithAttempts) {
  const curriculum = tasks.filter((t) => t.position >= 1);
  if (
    curriculum.filter((t) => t.position < task.position).length < task.position - 1 ||
    curriculum.some(
      (t) => t.position < task.position && verdict(t, "WORK") !== "VERIFIED",
    )
  ) {
    return "LOCKED";
  }
  const workStatus = verdict(task, "WORK");
  if (workStatus) return workStatus;
  if (task.startedAt) return "IN_PROGRESS";
  return "AVAILABLE";
}

function toIstDateKey(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function computeAttendanceStreaks(dates: Date[]): {
  currentStreak: number;
  bestStreak: number;
} {
  if (!dates.length) return { currentStreak: 0, bestStreak: 0 };
  const uniqueDays = Array.from(new Set(dates.map(toIstDateKey))).sort();
  let best = 1;
  let run = 1;
  for (let i = 1; i < uniqueDays.length; i++) {
    const prev = Date.parse(uniqueDays[i - 1] + "T00:00:00Z");
    const curr = Date.parse(uniqueDays[i] + "T00:00:00Z");
    if (curr - prev === 86400000) {
      run += 1;
      if (run > best) best = run;
    } else {
      run = 1;
    }
  }
  const todayKey = toIstDateKey(new Date());
  const yesterdayKey = toIstDateKey(new Date(Date.now() - 86400000));
  const lastDay = uniqueDays[uniqueDays.length - 1];
  const current = lastDay === todayKey || lastDay === yesterdayKey ? run : 0;
  return { currentStreak: current, bestStreak: best };
}

export interface PointsHistoryEntry {
  id: string;
  source: "TASK" | "BOOSTER" | "MILESTONE";
  title: string;
  delta: number;
  date: string;
}

export interface BadgeItem {
  id: string;
  title: string;
  description: string;
  criteria: string;
  earned: boolean;
  earnedAt: string | null;
}

export function computeInternMetrics(params: {
  tasks: TaskWithAttempts[];
  attendanceDates: Date[];
  showcaseCount: number;
}) {
  const curriculum = params.tasks.filter((t) => t.position >= 1);
  const milestoneTask = params.tasks.find((t) => t.position === 0);

  const history: PointsHistoryEntry[] = [];
  let verifiedTasks = 0;
  let verifiedProofs = 0;
  let verifiedBlogOrBacklink = 0;
  let firstTaskDate: string | null = null;
  let firstProofDate: string | null = null;
  let firstBlogDate: string | null = null;

  for (const t of curriculum) {
    const work = t.attempts.find(
      (a) => a.kind === "WORK" && a.status === "VERIFIED",
    );
    if (work) {
      verifiedTasks += 1;
      const at = (work.reviewedAt || work.submittedAt).toISOString();
      if (!firstTaskDate || at < firstTaskDate) firstTaskDate = at;
      history.push({
        id: work.id,
        source: "TASK",
        title: `Task ${t.position}: ${t.title}`,
        delta: 100,
        date: at,
      });
    }
    const proof = t.attempts.find(
      (a) => a.kind === "PROOF" && a.status === "VERIFIED",
    );
    if (proof) {
      verifiedProofs += 1;
      const at = (proof.reviewedAt || proof.submittedAt).toISOString();
      if (!firstProofDate || at < firstProofDate) firstProofDate = at;
      if (proof.channel === "BLOG_POST" || proof.channel === "BACKLINK") {
        verifiedBlogOrBacklink += 1;
        if (!firstBlogDate || at < firstBlogDate) firstBlogDate = at;
      }
      history.push({
        id: proof.id,
        source: "BOOSTER",
        title: `Presence Booster (${proof.channel || "LINKEDIN"}) · Task ${t.position}`,
        delta: 50,
        date: at,
      });
    }
  }

  let verifiedMilestones = 0;
  let secondMilestoneDate: string | null = null;
  const milestoneDates: string[] = [];
  if (milestoneTask) {
    for (const def of MILESTONE_DEFINITIONS) {
      const m = milestoneTask.attempts.find(
        (a) =>
          a.kind === "MILESTONE" &&
          a.channel === def.channel &&
          a.status === "VERIFIED",
      );
      if (m) {
        verifiedMilestones += 1;
        const at = (m.reviewedAt || m.submittedAt).toISOString();
        milestoneDates.push(at);
        history.push({
          id: m.id,
          source: "MILESTONE",
          title: `${def.code}: ${def.title}`,
          delta: def.points,
          date: at,
        });
      }
    }
  }
  milestoneDates.sort();
  if (milestoneDates.length >= 2) secondMilestoneDate = milestoneDates[1];

  history.sort((a, b) => (a.date < b.date ? 1 : -1));
  const totalPoints = history.reduce((sum, item) => sum + item.delta, 0);
  const { currentStreak, bestStreak } = computeAttendanceStreaks(
    params.attendanceDates,
  );

  const badges: BadgeItem[] = [
    {
      id: "first-task",
      title: "First Task",
      description: "Completed and verified your first assigned internship task.",
      criteria: "Verify at least 1 task",
      earned: verifiedTasks >= 1,
      earnedAt: firstTaskDate,
    },
    {
      id: "linkedin-star",
      title: "LinkedIn Star",
      description: "Submitted and verified community presence proof.",
      criteria: "Verify at least 1 presence booster",
      earned: verifiedProofs >= 1,
      earnedAt: firstProofDate,
    },
    {
      id: "blogger",
      title: "Blogger",
      description: "Published technical writing or backlink proof.",
      criteria: "Verify a blog post or backlink booster",
      earned: verifiedBlogOrBacklink >= 1,
      earnedAt: firstBlogDate,
    },
    {
      id: "week-streak",
      title: "Week Streak",
      description: "Checked in consistently for 5 consecutive days.",
      criteria: "Reach a 5-day attendance streak",
      earned: bestStreak >= 5,
      earnedAt: bestStreak >= 5 ? new Date().toISOString() : null,
    },
    {
      id: "campus-trailblazer",
      title: "Campus Trailblazer",
      description: "Completed multiple onboarding program milestones.",
      criteria: "Verify at least 2 program milestones",
      earned: verifiedMilestones >= 2,
      earnedAt: secondMilestoneDate,
    },
    {
      id: "launchpad-shipper",
      title: "Launchpad Shipper",
      description: "Published a verified project live to Axivon Launchpad.",
      criteria: "Publish 1 project to Launchpad",
      earned: params.showcaseCount >= 1,
      earnedAt: params.showcaseCount >= 1 ? new Date().toISOString() : null,
    },
    {
      id: "top-performer",
      title: "Top Performer",
      description: "Earned 300+ verified points across tasks and presence.",
      criteria: "Accumulate 300+ points",
      earned: totalPoints >= 300,
      earnedAt: totalPoints >= 300 ? history[0]?.date || null : null,
    },
  ];

  return {
    totalPoints,
    currentStreak,
    bestStreak,
    verifiedTasks,
    totalTasks: curriculum.length,
    verifiedProofs,
    verifiedMilestones,
    badges,
    earnedBadgesCount: badges.filter((b) => b.earned).length,
    pointsHistory: history,
  };
}
