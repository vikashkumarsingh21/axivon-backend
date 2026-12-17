-- AlterTable
ALTER TABLE "BrokerProfile"
ADD COLUMN "passwordChangedAt" TIMESTAMP(3),
ADD COLUMN "kycSubmittedAt" TIMESTAMP(3),
ADD COLUMN "agreementAcceptedAt" TIMESTAMP(3),
ADD COLUMN "agreementVersion" TEXT,
ADD COLUMN "onboardingFeeAmount" INTEGER NOT NULL DEFAULT 499,
ADD COLUMN "onboardingFeePaidAt" TIMESTAMP(3),
ADD COLUMN "onboardingFeeOrderId" TEXT,
ADD COLUMN "onboardingFeePaymentId" TEXT,
ADD COLUMN "onboardingFeeSignature" TEXT,
ADD COLUMN "welcomePopupDismissedAt" TIMESTAMP(3);
