-- Lead Pipeline fase 1, passo 1: colunas em falta em marketing_opportunities.
-- original_url, budget_amount e submitted_at já existiam; só opportunity_type é novo.
ALTER TABLE marketing_opportunities
  ADD COLUMN IF NOT EXISTS opportunity_type TEXT,
  ADD COLUMN IF NOT EXISTS original_url TEXT,
  ADD COLUMN IF NOT EXISTS budget_amount NUMERIC,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
