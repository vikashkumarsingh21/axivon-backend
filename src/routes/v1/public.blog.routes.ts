import { Router, Request, Response } from "express";
import { z } from "zod";
import { db, registerBackgroundTask } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";

export const publicBlogRouter = Router();

const blogListQuery = z.object({
  category: z.string().trim().max(100).optional(),
  search: z.string().trim().max(200).optional(),
  page: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(10_000)).default(1),
  limit: z.string().regex(/^\d+$/).transform((value) => Math.min(50, Math.max(1, Number(value)))).default(10),
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. PUBLIC BLOG ROUTES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/public/blog/sitemap-slugs — Lightweight list of { slug, updatedAt } for dynamic SEO sitemap
 * NOTE: Defined before /blog/:slug to avoid route collision
 */
publicBlogRouter.get(
  "/blog/sitemap-slugs",
  asyncHandler(async (_req: Request, res: Response) => {
    const posts = await db.blogPost.findMany({
      where: { status: "PUBLISHED" },
      select: {
        slug: true,
        updatedAt: true,
        publishedAt: true,
      },
      orderBy: { publishedAt: "desc" },
    });

    res.status(200).json({
      success: true,
      slugs: posts.map((p: any) => ({
        slug: p.slug,
        updatedAt: p.updatedAt.toISOString(),
        publishedAt: p.publishedAt ? p.publishedAt.toISOString() : p.updatedAt.toISOString(),
      })),
    });
  })
);

/**
 * GET /api/v1/public/blog — List PUBLISHED posts (supports ?category=, ?search=, ?page=, ?limit=)
 */
publicBlogRouter.get(
  "/blog",
  asyncHandler(async (req: Request, res: Response) => {
    const { category, search, page, limit } = blogListQuery.parse(req.query);
    const skip = (page - 1) * limit;

    const where: any = {
      status: "PUBLISHED",
    };

    if (category && category !== "ALL") {
      where.category = { equals: category, mode: "insensitive" };
    }

    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { excerpt: { contains: search, mode: "insensitive" } },
        { tags: { has: search } },
      ];
    }

    const [posts, total] = await Promise.all([
      db.blogPost.findMany({
        where,
        select: {
          id: true,
          title: true,
          slug: true,
          excerpt: true,
          coverImage: true,
          category: true,
          tags: true,
          readingTimeMin: true,
          publishedAt: true,
          views: true,
          createdAt: true,
          author: {
            select: {
              id: true,
              name: true,
              avatarUrl: true,
              designation: true,
            },
          },
        },
        orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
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
 * GET /api/v1/public/blog/:slug — Fetch single PUBLISHED post + linked featuredAffiliates, increment views
 */
publicBlogRouter.get(
  "/blog/:slug",
  asyncHandler(async (req: Request, res: Response) => {
    const slug = req.params.slug;

    const post = await db.blogPost.findFirst({
      where: {
        slug,
        status: "PUBLISHED",
      },
      include: {
        author: {
          select: {
            id: true,
            name: true,
            avatarUrl: true,
            designation: true,
          },
        },
      },
    });

    if (!post) {
      throw new ApiError(404, "Blog post not found.");
    }

    // Load linked featured affiliates if configured
    let featuredAffiliates: any[] = [];
    if (post.featuredAffiliateIds && post.featuredAffiliateIds.length > 0) {
      featuredAffiliates = await db.affiliateResource.findMany({
        where: {
          id: { in: post.featuredAffiliateIds },
          isActive: true,
        },
        select: {
          id: true,
          name: true,
          slug: true,
          category: true,
          tagline: true,
          description: true,
          badgeText: true,
          logoUrl: true,
          affiliateUrl: true,
        },
        orderBy: { displayOrder: "asc" },
      });
    }

    // Track view count via Worker-safe background task without blocking the response
    registerBackgroundTask(
      db.blogPost
        .update({
          where: { id: post.id },
          data: { views: { increment: 1 } },
        })
        .catch((err: any) => {
          console.warn("[BlogPost View Count Increment Warning]:", err?.message || err);
        })
    );

    res.status(200).json({
      success: true,
      post,
      featuredAffiliates,
    });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// 2. PUBLIC TECH AFFILIATE ROUTES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/public/affiliates — List all active AffiliateResource items sorted by displayOrder
 */
publicBlogRouter.get(
  "/affiliates",
  asyncHandler(async (req: Request, res: Response) => {
    const category = req.query.category as string | undefined;

    const where: any = {
      isActive: true,
    };

    if (category && category !== "ALL") {
      where.category = { equals: category, mode: "insensitive" };
    }

    const affiliates = await db.affiliateResource.findMany({
      where,
      select: {
        id: true,
        name: true,
        slug: true,
        category: true,
        tagline: true,
        description: true,
        badgeText: true,
        logoUrl: true,
        displayOrder: true,
        affiliateUrl: true,
      },
      orderBy: [{ displayOrder: "asc" }, { createdAt: "desc" }],
    });

    res.status(200).json({
      success: true,
      affiliates,
    });
  })
);

/**
 * GET /api/v1/public/go/:slug — Increment clickCount and 302 Redirect to affiliateUrl
 */
publicBlogRouter.get(
  "/go/:slug",
  asyncHandler(async (req: Request, res: Response) => {
    const slug = req.params.slug;

    const affiliate = await db.affiliateResource.findUnique({
      where: { slug },
    });

    if (!affiliate || !affiliate.isActive || !affiliate.affiliateUrl) {
      throw new ApiError(404, "Affiliate resource not found or link is inactive.");
    }

    // Track click count via Worker-safe background task without delaying the redirect
    registerBackgroundTask(
      db.affiliateResource
        .update({
          where: { id: affiliate.id },
          data: { clickCount: { increment: 1 } },
        })
        .catch((err: any) => {
          console.warn("[Affiliate Click Count Increment Warning]:", err?.message || err);
        })
    );

    // Perform HTTP 302 temporary redirect
    res.redirect(302, affiliate.affiliateUrl);
  })
);
