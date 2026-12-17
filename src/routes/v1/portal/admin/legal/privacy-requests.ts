import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";

export async function GET(req: Request) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const { searchParams } = new URL(req.url, "http://localhost");
  const status = searchParams.get("status");
  const category = searchParams.get("category");

  const where: any = {};
  if (status && status !== "ALL") where.status = status;
  if (category && category !== "ALL") where.category = category;

  const requests = await db.privacyRequest.findMany({
    where,
    include: {
      assignedTo: {
        select: { id: true, name: true, email: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const stats = {
    total: requests.length,
    pending: requests.filter((r) => r.status === "PENDING").length,
    underReview: requests.filter((r) => r.status === "UNDER_REVIEW").length,
    fulfilled: requests.filter((r) => r.status === "FULFILLED").length,
    rejected: requests.filter((r) => r.status === "REJECTED").length,
  };

  return Response.json({ success: true, requests, stats });
}
