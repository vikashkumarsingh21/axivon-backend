import { Router, Request, Response } from "express";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole } from "../../middleware/auth";

export const adminBlogRouter = Router();

// Protect all admin blog & affiliate routes
adminBlogRouter.use(requireAuth);
adminBlogRouter.use(requireRole("ADMIN", "FOUNDER", "CO_FOUNDER"));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function calculateReadingTime(content: string): number {
  const words = content.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}

async function generateUniqueBlogSlug(base: string, excludeId?: string): Promise<string> {
  const cleanBase = slugify(base) || `post-${Date.now()}`;
  let slug = cleanBase;
  let counter = 1;

  while (true) {
    const existing = await db.blogPost.findUnique({ where: { slug } });
    if (!existing || existing.id === excludeId) {
      return slug;
    }
    slug = `${cleanBase}-${counter}`;
    counter++;
  }
}

async function generateUniqueAffiliateSlug(base: string, excludeId?: string): Promise<string> {
  const cleanBase = slugify(base) || `affiliate-${Date.now()}`;
  let slug = cleanBase;
  let counter = 1;

  while (true) {
    const existing = await db.affiliateResource.findUnique({ where: { slug } });
    if (!existing || existing.id === excludeId) {
      return slug;
    }
    slug = `${cleanBase}-${counter}`;
    counter++;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. BLOG POSTS (CRUD)
// ─────────────────────────────────────────────────────────────────────────────

const structuredSectionSchema = z.object({
  heading: z.string().trim().min(1, "Section heading is required").max(200),
  body: z.string().trim().default(""),
  bullets: z.array(z.string().trim().min(1)).optional().default([]),
  note: z.string().trim().max(500).optional().nullable(),
});

const blogFaqSchema = z.object({
  question: z.string().trim().min(2, "FAQ question is required").max(300),
  answer: z.string().trim().min(2, "FAQ answer is required").max(2000),
});

function compileStructuredContent(
  content?: string | null,
  sections?: Array<{ heading: string; body?: string; bullets?: string[]; note?: string | null }> | null,
  faqs?: Array<{ question: string; answer: string }> | null
): string {
  const trimmed = (content || "").trim();
  if (trimmed.length >= 10) return trimmed;

  const parts: string[] = [];
  for (const sec of sections || []) {
    parts.push(`## ${sec.heading}`);
    if (sec.body?.trim()) parts.push(sec.body.trim());
    if (sec.bullets && sec.bullets.length > 0) {
      parts.push(sec.bullets.map((b) => `- ${b}`).join("\n"));
    }
    if (sec.note?.trim()) {
      parts.push(`> ${sec.note.trim()}`);
    }
  }
  if (faqs && faqs.length > 0) {
    parts.push("## Frequently Asked Questions");
    for (const f of faqs) {
      parts.push(`### ${f.question}\n\n${f.answer}`);
    }
  }
  return parts.join("\n\n").trim();
}

function calculateStructuredReadingTime(
  content: string,
  sections?: Array<{ heading?: string; body?: string; bullets?: string[]; note?: string | null }> | null,
  faqs?: Array<{ question?: string; answer?: string }> | null
): number {
  const sectionText = (sections || [])
    .map((s) => [s.heading, s.body, ...(s.bullets || []), s.note].filter(Boolean).join(" "))
    .join(" ");
  const faqText = (faqs || []).map((f) => `${f.question || ""} ${f.answer || ""}`).join(" ");
  const combined = `${content} ${sectionText} ${faqText}`.trim();
  return calculateReadingTime(combined);
}

const blogPostCreateSchema = z.object({
  title: z.string().min(2, "Title must be at least 2 characters").max(200),
  slug: z.string().optional(),
  excerpt: z.string().min(5, "Excerpt must be at least 5 characters").max(1000),
  content: z.string().optional().default(""),
  coverImage: z.string().optional().nullable(),
  category: z.string().default("Engineering"),
  tags: z.union([z.array(z.string()), z.string()]).optional(),
  metaTitle: z.string().max(200).optional().nullable(),
  metaDescription: z.string().max(500).optional().nullable(),
  structuredSections: z.array(structuredSectionSchema).optional().nullable(),
  faqs: z.array(blogFaqSchema).optional().nullable(),
  ctaLabel: z.string().trim().max(120).optional().nullable(),
  ctaHref: z.string().trim().max(300).optional().nullable(),
  status: z.enum(["DRAFT", "PUBLISHED"]).default("DRAFT"),
  featuredAffiliateIds: z.array(z.string()).optional().default([]),
});

const blogPostUpdateSchema = z.object({
  title: z.string().min(2).max(200).optional(),
  slug: z.string().optional(),
  excerpt: z.string().min(5).max(1000).optional(),
  content: z.string().optional(),
  coverImage: z.string().optional().nullable(),
  category: z.string().optional(),
  tags: z.union([z.array(z.string()), z.string()]).optional(),
  metaTitle: z.string().max(200).optional().nullable(),
  metaDescription: z.string().max(500).optional().nullable(),
  structuredSections: z.array(structuredSectionSchema).optional().nullable(),
  faqs: z.array(blogFaqSchema).optional().nullable(),
  ctaLabel: z.string().trim().max(120).optional().nullable(),
  ctaHref: z.string().trim().max(300).optional().nullable(),
  status: z.enum(["DRAFT", "PUBLISHED"]).optional(),
  featuredAffiliateIds: z.array(z.string()).optional(),
});

/**
 * GET /api/v1/admin/blog — List all posts (Draft + Published) with view counts
 */
adminBlogRouter.get(
  "/blog",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const category = req.query.category as string | undefined;
    const search = req.query.search as string | undefined;
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "50"), 10)));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (status && status !== "ALL") {
      where.status = status;
    }
    if (category && category !== "ALL") {
      where.category = category;
    }
    if (search && search.trim()) {
      const q = search.trim();
      where.OR = [
        { title: { contains: q, mode: "insensitive" } },
        { excerpt: { contains: q, mode: "insensitive" } },
        { tags: { has: q } },
      ];
    }

    const [posts, total] = await Promise.all([
      db.blogPost.findMany({
        where,
        include: {
          author: {
            select: {
              id: true,
              name: true,
              email: true,
              avatarUrl: true,
            },
          },
        },
        orderBy: [{ createdAt: "desc" }],
        skip,
        take: limit,
      }),
      db.blogPost.count({ where }),
    ]);

    res.status(200).json({
      success: true,
      posts,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  })
);

