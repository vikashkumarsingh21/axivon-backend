import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(req: Request, { params }: RouteParams) {
  const { id } = await params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const record = await db.privacyRequest.findUnique({
    where: { id },
    include: {
      assignedTo: {
        select: { id: true, name: true, email: true },
      },
    },
  });

  if (!record) {
    return Response.json(
      { error: "Privacy request not found" },
      { status: 404 },
    );
  }

  return Response.json({ success: true, request: record });
}

export async function PATCH(req: Request, { params }: RouteParams) {
  const { id } = await params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const body = req.body;
  const { status, resolutionNotes, assignedToId } = body;

  const existing = await db.privacyRequest.findUnique({
    where: { id },
  });

  if (!existing) {
    return Response.json(
      { error: "Privacy request not found" },
      { status: 404 },
    );
  }

  const updated = await db.privacyRequest.update({
    where: { id },
    data: {
      ...(status !== undefined && { status }),
      ...(resolutionNotes !== undefined && { resolutionNotes }),
      ...(assignedToId !== undefined && { assignedToId }),
      ...(status === "FULFILLED" || status === "REJECTED"
        ? { resolvedAt: new Date() }
        : {}),
    },
  });

  return Response.json({ success: true, request: updated });
}
