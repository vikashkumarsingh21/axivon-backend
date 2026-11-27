-- AlterTable
ALTER TABLE "QaIssue" ALTER COLUMN "partnerProjectId" DROP NOT NULL,
ADD COLUMN     "projectId" TEXT;

-- CreateIndex
CREATE INDEX "QaIssue_projectId_idx" ON "QaIssue"("projectId");

-- AddForeignKey
ALTER TABLE "QaIssue" ADD CONSTRAINT "QaIssue_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
