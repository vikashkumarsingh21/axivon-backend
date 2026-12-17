-- Preserve the latest draft per type from the legacy per-profile JSON array.
-- Existing row-based edits take precedence. The source settings remain intact.
WITH candidates AS (
  SELECT p.id AS profile_id, item, ordinal, s."updatedAt" AS saved_at
  FROM "OrganizationSetting" s
  JOIN "BrokerProfile" p ON s.key = 'broker_drafts:' || p.id
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(s.value) = 'array' THEN s.value ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS draft(item, ordinal)
  WHERE item->>'draftType' IN ('LEAD', 'PROJECT') AND jsonb_typeof(item->'data') = 'object'
), latest AS (
  SELECT DISTINCT ON (profile_id, item->>'draftType') *
  FROM candidates ORDER BY profile_id, item->>'draftType', ordinal
)
INSERT INTO "BrokerDraft" (id, "brokerProfileId", "draftType", title, data, version, "createdAt", "updatedAt")
SELECT 'legacy-' || md5(profile_id || ':' || (item->>'draftType')), profile_id, item->>'draftType',
       COALESCE(item->>'title', 'Untitled Draft'), item->'data', 1, saved_at, saved_at
FROM latest ON CONFLICT ("brokerProfileId", "draftType") DO NOTHING;
