ALTER TABLE "Task" ADD COLUMN IF NOT EXISTS "milestoneId" TEXT;

CREATE INDEX IF NOT EXISTS "Task_milestoneId_idx" ON "Task"("milestoneId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Task_milestoneId_fkey') THEN
    ALTER TABLE "Task" ADD CONSTRAINT "Task_milestoneId_fkey" FOREIGN KEY ("milestoneId") REFERENCES "ProjectMilestone"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