/**
 * POST /api/v1/admin/blog — Create post (auto-generate slug, auto-calculate reading time)
 */
adminBlogRouter.post(
  "/blog",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = blogPostCreateSchema.parse(req.body);
    const authorId = req.user!.id;

    const compiledContent = compileStructuredContent(
      parsed.content,
      parsed.structuredSections,
      parsed.faqs
    );
    if (!compiledContent || compiledContent.length < 10) {
      throw new ApiError(400, "Please add article content or at least one structured section.");
    }

    const slug = await generateUniqueBlogSlug(parsed.slug || parsed.title);
    const readingTimeMin = calculateStructuredReadingTime(
      compiledContent,
      parsed.structuredSections,
      parsed.faqs
    );
    const tagsArray = Array.isArray(parsed.tags)
      ? parsed.tags
      : parsed.tags
      ? parsed.tags.split(",").map((t) => t.trim()).filter(Boolean)
      : [];

    const publishedAt = parsed.status === "PUBLISHED" ? new Date() : null;

    const post = await db.blogPost.create({
      data: {
        title: parsed.title.trim(),
        slug,
        excerpt: parsed.excerpt.trim(),
        content: compiledContent,
        coverImage: parsed.coverImage || null,
        category: parsed.category.trim(),
        tags: tagsArray,
        metaTitle: parsed.metaTitle ? parsed.metaTitle.trim() : null,
        metaDescription: parsed.metaDescription ? parsed.metaDescription.trim() : null,
        structuredSections: parsed.structuredSections ?? undefined,
        faqs: parsed.faqs ?? undefined,
        ctaLabel: parsed.ctaLabel ? parsed.ctaLabel.trim() : null,
        ctaHref: parsed.ctaHref ? parsed.ctaHref.trim() : null,
        readingTimeMin,
        status: parsed.status,
        publishedAt,
        authorId,
        featuredAffiliateIds: parsed.featuredAffiliateIds || [],
      },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            email: true,
            avatarUrl: true,
          },
        },
      },
    });

    res.status(201).json({
      success: true,
      post,
      message: "Blog post created successfully.",
    });
  })
);

