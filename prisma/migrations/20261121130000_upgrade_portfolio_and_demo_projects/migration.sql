CREATE TABLE IF NOT EXISTS "PortfolioProject" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "projectType" TEXT NOT NULL DEFAULT 'COMPLETED',
    "tagline" TEXT,
    "category" TEXT NOT NULL,
    "industry" TEXT NOT NULL,
    "shortDescription" TEXT NOT NULL,
    "fullDescription" TEXT NOT NULL,
    "problem" TEXT,
    "solution" TEXT,
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "keyFeatures" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "technologies" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "techStack" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "client" TEXT,
    "clientName" TEXT,
    "liveUrl" TEXT,
    "demoUrl" TEXT,
    "githubUrl" TEXT,
    "repoUrl" TEXT,
    "coverImage" TEXT,
    "thumbnail" TEXT,
    "heroImage" TEXT,
    "gallery" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "galleryImages" JSONB DEFAULT '[]',
    "metrics" JSONB DEFAULT '[]',
    "completionDate" TEXT,
    "duration" TEXT,
    "location" TEXT,
    "role" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "seoTitle" TEXT,
    "seoDescription" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "PortfolioProject_pkey" PRIMARY KEY ("id")
);

-- AlterTable: Add rich case study, external demo, and separation fields to PortfolioProject
ALTER TABLE "PortfolioProject" 
  ADD COLUMN IF NOT EXISTS "projectType" TEXT NOT NULL DEFAULT 'COMPLETED',
  ADD COLUMN IF NOT EXISTS "tagline" TEXT,
  ADD COLUMN IF NOT EXISTS "keyFeatures" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "techStack" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "clientName" TEXT,
  ADD COLUMN IF NOT EXISTS "demoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "repoUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "coverImage" TEXT,
  ADD COLUMN IF NOT EXISTS "galleryImages" JSONB DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "metrics" JSONB DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS "completionDate" TEXT,
  ADD COLUMN IF NOT EXISTS "duration" TEXT,
  ADD COLUMN IF NOT EXISTS "location" TEXT,
  ADD COLUMN IF NOT EXISTS "role" TEXT,
  ADD COLUMN IF NOT EXISTS "isPublished" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "isFeatured" BOOLEAN NOT NULL DEFAULT false;

-- Make problem, solution, thumbnail, heroImage nullable if needed
ALTER TABLE "PortfolioProject" ALTER COLUMN "problem" DROP NOT NULL;
ALTER TABLE "PortfolioProject" ALTER COLUMN "solution" DROP NOT NULL;
ALTER TABLE "PortfolioProject" ALTER COLUMN "thumbnail" DROP NOT NULL;
ALTER TABLE "PortfolioProject" ALTER COLUMN "heroImage" DROP NOT NULL;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PortfolioProject_projectType_idx" ON "PortfolioProject"("projectType");
CREATE INDEX IF NOT EXISTS "PortfolioProject_isPublished_idx" ON "PortfolioProject"("isPublished");
CREATE INDEX IF NOT EXISTS "PortfolioProject_isFeatured_idx" ON "PortfolioProject"("isFeatured");
