-- CreateTable
CREATE TABLE IF NOT EXISTS "EmployeeCertificate" (
    "id" TEXT NOT NULL,
    "certificateCode" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'GENERAL',
    "description" TEXT,
    "fileUrl" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeCertificate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeCertificate_certificateCode_key" ON "EmployeeCertificate"("certificateCode");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EmployeeCertificate_userId_idx" ON "EmployeeCertificate"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EmployeeCertificate_certificateCode_idx" ON "EmployeeCertificate"("certificateCode");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EmployeeCertificate_category_idx" ON "EmployeeCertificate"("category");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EmployeeCertificate_issuedById_idx" ON "EmployeeCertificate"("issuedById");

-- AddForeignKey
ALTER TABLE "EmployeeCertificate" DROP CONSTRAINT IF EXISTS "EmployeeCertificate_userId_fkey";
ALTER TABLE "EmployeeCertificate" ADD CONSTRAINT "EmployeeCertificate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeCertificate" DROP CONSTRAINT IF EXISTS "EmployeeCertificate_issuedById_fkey";
ALTER TABLE "EmployeeCertificate" ADD CONSTRAINT "EmployeeCertificate_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
