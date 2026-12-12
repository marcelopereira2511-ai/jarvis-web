// Voice/chat entry points for the Sales Pipeline (Agent 2) — mirrors the shape
// of the other tools/*.ts modules (runObsidian, runN8n, ...): each function
// here takes the raw user text + detected language and returns a ToolResult,
// doing its own best-effort parsing of the command internally.

import * as sales from '../agents/sales'
import type { PipelineRunResult } from '../agents/sales'
import { startRunAndWait } from '../agents/pipeline/runs'
import { PipelineError } from '../agents/pipeline/errors'
import type { ToolResult } from './gpt'

/**
 * Best-effort company-name extraction from phrasing like "aprova o email de
 * [empresa]", "rejeita o lead de [empresa]" or "edita o email de [empresa]:
 * [instrução]". Only looks at the text before the first colon (an edit
 * instruction after it may itself contain "de ..."). Returns null when no
 * "de/da/do <company>" segment is found — callers fall back to
 * findPendingByCompany's single-pending-lead resolution in that case.
 */
function extractCompanyName(text: string): string | null {
  const beforeColon = text.includes(':') ? text.slice(0, text.indexOf(':')) : text
  const match = beforeColon.match(/\b(?:de|da|do|for|of)\s+([^:]+?)\s*$/i)
  return match ? match[1].trim() : null
}

/** Everything after the last colon is the edit instruction (e.g. "edita o
 *  email de Acme: encurta para metade" → "encurta para metade"). Falls back
 *  to stripping the leading "edita"/"edit" keyword when there's no colon at
 *  all, so a bare "edita torna mais direto" still yields something usable. */
function extractInstruction(text: string): string {
  const idx = text.lastIndexOf(':')
  if (idx >= 0) return text.slice(idx + 1).trim()
  return text.replace(/^\s*(?:jarvis[,:]?\s*)?edita?r?\s*/i, '').trim()
}

/**
 * Etapa 1c (decisão 11): goes through pipeline/runs.ts's lock instead of calling
 * sales.runSalesPipeline() directly, so a voice-triggered run and a concurrent dashboard/API
 * one can never double-run — whichever asks second gets a clear "already running" answer
 * instead of silently starting a second pipeline alongside the first. Still awaits completion
 * and reports final counts synchronously, exactly as before; only the concurrency guard is new.
 */
export async function runSalesRun(_userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  try {
    const { summary } = await startRunAndWait({ mode: 'outbound', triggeredBy: 'voice' })
    const result = summary as unknown as PipelineRunResult
    let text =
      language === 'en'
        ? `Pipeline complete. ${result.seeded} seeded, ${result.qualified} qualified, ${result.review ?? 0} for review, ${result.rejected} rejected, ${result.errors} error(s).`
        : `Pipeline concluído. ${result.seeded} seedados, ${result.qualified} qualificados, ${result.review ?? 0} para revisão, ${result.rejected} rejeitados, ${result.errors} erro(s).`
    if (result.configWarning) {
      text +=
        language === 'en'
          ? ` Warning: saved configuration could not be read — used default seed instead (SBI 8230, Amsterdam).`
          : ` Aviso: configuração guardada não foi lida — foi usada a seed por omissão (SBI 8230, Amsterdam).`
    }
    return { text, model: 'sales_pipeline', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
  } catch (err) {
    if (err instanceof PipelineError && err.code === 'RUN_IN_PROGRESS') {
      const text =
        language === 'en'
          ? 'A sales pipeline run is already in progress — try again once it finishes.'
          : 'Já há um pipeline de vendas a correr — tenta outra vez quando terminar.'
      return { text, model: 'sales_pipeline', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
    }
    if (err instanceof PipelineError && err.code === 'OUTBOUND_PAUSED') {
      const text =
        language === 'en'
          ? 'Outbound is paused — I did not start a sales run. Only the inbound pipeline is active.'
          : 'O outbound está em pausa — não iniciei nenhum run de vendas. Só o pipeline inbound está ativo.'
      return { text, model: 'sales_pipeline', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
    }
    throw err
  }
}

export async function runSalesList(_userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const pending = await sales.listPending()
  const text =
    pending.length === 0
      ? language === 'en'
        ? 'No leads awaiting approval.'
        : 'Nenhum lead a aguardar aprovação.'
      : pending
          .map(l => `${l.company_name} — ${l.qualification_score ?? '?'}/100 (${l.qualification_priority ?? '-'})`)
          .join('\n')
  return { text, model: 'sales_pipeline', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
}

export async function runSalesApprove(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const lead = await sales.findPendingByCompany(extractCompanyName(userText))
  await sales.approve(lead.id)
  const text =
    language === 'en'
      ? `Draft approved and created in Gmail for ${lead.company_name}.`
      : `Draft aprovado e criado no Gmail para ${lead.company_name}.`
  return { text, model: 'sales_pipeline', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
}

export async function runSalesReject(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const lead = await sales.findPendingByCompany(extractCompanyName(userText))
  await sales.reject(lead.id)
  const text =
    language === 'en'
      ? `Lead rejected for ${lead.company_name}.`
      : `Lead rejeitado para ${lead.company_name}.`
  return { text, model: 'sales_pipeline', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
}

export async function runSalesEdit(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const lead = await sales.findPendingByCompany(extractCompanyName(userText))
  const instruction = extractInstruction(userText)
  await sales.edit(lead.id, instruction)
  const text =
    language === 'en'
      ? `Draft updated for ${lead.company_name} — back to pending review.`
      : `Draft actualizado para ${lead.company_name} — de volta a aguardar revisão.`
  return { text, model: 'sales_pipeline', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
}
