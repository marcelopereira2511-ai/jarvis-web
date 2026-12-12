-- Follows 20260929000001: CREATE TABLE grants service_role its default privileges
-- (TRUNCATE/TRIGGER/REFERENCES included) even though only SELECT/INSERT were asked for, and
-- anon/authenticated get nothing explicit but are safer revoked explicitly too. This migration
-- narrows service_role down to exactly SELECT+INSERT and confirms anon/authenticated have
-- nothing at all.
--
-- Idempotent: can be run more than once without harm.

BEGIN;

REVOKE TRUNCATE, TRIGGER, REFERENCES
  ON TABLE public.opportunity_actions FROM service_role;

REVOKE ALL ON TABLE public.opportunity_actions
  FROM anon, authenticated;

COMMIT;

-- Verification (optional, run after):
--   SELECT grantee, privilege_type FROM information_schema.role_table_grants
--   WHERE table_name = 'opportunity_actions' ORDER BY grantee, privilege_type;
--   Expected: service_role -> INSERT, SELECT only. anon/authenticated -> no rows.
