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
