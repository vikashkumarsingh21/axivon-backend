-- Non-destructive workflow performance indexes
CREATE INDEX IF NOT EXISTS "Lead_createdAt_idx" ON "Lead"("createdAt");
CREATE INDEX IF NOT EXISTS "PaymentRequest_projectId_status_idx" ON "PaymentRequest"("projectId", "status");
CREATE INDEX IF NOT EXISTS "Commission_brokerProfileId_status_idx" ON "Commission"("brokerProfileId", "status");
CREATE INDEX IF NOT EXISTS "Commission_createdAt_idx" ON "Commission"("createdAt");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_brokerProfileId_status_idx" ON "BrokerWithdrawalRequest"("brokerProfileId", "status");
CREATE INDEX IF NOT EXISTS "BrokerWithdrawalRequest_createdAt_idx" ON "BrokerWithdrawalRequest"("createdAt");
