-- 2026-12-21: app.leads.revisions — history for capped resubmissions merged
-- into an existing lead (lib/leadRevisions.ts).
--
-- Apply to production BEFORE deploying the code that reads it: both
-- app/api/contact/route.ts and app/api/contact/verify/route.ts select this
-- column, so the confirm flow returns 500 until it exists.
--
-- Safe to run more than once. Adding a column with a constant default is a
-- metadata-only change in Postgres 11+ (no table rewrite, brief lock).

ALTER TABLE app.leads
  ADD COLUMN IF NOT EXISTS revisions JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Check:
--   SELECT column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns
--   WHERE table_schema = 'app' AND table_name = 'leads' AND column_name = 'revisions';
