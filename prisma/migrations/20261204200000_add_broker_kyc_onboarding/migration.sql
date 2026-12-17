-- Non-destructive Broker KYC & Onboarding Gate fields
ALTER TABLE "BrokerProfile" ADD COLUMN IF NOT EXISTS "aadhaarNumber" TEXT;
ALTER TABLE "BrokerProfile" ADD COLUMN IF NOT EXISTS "aadhaarImageUrl" TEXT;
ALTER TABLE "BrokerProfile" ADD COLUMN IF NOT EXISTS "kycStatus" TEXT NOT NULL DEFAULT 'PENDING';
ALTER TABLE "BrokerProfile" ADD COLUMN IF NOT EXISTS "kycRemarks" TEXT;
ALTER TABLE "BrokerProfile" ADD COLUMN IF NOT EXISTS "kycVerifiedAt" TIMESTAMP(3);
ALTER TABLE "BrokerProfile" ADD COLUMN IF NOT EXISTS "onboardingCompleted" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "BrokerProfile_kycStatus_idx" ON "BrokerProfile"("kycStatus");
