-- Lead Pipeline fase 1, passo 3: vista unificada outbound (sales_leads) + inbound (marketing_opportunities).
-- Nota: outreach_status é gravado em MAIÚSCULAS pelo código (tracker.ts OutreachStatus), por isso o CASE usa upper().
CREATE VIEW opportunities_view AS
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
  jsonb_build_object(
    'technical_fit', score_technical,
    'commercial_fit', score_commercial,
    'operational_fit', score_operational,
    'strategic_fit', score_strategic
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
