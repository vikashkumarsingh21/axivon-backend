import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";

interface Params {
  params: Promise<{ id: string }>;
}

function parseDateOrNull(val: unknown): Date | null {
  if (!val || typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  return isNaN(parsed.getTime()) ? null : parsed;
}

export async function GET(req: Request, { params }: Params) {
  const { id } = await params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const poster = await db.loginPagePoster.findUnique({
    where: { id },
    include: {
      createdBy: {
        select: { id: true, name: true, email: true },
      },
    },
  });

  if (!poster) {
    return Response.json({ error: "Poster not found" }, { status: 404 });
  }

  return Response.json({ poster });
}

export async function PATCH(req: Request, { params }: Params) {
  const { id } = await params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const body = req.body;
  const {
    title,
    subtitle,
    imageUrl,
    altText,
    ctaLabel,
    ctaUrl,
    displayOrder,
    status,
    startsAt,
    endsAt,
    internalNotes,
  } = body;

  const existing = await db.loginPagePoster.findUnique({
    where: { id },
  });

  if (!existing) {
    return Response.json({ error: "Poster not found" }, { status: 404 });
  }

  const validStatuses = ["DRAFT", "ACTIVE", "SCHEDULED", "INACTIVE"];

  const updated = await db.loginPagePoster.update({
    where: { id },
    data: {
      ...(title !== undefined && { title: title.trim() }),
      ...(subtitle !== undefined && { subtitle: subtitle?.trim() || null }),
      ...(imageUrl !== undefined && { imageUrl: imageUrl.trim() }),
      ...(altText !== undefined && { altText: altText?.trim() || null }),
      ...(ctaLabel !== undefined && { ctaLabel: ctaLabel?.trim() || null }),
      ...(ctaUrl !== undefined && { ctaUrl: ctaUrl?.trim() || null }),
      ...(displayOrder !== undefined && {
        displayOrder:
          typeof displayOrder === "number"
            ? displayOrder
            : parseInt(String(displayOrder), 10) || 0,
      }),
      ...(status !== undefined && {
        status: validStatuses.includes(status) ? status : existing.status,
      }),
      ...(startsAt !== undefined && { startsAt: parseDateOrNull(startsAt) }),
      ...(endsAt !== undefined && { endsAt: parseDateOrNull(endsAt) }),
      ...(internalNotes !== undefined && {
        internalNotes: internalNotes?.trim() || null,
      }),
    },
  });

  return Response.json({ success: true, poster: updated });
}

export async function DELETE(req: Request, { params }: Params) {
  const { id } = await params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const existing = await db.loginPagePoster.findUnique({
    where: { id },
  });

  if (!existing) {
    return Response.json({ error: "Poster not found" }, { status: 404 });
  }

  await db.loginPagePoster.delete({ where: { id } });

  return Response.json({ success: true });
}
