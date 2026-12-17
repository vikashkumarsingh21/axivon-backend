-- CreateTable
CREATE TABLE "PlayIntegrityChallenge" (
    "id" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "bindingKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlayIntegrityChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlayIntegrityChallenge_nonce_key" ON "PlayIntegrityChallenge"("nonce");

-- CreateIndex
CREATE INDEX "PlayIntegrityChallenge_bindingKey_idx" ON "PlayIntegrityChallenge"("bindingKey");

-- CreateIndex
CREATE INDEX "PlayIntegrityChallenge_expiresAt_idx" ON "PlayIntegrityChallenge"("expiresAt");
