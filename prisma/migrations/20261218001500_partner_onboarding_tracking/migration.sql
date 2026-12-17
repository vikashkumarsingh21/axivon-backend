-- Add Business Partner onboarding mode & email tracking plus User lastLoginAt
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastLoginAt" TIMESTAMP(3);

ALTER TABLE "BusinessPartnerApplication" ADD COLUMN IF NOT EXISTS "onboardingMethod" TEXT;
ALTER TABLE "BusinessPartnerApplication" ADD COLUMN IF NOT EXISTS "loginCreatedAt" TIMESTAMP(3);
ALTER TABLE "BusinessPartnerApplication" ADD COLUMN IF NOT EXISTS "lastOnboardingEmailSentAt" TIMESTAMP(3);
ALTER TABLE "BusinessPartnerApplication" ADD COLUMN IF NOT EXISTS "onboardingEmailCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "BusinessPartnerApplication" ADD COLUMN IF NOT EXISTS "provisionedUserId" TEXT;

CREATE INDEX IF NOT EXISTS "BusinessPartnerApplication_provisionedUserId_idx" ON "BusinessPartnerApplication"("provisionedUserId");
