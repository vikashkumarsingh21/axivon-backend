-- Preserve every historical application. Existing conflicting active records
-- cause index creation to fail and must be reviewed by the migration owner.
CREATE UNIQUE INDEX "BusinessPartnerApplication_active_email_lower_key"
ON "BusinessPartnerApplication" (lower(email))
WHERE status IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED');
