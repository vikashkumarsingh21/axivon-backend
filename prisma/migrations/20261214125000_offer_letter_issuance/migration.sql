CREATE TABLE "OfferLetterIssuance" (
  "id" TEXT PRIMARY KEY,
  "reference" TEXT NOT NULL UNIQUE,
  "fingerprint" TEXT NOT NULL,
  "recipientId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "generatedAt" TIMESTAMP(3),
  "storedAt" TIMESTAMP(3),
  "dispatchClaim" TEXT,
  "dispatchedAt" TIMESTAMP(3),
  "failedAt" TIMESTAMP(3)
);
