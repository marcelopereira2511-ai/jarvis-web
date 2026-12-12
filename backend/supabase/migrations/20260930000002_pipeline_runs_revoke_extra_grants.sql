-- Follows 20260930000001: CREATE TABLE grants service_role its default privileges
-- (DELETE/TRUNCATE/TRIGGER/REFERENCES included) even though only SELECT/INSERT/UPDATE were
-- asked for, and anon/authenticated get nothing explicit but are safer revoked explicitly too.
-- This migration narrows service_role down to exactly SELECT+INSERT+UPDATE and confirms
-- anon/authenticated have nothing at all. Same pattern as
-- 20260929000002_opportunity_actions_revoke_extra_grants.sql.
--
-- Idempotent: can be run more than once without harm.

BEGIN;

REVOKE DELETE, TRUNCATE, TRIGGER, REFERENCES
  ON TABLE public.pipeline_runs FROM service_role;

REVOKE ALL ON TABLE public.pipeline_runs
  FROM anon, authenticated;

COMMIT;

-- Verification (optional, run after):
--   SELECT grantee, privilege_type FROM information_schema.role_table_grants
--   WHERE table_name = 'pipeline_runs' ORDER BY grantee, privilege_type;
--   Expected: service_role -> INSERT, SELECT, UPDATE only. anon/authenticated -> no rows.
