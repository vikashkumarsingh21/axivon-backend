-- One-time data migration: copy any WebsiteArticle rows missing from BlogPost
-- Run BEFORE drop_legacy_partner_and_articles.sql so no published articles are lost.

INSERT INTO "BlogPost" (
  "id",
  "title",
  "slug",
  "excerpt",
  "content",
  "coverImage",
  "category",
  "tags",
  "metaTitle",
  "metaDescription",
  "readingTimeMin",
  "status",
  "publishedAt",
  "views",
  "authorId",
  "featuredAffiliateIds",
  "createdAt",
  "updatedAt"
)
SELECT
  wa."id",
  wa."title",
  wa."slug",
  wa."excerpt",
  wa."contentHtml",
  wa."featuredImage",
  wa."category",
  COALESCE(wa."keywords", ARRAY[]::TEXT[]),
  wa."metaTitle",
  wa."metaDescription",
  COALESCE(NULLIF(regexp_replace(wa."readingTime", '\D+', '', 'g'), '')::INT, 5),
  wa."status",
  wa."publishedAt",
  0,
  COALESCE(
    wa."createdById",
    (SELECT u."id" FROM "User" u INNER JOIN "UserRole" ur ON ur."userId" = u."id" INNER JOIN "Role" r ON r."id" = ur."roleId" WHERE r."name" IN ('FOUNDER', 'CO_FOUNDER', 'ADMIN') ORDER BY u."createdAt" ASC LIMIT 1),
    (SELECT u."id" FROM "User" u ORDER BY u."createdAt" ASC LIMIT 1)
  ),
  ARRAY[]::TEXT[],
  wa."createdAt",
  wa."updatedAt"
FROM "WebsiteArticle" wa
WHERE NOT EXISTS (
  SELECT 1 FROM "BlogPost" bp WHERE bp."slug" = wa."slug"
)
  AND EXISTS (SELECT 1 FROM "User");
