-- Non-destructive migration for Private Document Vault object keys and metadata
ALTER TABLE "BrokerProfile"
  ADD COLUMN IF NOT EXISTS "aadhaarVaultKey" TEXT,
  ADD COLUMN IF NOT EXISTS "aadhaarMimeType" TEXT,
  ADD COLUMN IF NOT EXISTS "aadhaarFileSize" INTEGER;

ALTER TABLE "BrokerPayoutMethod"
  ADD COLUMN IF NOT EXISTS "qrVaultKey" TEXT,
  ADD COLUMN IF NOT EXISTS "qrMimeType" TEXT,
  ADD COLUMN IF NOT EXISTS "qrFileSize" INTEGER;

ALTER TABLE "Contract"
  ADD COLUMN IF NOT EXISTS "pdfVaultKey" TEXT,
  ADD COLUMN IF NOT EXISTS "signedPdfVaultKey" TEXT;

ALTER TABLE "Invoice"
  ADD COLUMN IF NOT EXISTS "pdfVaultKey" TEXT;
