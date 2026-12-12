-- Lead Pipeline fase 2, bloco 2: scorer ramificado por opportunity_type.
--
-- 1. marketing_opportunities.score_breakdown (jsonb): as dimensões de fit variam por tipo
--    (inbound_freelance: 4 dimensões; inbound_employment: 5), por isso já não cabem nas 4
--    colunas score_technical/commercial/operational/strategic. Estas continuam a existir e a
--    ser escritas para freelance (compatibilidade); o backfill copia-as para o jsonb.
-- 2. Códigos de hard filter do matcher passam a nomes descritivos: os códigos H* colidiam
--    com os do qualifier na coluna hard_filter_triggered da opportunities_view.
-- 3. opportunities_view passa a ler o score_breakdown novo (com fallback às colunas antigas).
--
-- Idempotente: pode ser corrida mais do que uma vez sem estragar nada. Só toca em
-- marketing_opportunities e na opportunities_view (sales_leads não é alterada).

BEGIN;

-- ─── 1. score_breakdown + backfill ───────────────────────────────────────────────────────

ALTER TABLE marketing_opportunities
  ADD COLUMN IF NOT EXISTS score_breakdown JSONB;

-- Só linhas que chegaram a ser pontuadas (as rejeitadas por hard filter têm os 4 scores a NULL
-- e ficam com score_breakdown NULL).
UPDATE marketing_opportunities
SET score_breakdown = jsonb_build_object(
  'technical_fit', score_technical,
  'commercial_fit', score_commercial,
  'operational_fit', score_operational,
  'strategic_fit', score_strategic
)
WHERE score_breakdown IS NULL
  AND (score_technical IS NOT NULL OR score_commercial IS NOT NULL
       OR score_operational IS NOT NULL OR score_strategic IS NOT NULL);

-- ─── 2. Códigos de hard filter do matcher → nomes descritivos ────────────────────────────
-- Hoje só existem linhas com H6 (3). Os restantes mapeamentos ficam para o caso de haver
-- outras linhas quando isto correr; H1 e H5 nunca foram produzidos pelo matcher.

UPDATE marketing_opportunities
SET hard_filter_triggered = CASE hard_filter_triggered
  WHEN 'H6' THEN 'STALE_POSTING'
  WHEN 'H2' THEN 'NOT_REMOTE'
  WHEN 'H3' THEN 'PERMANENT_POSITION'
  WHEN 'H4' THEN 'OFF_PROFILE_STACK'
  WHEN 'H7' THEN 'NON_EU_ONLY'
  WHEN 'H8' THEN 'EXCLUDED_KEYWORD'
END
WHERE hard_filter_triggered IN ('H2', 'H3', 'H4', 'H6', 'H7', 'H8');

-- ─── 3. opportunities_view: score_breakdown inbound lê a coluna nova ─────────────────────
-- Mesma lista de colunas, mesma ordem e mesmos tipos que a versão de 20260925000003 (é o que
-- o CREATE OR REPLACE VIEW exige); a única diferença é a expressão do score_breakdown do ramo
-- inbound. A view nunca teve GRANT para service_role — ver secção 4 abaixo.

CREATE OR REPLACE VIEW opportunities_view AS
SELECT
  id, created_at, updated_at,
  'outbound_openkvk' AS source_type,
  'outbound_pitch' AS opportunity_type,
  company_name AS display_name,
  sbi_code AS category_code,
  qualification_status AS match_status,
  qualification_score AS match_score,
  qualification_priority AS match_priority,
  hard_filter_triggered,
  jsonb_build_object(
    'operational_fit', score_operational,
    'financial_fit', score_financial,
    'access_fit', score_access,
    'sector_fit', score_sector
  ) AS score_breakdown,
  qualification_summary AS match_summary,
  pain_hypothesis AS fit_rationale,
  red_flags,
  email_draft AS draft_content,
  outreach_email AS submission_channel,
  approval_status, approved_at, sent_at,
  outreach_status AS raw_status,
  CASE upper(outreach_status)
    WHEN 'NOT_SENT' THEN 'PENDING'
    WHEN 'SENT'     THEN 'SUBMITTED'
    WHEN 'REPLIED'  THEN 'REPLIED'
    WHEN 'NO_REPLY' THEN 'CLOSED'
    WHEN 'BOUNCED'  THEN 'CLOSED'
    WHEN 'OPTOUT'   THEN 'CLOSED'
    ELSE 'PENDING'
  END AS normalized_status,
  replied_at, follow_up_sent_at,
  NULL::NUMERIC AS budget_amount,
  NULL::TEXT AS original_url,
  notes
FROM sales_leads
UNION ALL
SELECT
  id, created_at, updated_at,
  'inbound_' || platform AS source_type,
  opportunity_type,
  title AS display_name,
  platform AS category_code,
  match_status, match_score, match_priority, hard_filter_triggered,
  COALESCE(
    score_breakdown,
    jsonb_build_object(
      'technical_fit', score_technical,
      'commercial_fit', score_commercial,
      'operational_fit', score_operational,
      'strategic_fit', score_strategic
    )
  ) AS score_breakdown,
  match_summary, fit_rationale, red_flags,
  proposal_draft AS draft_content,
  platform AS submission_channel,
  approval_status, approved_at,
  submitted_at AS sent_at,
  submission_status AS raw_status,
  CASE submission_status
    WHEN 'NOT_SUBMITTED' THEN 'PENDING'
    WHEN 'SUBMITTED'     THEN 'SUBMITTED'
    WHEN 'INTERVIEWING'  THEN 'REPLIED'
    WHEN 'WON'           THEN 'WON'
    WHEN 'REJECTED'      THEN 'CLOSED'
    WHEN 'NO_RESPONSE'   THEN 'CLOSED'
    ELSE 'PENDING'
  END AS normalized_status,
  NULL::TIMESTAMPTZ AS replied_at,
  follow_up_sent_at, budget_amount, original_url, notes
FROM marketing_opportunities;

-- ─── 4. GRANT explícito ──────────────────────────────────────────────────────────────────
-- A view nunca teve GRANT SELECT para service_role; CREATE OR REPLACE VIEW não tinha nada
-- para preservar. Sem isto, o backend (que lê via service_role) não consegue aceder à view.

GRANT SELECT ON opportunities_view TO service_role;

COMMIT;

-- ─── Verificação (opcional, corre depois) ────────────────────────────────────────────────
-- Esperado: 3 linhas STALE_POSTING; 0 com H6; 3 com score_breakdown preenchido.
--   SELECT hard_filter_triggered, count(*) FROM marketing_opportunities GROUP BY 1;
--   SELECT count(*) FILTER (WHERE score_breakdown IS NOT NULL) AS com_breakdown,
--          count(*) FILTER (WHERE score_technical IS NOT NULL) AS com_scores_antigos
--   FROM marketing_opportunities;
--   SELECT source_type, opportunity_type, hard_filter_triggered, score_breakdown
--   FROM opportunities_view WHERE source_type LIKE 'inbound_%';
