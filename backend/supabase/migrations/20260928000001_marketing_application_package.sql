-- Lead Pipeline fase 2, bloco 3: application package para inbound_employment.
--
-- Uma candidatura a emprego não é uma única mensagem (como a proposta freelance) — é um
-- pacote {cv_summary, cover_letter, typical_answers}, gerado por employmentDrafter.ts e
-- submetido manualmente pelo Marcelo no ATS da empresa. application_package fica JSONB (não
-- colunas separadas) porque o shape inteiro é sempre lido/escrito de uma vez, nunca por campo
-- individual — a mesma razão de score_breakdown ser jsonb em vez de colunas.
--
-- Idempotente: pode ser corrida mais do que uma vez sem estragar nada. Só toca em
-- marketing_opportunities.

BEGIN;

ALTER TABLE marketing_opportunities
  ADD COLUMN IF NOT EXISTS application_package JSONB;

COMMIT;
