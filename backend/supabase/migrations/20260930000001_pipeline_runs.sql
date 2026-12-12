-- Lead Pipeline Portão 1, etapa 1c: run tracking for POST /pipeline/run — the async lock (one
-- running run per mode, via the partial unique index) plus history for GET /pipeline/runs.
--
-- Idempotent: can be run more than once without harm.

BEGIN;

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mode                TEXT NOT NULL CHECK (mode IN ('outbound','inbound')),
  status              TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled','interrupted')),
  triggered_by        TEXT,
  started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at         TIMESTAMPTZ,
  cancel_requested_at TIMESTAMPTZ,
  params              JSONB,
  summary             JSONB,
  error               TEXT
);

-- The lock itself: at most one 'running' row per mode. A second POST /pipeline/run for the
-- same mode while one is already running fails this insert (409 RUN_IN_PROGRESS), and a
-- restart mid-run marks the orphaned row 'interrupted' (freeing the lock) rather than leaving
-- it stuck at 'running' forever.
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_runs_one_running_per_mode
  ON pipeline_runs (mode) WHERE status = 'running';

ALTER TABLE pipeline_runs ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON TABLE public.pipeline_runs TO service_role;

COMMIT;

-- Verification (optional, run after both this file and the revoke-extra-grants one):
--   SELECT grantee, privilege_type FROM information_schema.role_table_grants
--   WHERE table_name = 'pipeline_runs' ORDER BY grantee, privilege_type;
--   Expected: service_role -> INSERT, SELECT, UPDATE only. anon/authenticated -> no rows.