/**
 * PATCH /api/v1/admin/blog/:id — Edit post, toggle DRAFT / PUBLISHED
 */
adminBlogRouter.patch(
  "/blog/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id;
    const parsed = blogPostUpdateSchema.parse(req.body);

    const existing = await db.blogPost.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Blog post not found.");
    }

    const updateData: any = {};

    if (parsed.title !== undefined) updateData.title = parsed.title.trim();
    if (parsed.excerpt !== undefined) updateData.excerpt = parsed.excerpt.trim();
    if (parsed.coverImage !== undefined) updateData.coverImage = parsed.coverImage || null;
    if (parsed.category !== undefined) updateData.category = parsed.category.trim();
    if (parsed.metaTitle !== undefined) updateData.metaTitle = parsed.metaTitle ? parsed.metaTitle.trim() : null;
    if (parsed.metaDescription !== undefined) updateData.metaDescription = parsed.metaDescription ? parsed.metaDescription.trim() : null;
    if (parsed.structuredSections !== undefined) updateData.structuredSections = parsed.structuredSections ?? null;
    if (parsed.faqs !== undefined) updateData.faqs = parsed.faqs ?? null;
    if (parsed.ctaLabel !== undefined) updateData.ctaLabel = parsed.ctaLabel ? parsed.ctaLabel.trim() : null;
    if (parsed.ctaHref !== undefined) updateData.ctaHref = parsed.ctaHref ? parsed.ctaHref.trim() : null;
    if (parsed.featuredAffiliateIds !== undefined) updateData.featuredAffiliateIds = parsed.featuredAffiliateIds;

    if (parsed.tags !== undefined) {
      updateData.tags = Array.isArray(parsed.tags)
        ? parsed.tags
        : parsed.tags.split(",").map((t) => t.trim()).filter(Boolean);
    }

    if (parsed.content !== undefined || parsed.structuredSections !== undefined || parsed.faqs !== undefined) {
      const nextSections =
        parsed.structuredSections !== undefined
          ? parsed.structuredSections
          : ((existing as any).structuredSections as any[] | null);
      const nextFaqs =
        parsed.faqs !== undefined
          ? parsed.faqs
          : ((existing as any).faqs as any[] | null);
      const nextContent = compileStructuredContent(
        parsed.content !== undefined ? parsed.content : existing.content,
        nextSections,
        nextFaqs
      );
      if (nextContent) {
        updateData.content = nextContent;
        updateData.readingTimeMin = calculateStructuredReadingTime(nextContent, nextSections, nextFaqs);
      }
    }

    if (parsed.slug !== undefined && parsed.slug.trim()) {
      updateData.slug = await generateUniqueBlogSlug(parsed.slug, id);
    }

    if (parsed.status !== undefined) {
      updateData.status = parsed.status;
      if (parsed.status === "PUBLISHED" && !existing.publishedAt) {
        updateData.publishedAt = new Date();
      }
    }

    const post = await db.blogPost.update({
      where: { id },
      data: updateData,
      include: {
        author: {
          select: {
            id: true,
            name: true,
            email: true,
            avatarUrl: true,
          },
        },
      },
    });

    res.status(200).json({
      success: true,
      post,
      message: "Blog post updated successfully.",
    });
  })
);

/**
 * DELETE /api/v1/admin/blog/:id — Delete post
 */
adminBlogRouter.delete(
  "/blog/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id;

    const existing = await db.blogPost.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Blog post not found.");
    }

    await db.blogPost.delete({ where: { id } });

    res.status(200).json({
      success: true,
      message: "Blog post deleted successfully.",
    });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// 2. TECH AFFILIATES (CRUD)
// ─────────────────────────────────────────────────────────────────────────────

const affiliateCreateSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters").max(100),
  slug: z.string().optional(),
  category: z.string().default("Hosting"),
  tagline: z.string().min(2, "Tagline must be at least 2 characters").max(200),
  description: z.string().min(5, "Description must be at least 5 characters"),
  affiliateUrl: z.string().url("Valid affiliate URL is required"),
  badgeText: z.string().max(50).optional().nullable(),
  logoUrl: z.string().optional().nullable(),
  isActive: z.boolean().default(true),
  displayOrder: z.number().int().default(0),
});

const affiliateUpdateSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  slug: z.string().optional(),
  category: z.string().optional(),
  tagline: z.string().min(2).max(200).optional(),
  description: z.string().min(5).optional(),
  affiliateUrl: z.string().url().optional(),
  badgeText: z.string().max(50).optional().nullable(),
  logoUrl: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
  displayOrder: z.number().int().optional(),
});

/**
 * GET /api/v1/admin/affiliates — List all affiliates with click analytics
 */
adminBlogRouter.get(
  "/affiliates",
  asyncHandler(async (_req: Request, res: Response) => {
    const affiliates = await db.affiliateResource.findMany({
      orderBy: [{ displayOrder: "asc" }, { createdAt: "desc" }],
    });

    const totalClicks = affiliates.reduce((sum: number, a: any) => sum + (a.clickCount || 0), 0);

    res.status(200).json({
      success: true,
      affiliates,
      analytics: {
        totalAffiliates: affiliates.length,
        activeAffiliates: affiliates.filter((a: any) => a.isActive).length,
        totalClicks,
      },
    });
  })
);

/**
 * POST /api/v1/admin/affiliates — Create affiliate resource
 */
adminBlogRouter.post(
  "/affiliates",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = affiliateCreateSchema.parse(req.body);
    const slug = await generateUniqueAffiliateSlug(parsed.slug || parsed.name);

    const affiliate = await db.affiliateResource.create({
      data: {
        name: parsed.name.trim(),
        slug,
        category: parsed.category.trim(),
        tagline: parsed.tagline.trim(),
        description: parsed.description.trim(),
        affiliateUrl: parsed.affiliateUrl.trim(),
        badgeText: parsed.badgeText ? parsed.badgeText.trim() : null,
        logoUrl: parsed.logoUrl ? parsed.logoUrl.trim() : null,
        isActive: parsed.isActive,
        displayOrder: parsed.displayOrder,
      },
    });

    res.status(201).json({
      success: true,
      affiliate,
      message: "Affiliate resource created successfully.",
    });
  })
);

/**
 * PATCH /api/v1/admin/affiliates/:id — Update affiliate resource
 */
adminBlogRouter.patch(
  "/affiliates/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id;
    const parsed = affiliateUpdateSchema.parse(req.body);

    const existing = await db.affiliateResource.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Affiliate resource not found.");
    }

    const updateData: any = {};
    if (parsed.name !== undefined) updateData.name = parsed.name.trim();
    if (parsed.category !== undefined) updateData.category = parsed.category.trim();
    if (parsed.tagline !== undefined) updateData.tagline = parsed.tagline.trim();
    if (parsed.description !== undefined) updateData.description = parsed.description.trim();
    if (parsed.affiliateUrl !== undefined) updateData.affiliateUrl = parsed.affiliateUrl.trim();
    if (parsed.badgeText !== undefined) updateData.badgeText = parsed.badgeText ? parsed.badgeText.trim() : null;
    if (parsed.logoUrl !== undefined) updateData.logoUrl = parsed.logoUrl ? parsed.logoUrl.trim() : null;
    if (parsed.isActive !== undefined) updateData.isActive = parsed.isActive;
    if (parsed.displayOrder !== undefined) updateData.displayOrder = parsed.displayOrder;

    if (parsed.slug !== undefined && parsed.slug.trim()) {
      updateData.slug = await generateUniqueAffiliateSlug(parsed.slug, id);
    }

    const affiliate = await db.affiliateResource.update({
      where: { id },
      data: updateData,
    });

    res.status(200).json({
      success: true,
      affiliate,
      message: "Affiliate resource updated successfully.",
    });
  })
);

/**
 * DELETE /api/v1/admin/affiliates/:id — Delete affiliate resource
 */
adminBlogRouter.delete(
  "/affiliates/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const id = req.params.id;

    const existing = await db.affiliateResource.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Affiliate resource not found.");
    }

    await db.affiliateResource.delete({ where: { id } });

    res.status(200).json({
      success: true,
      message: "Affiliate resource deleted successfully.",
    });
  })
);
