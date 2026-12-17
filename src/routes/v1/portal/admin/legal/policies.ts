import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";

import {
  DEFAULT_LEGAL_POLICIES,
  seedDefaultPoliciesIfEmpty,
} from "@/lib/legal/legal-db";

export async function GET(req: Request) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  // Auto seed default policies if database has 0 policies
  await seedDefaultPoliciesIfEmpty();

  let policies: any[] = [];
  try {
    policies = await db.legalPolicy.findMany({
      include: {
        publishedBy: {
          select: { id: true, name: true, email: true },
        },
        versions: {
          orderBy: { createdAt: "desc" },
          take: 3,
        },
      },
      orderBy: { updatedAt: "desc" },
    });
  } catch {
    // Fallback
    policies = DEFAULT_LEGAL_POLICIES as any[];
  }

  if (policies.length === 0) {
    policies = DEFAULT_LEGAL_POLICIES as any[];
  }

  const stats = {
    total: policies.length,
    published: policies.filter((p) => p.status === "PUBLISHED").length,
    draft: policies.filter((p) => p.status === "DRAFT").length,
    inReview: policies.filter((p) => p.status === "IN_REVIEW").length,
    missingDetailsCount: policies.filter(
      (p) => p.missingDetails && p.missingDetails.length > 0,
    ).length,
    requiringApprovalCount: policies.filter((p) => p.requiresApproval).length,
  };

  return Response.json({ success: true, policies, stats });
}

export async function POST(req: Request) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const body = req.body;
  const {
    slug,
    title,
    category,
    summary,
    content,
    version = "1.0.0",
    status = "DRAFT",
    requiresApproval = false,
    missingDetails = [],
  } = body;

  if (!slug?.trim() || !title?.trim() || !content?.trim()) {
    return Response.json(
      { error: "Slug, title, and content are required." },
      { status: 400 },
    );
  }

  const cleanSlug = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-");

  const existing = await db.legalPolicy.findUnique({
    where: { slug: cleanSlug },
  });

  if (existing) {
    return Response.json(
      { error: `A policy with slug "${cleanSlug}" already exists.` },
      { status: 409 },
    );
  }

  const policy = await db.legalPolicy.create({
    data: {
      slug: cleanSlug,
      title: title.trim(),
      category: category || "CORE_LEGAL",
      summary: summary?.trim() || "",
      content: content.trim(),
      version,
      status,
      requiresApproval: Boolean(requiresApproval),
      missingDetails: Array.isArray(missingDetails) ? missingDetails : [],
      publishedAt: status === "PUBLISHED" ? new Date() : null,
      publishedById: status === "PUBLISHED" ? userId : null,
    },
  });

  return Response.json({ success: true, policy }, { status: 201 });
}
