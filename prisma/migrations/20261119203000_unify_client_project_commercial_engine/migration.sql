-- Idempotent & non-destructive migration for unify_client_project_commercial_engine
-- Preserves all existing rows and safely handles partial/previous db push states.

-- 1. Ensure Enums Exist
DO $$ BEGIN
  CREATE TYPE "ClientSource" AS ENUM ('WEBSITE_FORM', 'MANUAL_ADMIN', 'PARTNER_REFERRAL');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "ClientStatus" AS ENUM ('NEW', 'CONTACTED', 'QUALIFIED', 'ACTIVE', 'INACTIVE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "ProjectStatus" AS ENUM ('INQUIRY', 'PROPOSAL_SENT', 'CONTRACT_PENDING', 'CONTRACT_SIGNED', 'IN_PROGRESS', 'ACTIVE', 'COMPLETED', 'CANCELLED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "ServiceType" AS ENUM ('WEB_DEV', 'MOBILE_APP', 'AI_SOLUTIONS', 'DIGITAL_MARKETING', 'SEO', 'CUSTOM_SOFTWARE', 'CLOUD_SOLUTIONS', 'UI_UX_DESIGN', 'WORKFLOW_AUTOMATION', 'ROBOTICS_IOT', 'OTHER');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "ContractStatus" AS ENUM ('DRAFT', 'SENT', 'VIEWED', 'SIGNED', 'DECLINED', 'EXPIRED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "SignatureMethod" AS ENUM ('UPLOAD_SIGNED_COPY', 'E_SIGN_PROVIDER');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "EmailType" AS ENUM ('INQUIRY_RECEIVED', 'CONTRACT_SENT', 'CONTRACT_SIGNED', 'PAYMENT_REQUEST', 'PAYMENT_RECEIVED', 'PROJECT_STATUS_UPDATE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "PaymentRequestStatus" AS ENUM ('PENDING', 'PAID', 'EXPIRED', 'CANCELLED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "PaymentGateway" AS ENUM ('RAZORPAY', 'STRIPE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "PartnerStatus" AS ENUM ('APPLIED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "ReferralStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'QUALIFIED', 'REJECTED', 'CONVERTED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  CREATE TYPE "CommissionStatus" AS ENUM ('PENDING', 'APPROVED', 'PAID');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 2. Ensure prerequisite tables exist before altering/referencing them
CREATE TABLE IF NOT EXISTS "BrokerProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "referralCode" TEXT,
    "partnerId" TEXT,
    "companyName" TEXT,
    "designation" TEXT,
    "whatsapp" TEXT,
    "city" TEXT,
    "state" TEXT,
    "country" TEXT,
    "website" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrokerProfile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PartnerProject" (
    "id" TEXT NOT NULL,
    "projectCode" TEXT NOT NULL,
    "brokerProfileId" TEXT,
    "clientName" TEXT NOT NULL,
    "clientEmail" TEXT NOT NULL,
    "clientPhone" TEXT NOT NULL,
    "clientWhatsapp" TEXT,
    "clientDesignation" TEXT,
    "companyName" TEXT NOT NULL,
    "industry" TEXT NOT NULL,
    "businessAddress" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "website" TEXT,
    "companySize" TEXT,
    "gstNumber" TEXT,
    "regNumber" TEXT,
    "projectName" TEXT NOT NULL,
    "requiredService" TEXT NOT NULL,
    "detailedRequirement" TEXT NOT NULL,
    "expectedTimeline" TEXT NOT NULL,
    "projectBudget" TEXT NOT NULL,
    "finalProjectValue" DOUBLE PRECISION,
    "additionalRequirements" TEXT,
    "contactPerson" TEXT,
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PROJECT_REQUESTED',
    "adminNotes" TEXT,
    "technicalReviewStatus" TEXT,
    "technicalReviewedById" TEXT,
    "technicalReviewedAt" TIMESTAMP(3),
    "technicalNotes" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "startedById" TEXT,
    "projectOwnerId" TEXT,
    "clientUserId" TEXT,
    "expectedDeliveryDate" TIMESTAMP(3),
    "progressPercentage" INTEGER NOT NULL DEFAULT 0,
    "qaStatus" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "completedById" TEXT,
    "leadId" TEXT,
    "opportunityId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerProject_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PartnerProjectMilestone" (
    "id" TEXT NOT NULL,
    "partnerProjectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "startDate" TIMESTAMP(3),
    "targetDate" TIMESTAMP(3),
    "completionDate" TIMESTAMP(3),
    "order" INTEGER NOT NULL DEFAULT 0,
    "isClientVisible" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerProjectMilestone_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CrmClient" (
    "id" TEXT NOT NULL,
    "clientCode" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "website" TEXT,
    "industry" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "suspendedAt" TIMESTAMP(3),
    "suspendedById" TEXT,
    "suspendReason" TEXT,
    "archivedAt" TIMESTAMP(3),
    "archiveReason" TEXT,
    "userId" TEXT,
    "ownerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmClient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Commission" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT,
    "projectId" TEXT,
    "referralId" TEXT,
    "percentage" DOUBLE PRECISION,
    "flatAmount" DOUBLE PRECISION,
    "amount" DOUBLE PRECISION,
    "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "partnerProjectId" TEXT,
    "brokerProfileId" TEXT,
    "commissionRuleId" TEXT,
    "projectValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "commissionType" TEXT NOT NULL DEFAULT 'PERCENTAGE',
    "commissionRate" DOUBLE PRECISION,
    "commissionAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "eligibleAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "paidAt" TIMESTAMP(3),
    "paidById" TEXT,
    "notes" TEXT,
    "payoutReference" TEXT,
    "payoutRequestedAt" TIMESTAMP(3),
    "payoutDueAt" TIMESTAMP(3),
    "payoutMethod" TEXT,
    "payoutDetails" JSONB,
    "payoutNotes" TEXT,
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Commission_pkey" PRIMARY KEY ("id")
);

-- 3. Non-destructive AlterTable Project (preserves existing status values!)
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "brokerProfileId" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "clientId" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "clientUserId" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "currency" TEXT NOT NULL DEFAULT 'INR';
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "dueDate" TIMESTAMP(3);
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "progressPercentage" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "qaStatus" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "quotedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "referredByPartnerId" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "serviceType" "ServiceType" NOT NULL DEFAULT 'CUSTOM_SOFTWARE';
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "title" TEXT NOT NULL DEFAULT 'Untitled Project';
ALTER TABLE "Project" ALTER COLUMN "name" DROP NOT NULL;
DO $$
DECLARE
  status_udt TEXT;
BEGIN
  SELECT udt_name INTO status_udt
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'Project' AND column_name = 'status';

  IF status_udt IS NULL THEN
    ALTER TABLE "Project" ADD COLUMN "status" "ProjectStatus" NOT NULL DEFAULT 'INQUIRY';
  ELSIF status_udt <> 'ProjectStatus' THEN
    ALTER TABLE "Project" ALTER COLUMN "status" DROP DEFAULT;
    ALTER TABLE "Project"
      ALTER COLUMN "status" TYPE "ProjectStatus"
      USING (
        CASE UPPER(TRIM(COALESCE("status"::TEXT, '')))
          WHEN 'INQUIRY' THEN 'INQUIRY'::"ProjectStatus"
          WHEN 'PROPOSAL_SENT' THEN 'PROPOSAL_SENT'::"ProjectStatus"
          WHEN 'CONTRACT_PENDING' THEN 'CONTRACT_PENDING'::"ProjectStatus"
          WHEN 'CONTRACT_SIGNED' THEN 'CONTRACT_SIGNED'::"ProjectStatus"
          WHEN 'IN_PROGRESS' THEN 'IN_PROGRESS'::"ProjectStatus"
          WHEN 'ACTIVE' THEN 'ACTIVE'::"ProjectStatus"
          WHEN 'COMPLETED' THEN 'COMPLETED'::"ProjectStatus"
          WHEN 'CANCELLED' THEN 'CANCELLED'::"ProjectStatus"
          ELSE 'ACTIVE'::"ProjectStatus"
        END
      );
    ALTER TABLE "Project" ALTER COLUMN "status" SET DEFAULT 'INQUIRY'::"ProjectStatus";
  END IF;
END $$;

-- 4. Non-destructive AlterTable EmailLog
ALTER TABLE "EmailLog" ADD COLUMN IF NOT EXISTS "clientId" TEXT;
ALTER TABLE "EmailLog" ADD COLUMN IF NOT EXISTS "projectId" TEXT;
ALTER TABLE "EmailLog" ADD COLUMN IF NOT EXISTS "providerMessageId" TEXT;
ALTER TABLE "EmailLog" ADD COLUMN IF NOT EXISTS "recipientEmail" TEXT;
ALTER TABLE "EmailLog" ADD COLUMN IF NOT EXISTS "type" "EmailType";

-- 5. Non-destructive AlterTable CrmClient
ALTER TABLE "CrmClient" ADD COLUMN IF NOT EXISTS "archiveReason" TEXT;
ALTER TABLE "CrmClient" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "CrmClient" ADD COLUMN IF NOT EXISTS "suspendReason" TEXT;
ALTER TABLE "CrmClient" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3);
ALTER TABLE "CrmClient" ADD COLUMN IF NOT EXISTS "suspendedById" TEXT;
ALTER TABLE "CrmClient" ADD COLUMN IF NOT EXISTS "userId" TEXT;

-- 6. Non-destructive AlterTable Commission
ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "amount" DOUBLE PRECISION;
ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "calculatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "flatAmount" DOUBLE PRECISION;
ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "partnerId" TEXT;
ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "percentage" DOUBLE PRECISION;
ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "projectId" TEXT;
ALTER TABLE "Commission" ADD COLUMN IF NOT EXISTS "referralId" TEXT;
ALTER TABLE "Commission" ALTER COLUMN "partnerProjectId" DROP NOT NULL;
ALTER TABLE "Commission" ALTER COLUMN "brokerProfileId" DROP NOT NULL;
ALTER TABLE "Commission" ALTER COLUMN "projectValue" SET DEFAULT 0;
ALTER TABLE "Commission" ALTER COLUMN "commissionAmount" SET DEFAULT 0;

-- 7. Create Tables Idempotently
CREATE TABLE IF NOT EXISTS "Client" (
    "id" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "companyName" TEXT,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "source" "ClientSource" NOT NULL,
    "status" "ClientStatus" NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdByUserId" TEXT,
    "address" TEXT,
    "gstNumber" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspendedById" TEXT,
    "suspendReason" TEXT,
    "archivedAt" TIMESTAMP(3),
    "archiveReason" TEXT,
    "userId" TEXT,

    CONSTRAINT "Client_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "ProjectMilestone" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "order" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'NOT_STARTED',
    "startDate" TIMESTAMP(3),
    "targetDate" TIMESTAMP(3),
    "completionDate" TIMESTAMP(3),
    "isClientVisible" BOOLEAN NOT NULL DEFAULT true,
    "paymentPercentage" DOUBLE PRECISION,
    "paymentAmount" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectMilestone_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "Contract" (
    "id" TEXT NOT NULL,
    "projectId" TEXT,
    "partnerProjectId" TEXT,
    "templateUsed" TEXT NOT NULL DEFAULT 'STANDARD_SERVICE_AGREEMENT',
    "status" "ContractStatus" NOT NULL DEFAULT 'DRAFT',
    "pdfUrl" TEXT NOT NULL,
    "signedPdfUrl" TEXT,
    "sentAt" TIMESTAMP(3),
    "signedAt" TIMESTAMP(3),
    "signerName" TEXT,
    "signerEmail" TEXT,
    "signatureMethod" "SignatureMethod" DEFAULT 'UPLOAD_SIGNED_COPY',
    "signToken" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contract_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "PaymentRequest" (
    "id" TEXT NOT NULL,
    "projectId" TEXT,
    "partnerProjectId" TEXT,
    "milestoneId" TEXT,
    "partnerMilestoneId" TEXT,
    "label" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "status" "PaymentRequestStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "gateway" "PaymentGateway" NOT NULL DEFAULT 'RAZORPAY',
    "gatewayLinkId" TEXT,
    "gatewayLinkUrl" TEXT,
    "token" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "paidAt" TIMESTAMP(3),
    "gatewayPaymentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentRequest_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "Invoice" (
    "id" TEXT NOT NULL,
    "paymentRequestId" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "pdfUrl" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "ClientNote" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientNote_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "ClientActivityLog" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "projectId" TEXT,
    "action" TEXT NOT NULL,
    "meta" JSONB DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientActivityLog_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "Partner" (
    "id" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "status" "PartnerStatus" NOT NULL DEFAULT 'APPLIED',
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Partner_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "Referral" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "prospectName" TEXT NOT NULL,
    "prospectContact" TEXT NOT NULL,
    "serviceNeeded" TEXT NOT NULL,
    "notes" TEXT,
    "status" "ReferralStatus" NOT NULL DEFAULT 'SUBMITTED',
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedByUserId" TEXT,
    "convertedProjectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);

-- 8. Create Indexes Idempotently
CREATE UNIQUE INDEX IF NOT EXISTS "Client_userId_key" ON "Client"("userId");
CREATE INDEX IF NOT EXISTS "Client_email_idx" ON "Client"("email");
CREATE INDEX IF NOT EXISTS "Client_phone_idx" ON "Client"("phone");
CREATE INDEX IF NOT EXISTS "Client_source_idx" ON "Client"("source");
CREATE INDEX IF NOT EXISTS "Client_status_idx" ON "Client"("status");
CREATE INDEX IF NOT EXISTS "Client_createdAt_idx" ON "Client"("createdAt");
CREATE INDEX IF NOT EXISTS "Client_createdByUserId_idx" ON "Client"("createdByUserId");
CREATE INDEX IF NOT EXISTS "Client_userId_idx" ON "Client"("userId");
CREATE INDEX IF NOT EXISTS "ProjectMilestone_projectId_idx" ON "ProjectMilestone"("projectId");
CREATE INDEX IF NOT EXISTS "ProjectMilestone_status_idx" ON "ProjectMilestone"("status");
CREATE INDEX IF NOT EXISTS "ProjectMilestone_order_idx" ON "ProjectMilestone"("order");
CREATE UNIQUE INDEX IF NOT EXISTS "Contract_signToken_key" ON "Contract"("signToken");
CREATE INDEX IF NOT EXISTS "Contract_projectId_idx" ON "Contract"("projectId");
CREATE INDEX IF NOT EXISTS "Contract_partnerProjectId_idx" ON "Contract"("partnerProjectId");
CREATE INDEX IF NOT EXISTS "Contract_status_idx" ON "Contract"("status");
CREATE INDEX IF NOT EXISTS "Contract_signToken_idx" ON "Contract"("signToken");
CREATE INDEX IF NOT EXISTS "Contract_createdAt_idx" ON "Contract"("createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "PaymentRequest_token_key" ON "PaymentRequest"("token");
CREATE INDEX IF NOT EXISTS "PaymentRequest_projectId_idx" ON "PaymentRequest"("projectId");
CREATE INDEX IF NOT EXISTS "PaymentRequest_partnerProjectId_idx" ON "PaymentRequest"("partnerProjectId");
CREATE INDEX IF NOT EXISTS "PaymentRequest_milestoneId_idx" ON "PaymentRequest"("milestoneId");
CREATE INDEX IF NOT EXISTS "PaymentRequest_partnerMilestoneId_idx" ON "PaymentRequest"("partnerMilestoneId");
CREATE INDEX IF NOT EXISTS "PaymentRequest_status_idx" ON "PaymentRequest"("status");
CREATE INDEX IF NOT EXISTS "PaymentRequest_token_idx" ON "PaymentRequest"("token");
CREATE INDEX IF NOT EXISTS "PaymentRequest_expiresAt_idx" ON "PaymentRequest"("expiresAt");
CREATE INDEX IF NOT EXISTS "PaymentRequest_createdAt_idx" ON "PaymentRequest"("createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "Invoice_paymentRequestId_key" ON "Invoice"("paymentRequestId");
CREATE UNIQUE INDEX IF NOT EXISTS "Invoice_invoiceNumber_key" ON "Invoice"("invoiceNumber");
CREATE INDEX IF NOT EXISTS "Invoice_invoiceNumber_idx" ON "Invoice"("invoiceNumber");
CREATE INDEX IF NOT EXISTS "Invoice_issuedAt_idx" ON "Invoice"("issuedAt");
CREATE INDEX IF NOT EXISTS "ClientNote_clientId_idx" ON "ClientNote"("clientId");
CREATE INDEX IF NOT EXISTS "ClientNote_authorUserId_idx" ON "ClientNote"("authorUserId");
CREATE INDEX IF NOT EXISTS "ClientNote_createdAt_idx" ON "ClientNote"("createdAt");
CREATE INDEX IF NOT EXISTS "ClientActivityLog_clientId_idx" ON "ClientActivityLog"("clientId");
CREATE INDEX IF NOT EXISTS "ClientActivityLog_projectId_idx" ON "ClientActivityLog"("projectId");
CREATE INDEX IF NOT EXISTS "ClientActivityLog_createdAt_idx" ON "ClientActivityLog"("createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "Partner_email_key" ON "Partner"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "Partner_userId_key" ON "Partner"("userId");
CREATE INDEX IF NOT EXISTS "Partner_email_idx" ON "Partner"("email");
CREATE INDEX IF NOT EXISTS "Partner_status_idx" ON "Partner"("status");
CREATE INDEX IF NOT EXISTS "Partner_appliedAt_idx" ON "Partner"("appliedAt");
CREATE INDEX IF NOT EXISTS "Partner_userId_idx" ON "Partner"("userId");
CREATE INDEX IF NOT EXISTS "Referral_partnerId_idx" ON "Referral"("partnerId");
CREATE INDEX IF NOT EXISTS "Referral_status_idx" ON "Referral"("status");
CREATE INDEX IF NOT EXISTS "Referral_submittedAt_idx" ON "Referral"("submittedAt");
CREATE INDEX IF NOT EXISTS "Referral_convertedProjectId_idx" ON "Referral"("convertedProjectId");
CREATE INDEX IF NOT EXISTS "Project_clientId_idx" ON "Project"("clientId");
CREATE INDEX IF NOT EXISTS "Project_referredByPartnerId_idx" ON "Project"("referredByPartnerId");
CREATE INDEX IF NOT EXISTS "Project_clientUserId_idx" ON "Project"("clientUserId");
CREATE INDEX IF NOT EXISTS "Project_brokerProfileId_idx" ON "Project"("brokerProfileId");
CREATE INDEX IF NOT EXISTS "Project_status_idx" ON "Project"("status");
CREATE INDEX IF NOT EXISTS "Project_serviceType_idx" ON "Project"("serviceType");
CREATE INDEX IF NOT EXISTS "Project_createdAt_idx" ON "Project"("createdAt");
CREATE INDEX IF NOT EXISTS "EmailLog_recipientEmail_idx" ON "EmailLog"("recipientEmail");
CREATE INDEX IF NOT EXISTS "EmailLog_type_idx" ON "EmailLog"("type");
CREATE INDEX IF NOT EXISTS "EmailLog_clientId_idx" ON "EmailLog"("clientId");
CREATE INDEX IF NOT EXISTS "EmailLog_projectId_idx" ON "EmailLog"("projectId");
CREATE UNIQUE INDEX IF NOT EXISTS "CrmClient_userId_key" ON "CrmClient"("userId");
CREATE INDEX IF NOT EXISTS "CrmClient_userId_idx" ON "CrmClient"("userId");
CREATE INDEX IF NOT EXISTS "Commission_partnerId_idx" ON "Commission"("partnerId");
CREATE INDEX IF NOT EXISTS "Commission_projectId_idx" ON "Commission"("projectId");
CREATE INDEX IF NOT EXISTS "Commission_referralId_idx" ON "Commission"("referralId");

-- 9. Add Foreign Keys Idempotently
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Client_createdByUserId_fkey') THEN
    ALTER TABLE "Client" ADD CONSTRAINT "Client_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Client_userId_fkey') THEN
    ALTER TABLE "Client" ADD CONSTRAINT "Client_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Project_clientId_fkey') THEN
    ALTER TABLE "Project" ADD CONSTRAINT "Project_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Project_referredByPartnerId_fkey') THEN
    ALTER TABLE "Project" ADD CONSTRAINT "Project_referredByPartnerId_fkey" FOREIGN KEY ("referredByPartnerId") REFERENCES "Partner"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Project_clientUserId_fkey') THEN
    ALTER TABLE "Project" ADD CONSTRAINT "Project_clientUserId_fkey" FOREIGN KEY ("clientUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Project_brokerProfileId_fkey') THEN
    ALTER TABLE "Project" ADD CONSTRAINT "Project_brokerProfileId_fkey" FOREIGN KEY ("brokerProfileId") REFERENCES "BrokerProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProjectMilestone_projectId_fkey') THEN
    ALTER TABLE "ProjectMilestone" ADD CONSTRAINT "ProjectMilestone_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Contract_projectId_fkey') THEN
    ALTER TABLE "Contract" ADD CONSTRAINT "Contract_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Contract_partnerProjectId_fkey') THEN
    ALTER TABLE "Contract" ADD CONSTRAINT "Contract_partnerProjectId_fkey" FOREIGN KEY ("partnerProjectId") REFERENCES "PartnerProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PaymentRequest_projectId_fkey') THEN
    ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PaymentRequest_partnerProjectId_fkey') THEN
    ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_partnerProjectId_fkey" FOREIGN KEY ("partnerProjectId") REFERENCES "PartnerProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PaymentRequest_milestoneId_fkey') THEN
    ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_milestoneId_fkey" FOREIGN KEY ("milestoneId") REFERENCES "ProjectMilestone"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PaymentRequest_partnerMilestoneId_fkey') THEN
    ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_partnerMilestoneId_fkey" FOREIGN KEY ("partnerMilestoneId") REFERENCES "PartnerProjectMilestone"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PaymentRequest_createdByUserId_fkey') THEN
    ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Invoice_paymentRequestId_fkey') THEN
    ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_paymentRequestId_fkey" FOREIGN KEY ("paymentRequestId") REFERENCES "PaymentRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ClientNote_clientId_fkey') THEN
    ALTER TABLE "ClientNote" ADD CONSTRAINT "ClientNote_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ClientNote_authorUserId_fkey') THEN
    ALTER TABLE "ClientNote" ADD CONSTRAINT "ClientNote_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ClientActivityLog_clientId_fkey') THEN
    ALTER TABLE "ClientActivityLog" ADD CONSTRAINT "ClientActivityLog_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ClientActivityLog_projectId_fkey') THEN
    ALTER TABLE "ClientActivityLog" ADD CONSTRAINT "ClientActivityLog_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Partner_userId_fkey') THEN
    ALTER TABLE "Partner" ADD CONSTRAINT "Partner_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Referral_partnerId_fkey') THEN
    ALTER TABLE "Referral" ADD CONSTRAINT "Referral_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Referral_reviewedByUserId_fkey') THEN
    ALTER TABLE "Referral" ADD CONSTRAINT "Referral_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Referral_convertedProjectId_fkey') THEN
    ALTER TABLE "Referral" ADD CONSTRAINT "Referral_convertedProjectId_fkey" FOREIGN KEY ("convertedProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmailLog_clientId_fkey') THEN
    ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmailLog_projectId_fkey') THEN
    ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CrmClient_userId_fkey') THEN
    ALTER TABLE "CrmClient" ADD CONSTRAINT "CrmClient_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Commission_partnerId_fkey') THEN
    ALTER TABLE "Commission" ADD CONSTRAINT "Commission_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Commission_projectId_fkey') THEN
    ALTER TABLE "Commission" ADD CONSTRAINT "Commission_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Commission_referralId_fkey') THEN
    ALTER TABLE "Commission" ADD CONSTRAINT "Commission_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "Referral"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
