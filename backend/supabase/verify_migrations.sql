-- Read-only check: is every object created by backend/supabase/migrations present in this
-- database? Run once in the Supabase SQL Editor. Only SELECTs — changes nothing.
-- One row per object: migration, object, expected, ok (yes/no). Look for ok = 'no'.
-- Also covers the two jarvis_usage changes applied from chat SQL on 30 Sep 2026 (no file).

WITH checks(migration, object, expected, ok) AS (
  -- ─── 20260925000001_marketing_opportunities_add_columns ─────────────────────────────────
  SELECT '20260925000001', 'marketing_opportunities.' || c, 'column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'marketing_opportunities' AND column_name = c)
  FROM unnest(ARRAY['opportunity_type', 'original_url', 'budget_amount', 'submitted_at']) AS c

  -- ─── 20260925000002_profile_documents ───────────────────────────────────────────────────
  UNION ALL SELECT '20260925000002', 'profile_documents', 'table exists', to_regclass('public.profile_documents') IS NOT NULL
  UNION ALL
  SELECT '20260925000002', 'profile_documents.' || c, 'column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'profile_documents' AND column_name = c)
  FROM unnest(ARRAY['id', 'document_type', 'content', 'file_url', 'created_at', 'updated_at']) AS c

  -- ─── 20260925000003_opportunities_view (replaced by 20260927000001) ─────────────────────
  UNION ALL SELECT '20260925000003', 'opportunities_view', 'view exists',
         EXISTS (SELECT 1 FROM information_schema.views WHERE table_schema = 'public' AND table_name = 'opportunities_view')
  UNION ALL
  SELECT '20260925000003', 'opportunities_view.' || c, 'column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'opportunities_view' AND column_name = c)
  FROM unnest(ARRAY[
    'id', 'created_at', 'updated_at', 'source_type', 'opportunity_type', 'display_name', 'category_code',
    'match_status', 'match_score', 'match_priority', 'hard_filter_triggered', 'score_breakdown', 'match_summary',
    'fit_rationale', 'red_flags', 'draft_content', 'submission_channel', 'approval_status', 'approved_at',
    'sent_at', 'raw_status', 'normalized_status', 'replied_at', 'follow_up_sent_at', 'budget_amount',
    'original_url', 'notes'
  ]) AS c

  -- ─── 20260925000004_profile_documents_service_role_grants ───────────────────────────────
  UNION ALL
  SELECT '20260925000004', 'profile_documents: service_role ' || p, 'privilege granted',
         EXISTS (SELECT 1 FROM information_schema.role_table_grants
                 WHERE table_schema = 'public' AND table_name = 'profile_documents' AND grantee = 'service_role' AND privilege_type = p)
  FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p

  -- ─── 20260927000001_marketing_score_breakdown_and_filter_rename ─────────────────────────
  UNION ALL SELECT '20260927000001', 'marketing_opportunities.score_breakdown', 'jsonb column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'marketing_opportunities'
                   AND column_name = 'score_breakdown' AND data_type = 'jsonb')
  UNION ALL SELECT '20260927000001', 'marketing_opportunities.hard_filter_triggered', 'no old H2/H3/H4/H6/H7/H8 codes left (data)',
         NOT EXISTS (SELECT 1 FROM public.marketing_opportunities
                     WHERE hard_filter_triggered IN ('H2', 'H3', 'H4', 'H6', 'H7', 'H8'))
  UNION ALL SELECT '20260927000001', 'opportunities_view: service_role SELECT', 'privilege granted',
         EXISTS (SELECT 1 FROM information_schema.role_table_grants
                 WHERE table_schema = 'public' AND table_name = 'opportunities_view' AND grantee = 'service_role' AND privilege_type = 'SELECT')

  -- ─── 20260928000001_marketing_application_package ───────────────────────────────────────
  UNION ALL SELECT '20260928000001', 'marketing_opportunities.application_package', 'jsonb column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'marketing_opportunities'
                   AND column_name = 'application_package' AND data_type = 'jsonb')

  -- ─── 20260929000001_opportunity_actions ─────────────────────────────────────────────────
  UNION ALL SELECT '20260929000001', 'opportunity_actions', 'table exists', to_regclass('public.opportunity_actions') IS NOT NULL
  UNION ALL
  SELECT '20260929000001', 'opportunity_actions.' || c, 'column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'opportunity_actions' AND column_name = c)
  FROM unnest(ARRAY['id', 'created_at', 'source_table', 'opportunity_id', 'action', 'dry_run',
                    'actor_email', 'from_state', 'to_state', 'note']) AS c
  UNION ALL SELECT '20260929000001', 'opportunity_actions CHECK constraints (source_table, action)', 'at least 2',
         (SELECT count(*) FROM pg_constraint WHERE conrelid = to_regclass('public.opportunity_actions') AND contype = 'c') >= 2
  UNION ALL SELECT '20260929000001', 'index opportunity_actions_lookup', 'index exists',
         EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'opportunity_actions_lookup')
  UNION ALL SELECT '20260929000001', 'opportunity_actions RLS', 'enabled',
         COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.opportunity_actions')), false)
  UNION ALL
  SELECT '20260929000001', 'opportunity_actions: service_role ' || p, 'privilege granted',
         EXISTS (SELECT 1 FROM information_schema.role_table_grants
                 WHERE table_schema = 'public' AND table_name = 'opportunity_actions' AND grantee = 'service_role' AND privilege_type = p)
  FROM unnest(ARRAY['SELECT', 'INSERT']) AS p

  -- ─── 20260929000002_opportunity_actions_revoke_extra_grants ─────────────────────────────
  UNION ALL
  SELECT '20260929000002', 'opportunity_actions: service_role ' || p, 'privilege revoked',
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                     WHERE table_schema = 'public' AND table_name = 'opportunity_actions' AND grantee = 'service_role' AND privilege_type = p)
  FROM unnest(ARRAY['TRUNCATE', 'TRIGGER', 'REFERENCES']) AS p
  UNION ALL SELECT '20260929000002', 'opportunity_actions: anon/authenticated', 'no privileges at all',
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                     WHERE table_schema = 'public' AND table_name = 'opportunity_actions' AND grantee IN ('anon', 'authenticated'))

  -- ─── 20260930000001_pipeline_runs ───────────────────────────────────────────────────────
  UNION ALL SELECT '20260930000001', 'pipeline_runs', 'table exists', to_regclass('public.pipeline_runs') IS NOT NULL
  UNION ALL
  SELECT '20260930000001', 'pipeline_runs.' || c, 'column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'pipeline_runs' AND column_name = c)
  FROM unnest(ARRAY['id', 'mode', 'status', 'triggered_by', 'started_at', 'finished_at',
                    'cancel_requested_at', 'params', 'summary', 'error']) AS c
  UNION ALL SELECT '20260930000001', 'pipeline_runs CHECK constraints (mode, status)', 'at least 2',
         (SELECT count(*) FROM pg_constraint WHERE conrelid = to_regclass('public.pipeline_runs') AND contype = 'c') >= 2
  UNION ALL SELECT '20260930000001', 'index pipeline_runs_one_running_per_mode', 'unique partial index exists',
         EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'pipeline_runs_one_running_per_mode'
                   AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%WHERE%')
  UNION ALL SELECT '20260930000001', 'pipeline_runs RLS', 'enabled',
         COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.pipeline_runs')), false)
  UNION ALL
  SELECT '20260930000001', 'pipeline_runs: service_role ' || p, 'privilege granted',
         EXISTS (SELECT 1 FROM information_schema.role_table_grants
                 WHERE table_schema = 'public' AND table_name = 'pipeline_runs' AND grantee = 'service_role' AND privilege_type = p)
  FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) AS p

  -- ─── 20260930000002_pipeline_runs_revoke_extra_grants ───────────────────────────────────
  UNION ALL
  SELECT '20260930000002', 'pipeline_runs: service_role ' || p, 'privilege revoked',
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                     WHERE table_schema = 'public' AND table_name = 'pipeline_runs' AND grantee = 'service_role' AND privilege_type = p)
  FROM unnest(ARRAY['DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES']) AS p
  UNION ALL SELECT '20260930000002', 'pipeline_runs: anon/authenticated', 'no privileges at all',
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                     WHERE table_schema = 'public' AND table_name = 'pipeline_runs' AND grantee IN ('anon', 'authenticated'))

  -- ─── chat SQL 30 Sep 2026 (no migration file): jarvis_usage changes ─────────────────────
  UNION ALL SELECT 'chat SQL 30 Sep', 'jarvis_usage.cost_usd', 'nullable, no default',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'jarvis_usage' AND column_name = 'cost_usd'
                   AND is_nullable = 'YES' AND column_default IS NULL)
  UNION ALL
  SELECT 'chat SQL 30 Sep', 'jarvis_usage.' || c, 'column exists',
         EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'jarvis_usage' AND column_name = c)
  FROM unnest(ARRAY['usage_unit', 'usage_quantity']) AS c

  -- ─── 20261001000001_rls_core_tables_and_revoke_extra_grants (to apply) ──────────────────
  UNION ALL
  SELECT '20261001000001', t || ' RLS', 'enabled',
         COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)), false)
  FROM unnest(ARRAY['jarvis_memory', 'jarvis_sessions', 'jarvis_usage']) AS t
  UNION ALL
  SELECT '20261001000001', t || ': anon/authenticated', 'no privileges at all',
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                     WHERE table_schema = 'public' AND table_name = t AND grantee IN ('anon', 'authenticated'))
  FROM unnest(ARRAY['jarvis_memory', 'jarvis_sessions', 'jarvis_usage', 'opportunities_view']) AS t
  UNION ALL
  SELECT '20261001000001', t || ': anon/authenticated TRUNCATE/TRIGGER/REFERENCES', 'revoked',
         NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
                     WHERE table_schema = 'public' AND table_name = t AND grantee IN ('anon', 'authenticated')
                       AND privilege_type IN ('TRUNCATE', 'TRIGGER', 'REFERENCES'))
  FROM unnest(ARRAY['api_rate_limits', 'ip_blocklist', 'marketing_opportunities', 'opportunity_actions',
                    'profile_documents', 'sales_config', 'sales_leads', 'sales_optouts']) AS t
)
SELECT migration, object, expected, CASE WHEN ok THEN 'yes' ELSE 'no' END AS ok
FROM checks
ORDER BY migration, ok, object;
