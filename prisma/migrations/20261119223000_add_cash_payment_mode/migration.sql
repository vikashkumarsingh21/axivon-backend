-- AlterTable
ALTER TABLE "PaymentRequest" ADD COLUMN     "paymentMode" TEXT NOT NULL DEFAULT 'ONLINE',
ADD COLUMN     "cashReceivedById" TEXT,
ADD COLUMN     "cashReceiptNote" TEXT;

-- CreateIndex
CREATE INDEX "PaymentRequest_cashReceivedById_idx" ON "PaymentRequest"("cashReceivedById");

-- CreateIndex
CREATE INDEX "PaymentRequest_paymentMode_idx" ON "PaymentRequest"("paymentMode");

-- AddForeignKey
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_cashReceivedById_fkey" FOREIGN KEY ("cashReceivedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
