import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";

export async function GET(
  req: Request,
  props: { params: Promise<{ [key: string]: string }> },
) {
  const params = await props.params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");
  const document = await db.knowledgeDocument.findUnique({
    where: { id: params.id },
    include: {
      createdBy: { select: { id: true, name: true } },
      updatedBy: { select: { id: true, name: true } },
    },
  });
  if (!document) throw new ApiError(404, "Knowledge document not found.");
  return Response.json({ success: true, data: document });
}

export async function PATCH(
  req: Request,
  props: { params: Promise<{ [key: string]: string }> },
) {
  const params = await props.params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const body = req.body;
  const {
    title,
    category,
    content,
    sourceType,
    sourceReference,
    tags,
    status,
  } = body;

  const existing = await db.knowledgeDocument.findUnique({
    where: { id: params.id },
  });
  if (!existing) throw new ApiError(404, "Knowledge document not found.");

  const contentChanged = content && content.trim() !== existing.content;

  const document = await db.knowledgeDocument.update({
    where: { id: params.id },
    data: {
      ...(title && { title: title.trim() }),
      ...(category && { category }),
      ...(content && { content: content.trim() }),
      ...(sourceType && { sourceType }),
      ...(sourceReference !== undefined && {
        sourceReference: sourceReference?.trim() || null,
      }),
      ...(Array.isArray(tags) && { tags }),
      ...(status && { status }),
      ...(contentChanged && { version: existing.version + 1 }),
      updatedById: userId || null,
    },
  });

  return Response.json({ success: true, data: document });
}

export async function DELETE(
  req: Request,
  props: { params: Promise<{ [key: string]: string }> },
) {
  const params = await props.params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const existing = await db.knowledgeDocument.findUnique({
    where: { id: params.id },
  });
  if (!existing) throw new ApiError(404, "Knowledge document not found.");

  const { searchParams } = new URL(req.originalUrl, "http://localhost");
  const permanent = searchParams.get("permanent") === "true";

  if (permanent) {
    await db.knowledgeDocument.delete({ where: { id: params.id } });
    return Response.json({
      success: true,
      message: "Document permanently deleted.",
    });
  }

  await db.knowledgeDocument.update({
    where: { id: params.id },
    data: { status: "ARCHIVED", updatedById: userId || null },
  });

  return Response.json({ success: true, message: "Document archived." });
}
