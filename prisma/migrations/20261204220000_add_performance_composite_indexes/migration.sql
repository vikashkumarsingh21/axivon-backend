-- Non-destructive composite indexes for high-traffic filter/sort queries
CREATE INDEX IF NOT EXISTS "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");
CREATE INDEX IF NOT EXISTS "Project_brokerProfileId_status_idx" ON "Project"("brokerProfileId", "status");
CREATE INDEX IF NOT EXISTS "Contract_projectId_status_idx" ON "Contract"("projectId", "status");
CREATE INDEX IF NOT EXISTS "PaymentRequest_projectId_status_idx" ON "PaymentRequest"("projectId", "status");
CREATE INDEX IF NOT EXISTS "Lead_brokerProfileId_status_idx" ON "Lead"("brokerProfileId", "status");
CREATE INDEX IF NOT EXISTS "Lead_source_status_createdAt_idx" ON "Lead"("source", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_brokerProfileId_status_requestedAt_idx" ON "BrokerWithdrawalRequest"("brokerProfileId", "status", "requestedAt");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_status_slaDueAt_idx" ON "BrokerWithdrawalRequest"("status", "slaDueAt");
