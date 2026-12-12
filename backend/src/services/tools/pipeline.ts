// Voice/chat entry points for the unified Lead Pipeline's runs.ts — inbound run + cancel
// (any mode). Outbound run/list/approve/reject/edit already exist in tools/sales.ts (etapa 1c
// commit 7 already routes 'sales_pipeline' through runs.ts's startRunAndWait) and are untouched
// here; this file only adds what didn't exist yet.

import { startRunAndWait, listRuns, requestCancel, type RunMode } from '../agents/pipeline/runs'
import { markSubmitted } from '../agents/pipeline/inboundActions'
import { listAll as listAllInboundOpportunities, type OpportunityRow } from '../agents/marketing/tracker'
import { PipelineError } from '../agents/pipeline/errors'
import type { ToolResult } from './gpt'

const MAX_SEED_TERMS = 4

/**
 * Pulls a comma/"e"/"and"-separated category list out of a phrase like "corre o pipeline
 * inbound para Software Development, Customer Service" / "run the inbound pipeline for
 * Software Development and Customer Service". Returns null (never an empty array or an
 * invented default) when no "para/for <list>" segment is found — the caller must then ask the
 * human for categories rather than guess one (decision 9: never invent defaults).
 */
function extractCategories(text: string): string[] | null {
  const match = text.match(/\b(?:para|sobre|for)\s+(.+)$/i)
  if (!match) return null
  const terms = match[1]
    .split(/,|\be\b|\band\b/i)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, MAX_SEED_TERMS)
  return terms.length > 0 ? terms : null
}

function extractMode(text: string): RunMode | null {
  if (/\binbound\b/i.test(text)) return 'inbound'
  if (/\boutbound\b/i.test(text)) return 'outbound'
  return null
}

/**
 * Unlike tools/sales.ts's extractCompanyName (where the company name is always the last thing
 * in the utterance — "aprova o email de X"), "marca a candidatura de X como submetida" / "mark
 * X's application as submitted" both have the name in the MIDDLE, followed by "como
 * submetida"/"as submitted" — so the name must be captured between the two markers, not from a
 * marker to end-of-string. Tries each phrasing in turn; null (never a truncated guess) when
 * none matches, so the caller falls back to single-eligible-opportunity resolution.
 */
function extractName(text: string): string | null {
  const patterns = [
    /\bcandidatura\s+de\s+(.+?)\s+como\s+submetid[ao]\b/i, // "candidatura de X como submetida"
    /\bmark\s+(.+?)'s\s+application\s+as\s+submitted\b/i, // "mark X's application as submitted"
    /\bapplication\s+(?:for|of)\s+(.+?)\s+as\s+submitted\b/i, // "application for/of X as submitted"
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match) return match[1].trim()
  }
  return null
}

/**
 * Resolves which inbound opportunity a "mark X as submitted" voice command refers to, among
 * those actually eligible (APPROVED + NOT_SUBMITTED — mirrors inboundActions.ts's own
 * markSubmitted guard, checked again server-side regardless of what this picks). No name and
 * exactly one eligible opportunity resolves to it; no name with 0 or 2+ is an error asking to
 * be specific, same UX as sales' findPendingByCompany. Matches a named company/title against
 * BOTH title and client_name (case-insensitive substring) — client_name is frequently blank
 * on Remotive-scraped rows, title never is.
 */
async function findSubmittable(name: string | null): Promise<OpportunityRow> {
  const all = await listAllInboundOpportunities()
  const eligible = all.filter(r => r.approval_status === 'APPROVED' && r.submission_status === 'NOT_SUBMITTED')

  if (!name) {
    if (eligible.length === 1) return eligible[0]
    if (eligible.length === 0) throw new Error('No approved application is awaiting manual submission.')
    throw new Error(`${eligible.length} approved applications are awaiting manual submission — name the company or job title.`)
  }

  const needle = name.toLowerCase()
  const matches = eligible.filter(r => r.title.toLowerCase().includes(needle) || (r.client_name ?? '').toLowerCase().includes(needle))
  if (matches.length === 0) throw new Error(`No approved application matching "${name}" is awaiting manual submission.`)
  if (matches.length > 1) throw new Error(`Multiple approved applications match "${name}" — be more specific.`)
  return matches[0]
}

