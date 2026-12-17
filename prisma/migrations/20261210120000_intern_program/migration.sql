-- CreateTable
CREATE TABLE "InternEnrollment" (
    "userId" TEXT NOT NULL,
    "track" TEXT NOT NULL,
    "startsAt" DATE NOT NULL,
    "endsAt" DATE NOT NULL,
    "headline" TEXT NOT NULL DEFAULT '',
    "bio" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "InternEnrollment_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "InternAssignment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "brief" TEXT NOT NULL,
    "dueDate" DATE,

    CONSTRAINT "InternAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InternAttempt" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "channel" TEXT,
    "url" TEXT,
    "notes" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "feedback" TEXT,

    CONSTRAINT "InternAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InternAssignment_userId_position_key" ON "InternAssignment"("userId", "position");

-- CreateIndex
CREATE INDEX "InternAttempt_taskId_kind_submittedAt_idx" ON "InternAttempt"("taskId", "kind", "submittedAt");

-- AddForeignKey
ALTER TABLE "InternEnrollment" ADD CONSTRAINT "InternEnrollment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InternAssignment" ADD CONSTRAINT "InternAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "InternEnrollment"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InternAttempt" ADD CONSTRAINT "InternAttempt_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "InternAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
