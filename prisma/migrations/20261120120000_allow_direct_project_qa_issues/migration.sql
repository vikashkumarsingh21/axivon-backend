CREATE TABLE IF NOT EXISTS "QaIssue" (
    "id" TEXT NOT NULL,
    "partnerProjectId" TEXT,
    "projectId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "reporterId" TEXT NOT NULL,
    "assignedToId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QaIssue_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "QaIssue" ALTER COLUMN "partnerProjectId" DROP NOT NULL;
ALTER TABLE "QaIssue" ADD COLUMN IF NOT EXISTS "projectId" TEXT;

CREATE INDEX IF NOT EXISTS "QaIssue_projectId_idx" ON "QaIssue"("projectId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'QaIssue_projectId_fkey') THEN
    ALTER TABLE "QaIssue" ADD CONSTRAINT "QaIssue_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
