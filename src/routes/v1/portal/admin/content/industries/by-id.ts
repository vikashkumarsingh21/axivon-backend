import type { Request } from "express";

import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";

interface Params {
  params: Promise<{ id: string }>;
}

export async function GET(req: Request, { params }: Params) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");
  const { id } = await params;

  const industry = await db.websiteIndustry.findUnique({
    where: { id },
  });

  if (!industry) {
    return Response.json({ error: "Industry not found" }, { status: 404 });
  }

  return Response.json({ industry });
}

export async function PATCH(req: Request, { params }: Params) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");
  const { id } = await params;

  const body = req.body;
  const existing = await db.websiteIndustry.findUnique({
    where: { id },
  });

  if (!existing) {
    return Response.json({ error: "Industry not found" }, { status: 404 });
  }

  const {
    title,
    slug,
    description,
    tags,
    icon,
    displayOrder,
    status,
    relatedService,
    metaTitle,
    metaDescription,
  } = body;

  const updated = await db.websiteIndustry.update({
    where: { id },
    data: {
      ...(title !== undefined && { title: title.trim() }),
      ...(slug !== undefined && { slug: slug.trim() }),
      ...(description !== undefined && { description: description.trim() }),
      ...(tags !== undefined && { tags: Array.isArray(tags) ? tags : [] }),
      ...(icon !== undefined && { icon }),
      ...(displayOrder !== undefined && { displayOrder }),
      ...(status !== undefined && { status }),
      ...(relatedService !== undefined && {
        relatedService: relatedService || null,
      }),
      ...(metaTitle !== undefined && { metaTitle: metaTitle?.trim() || null }),
      ...(metaDescription !== undefined && {
        metaDescription: metaDescription?.trim() || null,
      }),
    },
  });

  return Response.json({ industry: updated });
}

export async function DELETE(req: Request, { params }: Params) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");
  const { id } = await params;

  const existing = await db.websiteIndustry.findUnique({
    where: { id },
  });

  if (!existing) {
    return Response.json({ error: "Industry not found" }, { status: 404 });
  }

  await db.websiteIndustry.delete({
    where: { id },
  });

  return Response.json({
    success: true,
    message: "Industry deleted successfully.",
  });
}
