-- Security fix (1 Oct 2026). Marcelo verified in Supabase that RLS was OFF on jarvis_memory,
-- jarvis_sessions and jarvis_usage, with SELECT/INSERT/UPDATE/DELETE granted to anon and
-- authenticated — i.e. readable and writable with the public (publishable) key that ships in the
-- frontend bundle. The other 8 tables have RLS on but anon/authenticated still hold TRUNCATE,
-- TRIGGER and REFERENCES.
--
-- Nothing in the app needs those grants: the backend uses SUPABASE_SECRET_KEY for every table
-- (it bypasses RLS and is not affected by grants to anon/authenticated), and the frontend uses
-- Supabase only for auth (sign-in, session, sign-out) — no table access. No policies are added:
-- with RLS on and no policy, anon/authenticated get nothing, which is the intent.
--
-- One transaction: if any table name below doesn't exist, the whole migration fails and nothing
-- changes. Idempotent: can be run more than once without harm.

BEGIN;

-- ─── 1. Core tables: RLS on, nothing for anon/authenticated ──────────────────────────────
ALTER TABLE public.jarvis_memory   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jarvis_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jarvis_usage    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.jarvis_memory, public.jarvis_sessions, public.jarvis_usage
  FROM anon, authenticated;

-- ─── 2. The other 8 tables: drop the leftover TRUNCATE/TRIGGER/REFERENCES ────────────────
REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE
  public.api_rate_limits,
  public.ip_blocklist,
  public.marketing_opportunities,
  public.opportunity_actions,
  public.profile_documents,
  public.sales_config,
  public.sales_leads,
  public.sales_optouts
  FROM anon, authenticated;

-- ─── 3. opportunities_view: cleanup ──────────────────────────────────────────────────────
-- Verified 1 Oct 2026: anon/authenticated hold only REFERENCES, TRIGGER and TRUNCATE here —
-- no SELECT, so nothing could be read through the view. Revoked for consistency; only the
-- backend reads this view (service_role, granted in 20260927000001).
REVOKE ALL ON TABLE public.opportunities_view FROM anon, authenticated;

COMMIT;

-- ─── Verification (optional, run after) ──────────────────────────────────────────────────
--   SELECT relname, relrowsecurity FROM pg_class
--   WHERE relnamespace = 'public'::regnamespace AND relname IN ('jarvis_memory','jarvis_sessions','jarvis_usage');
--   Expected: relrowsecurity = true for all three.
--
--   SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
--   WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')
--   ORDER BY table_name, grantee, privilege_type;
--   Expected: no rows for the 3 core tables nor opportunities_view; for the other 8, only
--   whatever their own migrations granted (no TRUNCATE/TRIGGER/REFERENCES).
--
-- ─── Rollback (only if something breaks; restores the state reported on 1 Oct 2026) ─────
-- BEGIN;
-- ALTER TABLE public.jarvis_memory   DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE public.jarvis_sessions DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE public.jarvis_usage    DISABLE ROW LEVEL SECURITY;
-- GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.jarvis_memory, public.jarvis_sessions, public.jarvis_usage
--   TO anon, authenticated;
-- GRANT TRUNCATE, TRIGGER, REFERENCES ON TABLE
--   public.api_rate_limits, public.ip_blocklist, public.marketing_opportunities, public.opportunity_actions,
--   public.profile_documents, public.sales_config, public.sales_leads, public.sales_optouts
--   TO anon, authenticated;
-- GRANT REFERENCES, TRIGGER, TRUNCATE ON TABLE public.opportunities_view TO anon, authenticated;
-- COMMIT;
