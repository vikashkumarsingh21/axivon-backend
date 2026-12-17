-- PENDING FOLLOW-UP MIGRATION (DO NOT APPLY WITHOUT EXPLICIT APPROVAL)
-- Retires legacy MOD-06 (Partner / Referral) and MOD-17 (WebsiteArticle) tables
-- after all callers have migrated to BrokerProfile (/api/v1/broker) and BlogPost (/api/v1/admin/blog).

-- 1. Drop legacy Partner Referral & Partner tables (MOD-06)
DROP TABLE IF EXISTS "Referral" CASCADE;
DROP TABLE IF EXISTS "Partner" CASCADE;

-- 2. Drop legacy WebsiteArticle table (MOD-17)
DROP TABLE IF EXISTS "WebsiteArticle" CASCADE;
