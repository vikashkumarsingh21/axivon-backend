-- Non-destructive schema additions for Lead-to-Contract, Balance Tracking, and Broker Single-Slot Payouts (48h SLA)

ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "paidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "paymentStatus" TEXT NOT NULL DEFAULT 'UNPAID';
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "commissionPercent" DOUBLE PRECISION;

ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "advanceAmount" DOUBLE PRECISION;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "expectedCompletionDate" TIMESTAMP(3);
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "convertedDirectProjectId" TEXT;
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "brokerProfileId" TEXT;

CREATE INDEX IF NOT EXISTS "Lead_brokerProfileId_idx" ON "Lead"("brokerProfileId");
CREATE INDEX IF NOT EXISTS "Lead_source_idx" ON "Lead"("source");

CREATE TABLE IF NOT EXISTS "BrokerPayoutMethod" (
  "id" TEXT NOT NULL,
  "brokerProfileId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "accountHolderName" TEXT,
  "bankName" TEXT,
  "accountNumber" TEXT,
  "ifscCode" TEXT,
  "branch" TEXT,
  "accountType" TEXT,
  "upiId" TEXT,
  "upiName" TEXT,
  "qrCodeUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BrokerPayoutMethod_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BrokerPayoutMethod_brokerProfileId_fkey" FOREIGN KEY ("brokerProfileId") REFERENCES "BrokerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "BrokerPayoutMethod_brokerProfileId_type_key" ON "BrokerPayoutMethod"("brokerProfileId", "type");
CREATE INDEX IF NOT EXISTS "BrokerPayoutMethod_brokerProfileId_idx" ON "BrokerPayoutMethod"("brokerProfileId");

CREATE TABLE IF NOT EXISTS "BrokerWithdrawalRequest" (
  "id" TEXT NOT NULL,
  "referenceCode" TEXT NOT NULL,
  "brokerProfileId" TEXT NOT NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'INR',
  "payoutMethodType" TEXT NOT NULL,
  "payoutSnapshot" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "slaDueAt" TIMESTAMP(3) NOT NULL,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMP(3),
  "processedById" TEXT,
  "transactionRef" TEXT,
  "adminNotes" TEXT,
  "rejectionReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BrokerWithdrawalRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BrokerWithdrawalRequest_brokerProfileId_fkey" FOREIGN KEY ("brokerProfileId") REFERENCES "BrokerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_referenceCode_key" ON "BrokerWithdrawalRequest"("referenceCode");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_brokerProfileId_idx" ON "BrokerWithdrawalRequest"("brokerProfileId");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_status_idx" ON "BrokerWithdrawalRequest"("status");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_slaDueAt_idx" ON "BrokerWithdrawalRequest"("slaDueAt");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_requestedAt_idx" ON "BrokerWithdrawalRequest"("requestedAt");