/**
 * "corre o pipeline inbound para X, Y" — requires categories to be named in the same
 * utterance (etapa 1c's redesign made inbound always need explicit categories/keywords; there
 * is no persisted default to fall back to, and decision 9 forbids inventing one here either).
 * Same runs.ts lock as the outbound voice path (tools/sales.ts's runSalesRun) — a
 * voice-triggered inbound run and a concurrent dashboard one can never double-run.
 */
export async function runPipelineInbound(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const categories = extractCategories(userText)
  if (!categories) {
    const text =
      language === 'en'
        ? 'Which categories should I search? For example: "run the inbound pipeline for Software Development, Customer Service".'
        : 'Que categorias devo pesquisar? Por exemplo: "corre o pipeline inbound para Software Development, Customer Service".'
    return { text, model: 'pipeline_run_inbound', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
  }

  try {
    const { summary } = await startRunAndWait({ mode: 'inbound', categories, triggeredBy: 'voice' })
    const s = summary as { total_fetched?: number; total_matched?: number; urgent?: number; high?: number; low?: number }
    const text =
      language === 'en'
        ? `Inbound pipeline complete. ${s.total_fetched ?? 0} fetched, ${s.total_matched ?? 0} matched (${s.urgent ?? 0} urgent, ${s.high ?? 0} high, ${s.low ?? 0} low).`
        : `Pipeline inbound concluído. ${s.total_fetched ?? 0} obtidas, ${s.total_matched ?? 0} correspondidas (${s.urgent ?? 0} urgente, ${s.high ?? 0} alta, ${s.low ?? 0} baixa).`
    return { text, model: 'pipeline_run_inbound', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
  } catch (err) {
    if (err instanceof PipelineError && (err.code === 'RUN_IN_PROGRESS' || err.code === 'QUOTA_EXCEEDED')) {
      return { text: err.message, model: 'pipeline_run_inbound', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
    }
    throw err
  }
}

/**
 * "cancela o pipeline" / "cancela o pipeline inbound" / "cancel the outbound pipeline" — with
 * no mode named, cancels every run currently 'running' (there can be at most one per mode, so
 * at most two). Reports which mode(s) actually had something to cancel; "nothing running" is a
 * normal answer, not an error.
 */
export async function runPipelineCancel(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const mode = extractMode(userText)
  const runs = await listRuns()
  const running = runs.filter(r => r.status === 'running' && (!mode || r.mode === mode))

  if (running.length === 0) {
    const text =
      language === 'en'
        ? mode
          ? `No ${mode} pipeline run is currently running.`
          : 'No pipeline run is currently running.'
        : mode
          ? `Não há nenhum pipeline ${mode} a correr de momento.`
          : 'Não há nenhum pipeline a correr de momento.'
    return { text, model: 'pipeline_cancel', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
  }

  await Promise.all(running.map(r => requestCancel(r.id)))
  const modes = running.map(r => r.mode).join(', ')
  const text =
    language === 'en'
      ? `Cancellation requested for: ${modes}. It will stop at the next checkpoint.`
      : `Cancelamento pedido para: ${modes}. Vai parar no próximo checkpoint.`
  return { text, model: 'pipeline_cancel', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
}

/**
 * "marca a candidatura de [empresa] como submetida" / "mark [company]'s application as
 * submitted" — the second, manual half of inbound's two-step approval (decision 16: ATS
 * submission is always done by hand; this just records that it happened). Server-side
 * eligibility is enforced by inboundActions.ts's own markSubmitted (APPROVED + NOT_SUBMITTED
 * only) regardless of this resolver — findSubmittable filtering to the same set is a courtesy
 * (a precise "no match" answer instead of a raw 409), not the actual gate.
 */
export async function runPipelineMarkSubmitted(userText: string, language: string): Promise<ToolResult> {
  const start = Date.now()
  const opportunity = await findSubmittable(extractName(userText))
  await markSubmitted(opportunity.id, { actorEmail: 'voice' })
  const text =
    language === 'en'
      ? `Marked "${opportunity.title}" as submitted.`
      : `"${opportunity.title}" marcada como submetida.`
  return { text, model: 'pipeline_mark_submitted', inputTokens: 0, outputTokens: 0, durationMs: Date.now() - start }
}
