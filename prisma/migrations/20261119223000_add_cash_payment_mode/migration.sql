ALTER TABLE "PaymentRequest" ADD COLUMN IF NOT EXISTS "paymentMode" TEXT NOT NULL DEFAULT 'ONLINE';
ALTER TABLE "PaymentRequest" ADD COLUMN IF NOT EXISTS "cashReceivedById" TEXT;
ALTER TABLE "PaymentRequest" ADD COLUMN IF NOT EXISTS "cashReceiptNote" TEXT;

CREATE INDEX IF NOT EXISTS "PaymentRequest_cashReceivedById_idx" ON "PaymentRequest"("cashReceivedById");
CREATE INDEX IF NOT EXISTS "PaymentRequest_paymentMode_idx" ON "PaymentRequest"("paymentMode");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PaymentRequest_cashReceivedById_fkey') THEN
    ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_cashReceivedById_fkey" FOREIGN KEY ("cashReceivedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
