-- AlterTable
ALTER TABLE "InternAssignment" ADD COLUMN     "startedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "InternAttempt" ADD COLUMN     "documentUrl" TEXT,
ADD COLUMN     "liveUrl" TEXT;

-- CreateTable
CREATE TABLE "InternPortfolio" (
    "userId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "photo" TEXT,
    "additions" JSONB NOT NULL DEFAULT '[]',
    "hidden" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "InternPortfolio_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "InternShowcase" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "stack" TEXT NOT NULL,
    "liveUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InternShowcase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InternProjectReaction" (
    "projectId" TEXT NOT NULL,
    "viewerId" TEXT NOT NULL,
    "viewed" BOOLEAN NOT NULL DEFAULT false,
    "voted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "InternProjectReaction_pkey" PRIMARY KEY ("projectId","viewerId")
);

-- CreateTable
CREATE TABLE "InternReferral" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "business" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "paidRupees" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InternReferral_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InternPortfolio_slug_key" ON "InternPortfolio"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "InternShowcase_assignmentId_key" ON "InternShowcase"("assignmentId");

-- CreateIndex
CREATE INDEX "InternShowcase_userId_idx" ON "InternShowcase"("userId");

-- CreateIndex
CREATE INDEX "InternReferral_userId_createdAt_idx" ON "InternReferral"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "InternPortfolio" ADD CONSTRAINT "InternPortfolio_userId_fkey" FOREIGN KEY ("userId") REFERENCES "InternEnrollment"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InternShowcase" ADD CONSTRAINT "InternShowcase_userId_fkey" FOREIGN KEY ("userId") REFERENCES "InternEnrollment"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InternProjectReaction" ADD CONSTRAINT "InternProjectReaction_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "InternShowcase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InternReferral" ADD CONSTRAINT "InternReferral_userId_fkey" FOREIGN KEY ("userId") REFERENCES "InternEnrollment"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
