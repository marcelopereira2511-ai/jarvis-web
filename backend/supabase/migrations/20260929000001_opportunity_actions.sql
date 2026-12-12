-- Lead Pipeline Portão 1, etapa 1b: append-only audit trail for every human action taken on
-- an opportunity (promote/approve/reject/edit/generate/mark_submitted/send), across both
-- sales_leads and marketing_opportunities. Read by GET /pipeline/leads/:kind/:id's `history`.
--
-- Idempotent: can be run more than once without harm.

BEGIN;

CREATE TABLE IF NOT EXISTS opportunity_actions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_table   TEXT NOT NULL CHECK (source_table IN ('sales_leads','marketing_opportunities')),
  opportunity_id UUID NOT NULL,
  action         TEXT NOT NULL CHECK (action IN
                   ('promote','approve','reject','edit','generate','mark_submitted','send')),
  dry_run        BOOLEAN NOT NULL DEFAULT false,
  actor_email    TEXT,
  from_state     JSONB,
  to_state       JSONB,
  note           TEXT
);

CREATE INDEX IF NOT EXISTS opportunity_actions_lookup
  ON opportunity_actions (source_table, opportunity_id, created_at DESC);

ALTER TABLE opportunity_actions ENABLE ROW LEVEL SECURITY;

-- Append-only: the backend can only read and insert, never update or delete.
GRANT SELECT, INSERT ON TABLE public.opportunity_actions TO service_role;

COMMIT;
