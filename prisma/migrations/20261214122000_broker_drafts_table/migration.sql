-- CreateTable
CREATE TABLE "BrokerDraft" (
    "id" TEXT NOT NULL,
    "brokerProfileId" TEXT NOT NULL,
    "draftType" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Untitled Draft',
    "data" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrokerDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BrokerDraft_brokerProfileId_draftType_key" ON "BrokerDraft"("brokerProfileId", "draftType");

-- CreateIndex
CREATE INDEX "BrokerDraft_brokerProfileId_idx" ON "BrokerDraft"("brokerProfileId");
