-- DropIndex
DROP INDEX IF EXISTS "BusinessPartnerApplication_email_key";

-- CreateIndex
CREATE INDEX IF NOT EXISTS "BusinessPartnerApplication_email_idx" ON "BusinessPartnerApplication"("email");

-- Partial unique index: allow reapplication after REJECTED or deletion, while keeping SUBMITTED/UNDER_REVIEW/APPROVED unique per email
CREATE UNIQUE INDEX IF NOT EXISTS "BusinessPartnerApplication_active_email_key"
ON "BusinessPartnerApplication"("email")
WHERE "status" IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED');
