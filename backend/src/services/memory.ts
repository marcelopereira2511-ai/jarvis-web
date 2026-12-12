import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'

let supabase: SupabaseClient | null = null

function getClient(): SupabaseClient {
  if (supabase) return supabase
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SECRET_KEY not set')
  supabase = createClient(url, key)
  return supabase
}

// ─── Usage logging ────────────────────────────────────────────────────────────

export interface UsageRecord {
  /** null for calls made outside a chat/voice session (the lead pipeline, background jobs). */
  sessionId: string | null
  model: string
  taskType: string
  inputTokens: number
  outputTokens: number
  durationMs: number
  /** null = no known price for this model (never an invented one). */
  costUsd: number | null
  /** Non-token billing units (Whisper seconds, TTS characters). */
  usageUnit?: 'tokens' | 'seconds' | 'characters'
  usageQuantity?: number | null
  errorType?: string
  errorMessage?: string
}

// USD per 1M tokens. Only a fallback: OpenRouter calls log the real cost when it's available.
// claude-sonnet-5.5: OpenRouter catalog, 30 Sep 2026 (prompt $0.000002, completion $0.00001 per token).
const PRICING: Record<string, { input: number; output: number }> = {
  'anthropic/claude-sonnet-4-6':     { input: 3,    output: 15   },
  'anthropic/claude-sonnet-5.5':     { input: 2,    output: 10   },
  'openai/gpt-4o-mini':             { input: 0.15, output: 0.6  },
  'openai/o3-mini':                 { input: 1.1,  output: 4.4  },
  'openai/o3-mini+claude_sonnet':   { input: 4.1,  output: 19.4 },
  'manus_api+claude_sonnet':        { input: 3,    output: 15   },
}

/** USD for a call, or null when the model has no known price. A call with no tokens (an
 *  executor such as mcp_github or manus_api) costs 0 — there is nothing to price. */
export function estimateCost(model: string, inputTokens: number, outputTokens: number): number | null {
  const pricing = PRICING[model]
  if (!pricing) return inputTokens === 0 && outputTokens === 0 ? 0 : null
  return (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000
}

export async function logUsage(record: UsageRecord): Promise<void> {
  const { error } = await getClient().from('jarvis_usage').insert({
    session_id: record.sessionId,
    timestamp: new Date().toISOString(),
    model: record.model,
    task_type: record.taskType,
    input_tokens: record.inputTokens,
    output_tokens: record.outputTokens,
    duration_ms: record.durationMs,
    cost_usd: record.costUsd,
    error_type: record.errorType ?? null,
    error_message: record.errorMessage ?? null,
    ...(record.usageUnit ? { usage_unit: record.usageUnit, usage_quantity: record.usageQuantity ?? null } : {}),
  })

  if (error) throw new Error(`Failed to log usage: ${error.message}`)
}

// ─── Session management ───────────────────────────────────────────────────────

export async function createSession(): Promise<string> {
  const id = randomUUID()
  const { error } = await getClient()
    .from('jarvis_sessions')
    .insert({ id, started_at: new Date().toISOString(), last_active: new Date().toISOString() })

  if (error) throw new Error(`Failed to create session: ${error.message}`)
  return id
}

export async function touchSession(sessionId: string): Promise<void> {
  await getClient()
    .from('jarvis_sessions')
    .update({ last_active: new Date().toISOString() })
    .eq('id', sessionId)
}

export async function saveSummary(sessionId: string, summary: string): Promise<void> {
  const { error } = await getClient()
    .from('jarvis_sessions')
    .update({ summary })
    .eq('id', sessionId)

  if (error) console.error('[Memory] Failed to save session summary:', error.message)
}

// ─── Persistent memory (jarvis_memory) ───────────────────────────────────────

export type MemoryCategory = 'preference' | 'fact' | 'project_state' | 'tool' | 'workflow' | 'conversation_context'

export async function saveMemoryFact(
  key: string,
  value: string,
  category: MemoryCategory = 'fact'
): Promise<void> {
  const { error } = await getClient().from('jarvis_memory').upsert(
    {
      key,
      value,
      category,
      source: 'jarvis',
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  )

  if (error) console.error(`[Memory] Failed to save fact "${key}":`, error.message)
}

export async function loadMemoryContext(): Promise<string> {
  try {
    const { data, error } = await getClient()
      .from('jarvis_memory')
      .select('category, key, value')
      .order('updated_at', { ascending: false })
      .limit(50)

    if (error || !data || data.length === 0) return ''

    const lines = (data as Array<{ category: string; key: string; value: string }>).map(
      row => `[${row.category}] ${row.key}: ${row.value}`
    )
    return lines.join('\n')
  } catch {
    return ''
  }
}

// ─── Session history ─────────────────────────────────────────────────────────

export interface SessionRecord {
  id: string
  started_at: string
  last_active: string
  summary: string | null
}

export async function getRecentSessions(limit = 20): Promise<SessionRecord[]> {
  try {
    const { data, error } = await getClient()
      .from('jarvis_sessions')
      .select('id, started_at, last_active, summary')
      .order('started_at', { ascending: false })
      .limit(limit)
    if (error || !data) return []
    return data as SessionRecord[]
  } catch {
    return []
  }
}

// ─── All-time totals (across all sessions) ───────────────────────────────────

export interface ModelStats {
  /** Sum over priced calls only. */
  cost: number
  tokens: number
  requests: number
  /** Calls recorded without a price (cost_usd null) — not part of `cost`. */
  unpriced: number
  /** Present (always true) when this model's rows are estimates, not measured costs (see isEstimatedModel). */
  estimated?: true
}

/**
 * Rows whose cost was never measured by the provider: the historical `mcp_obsidian` rows (tokens were
 * invented as text length / 4 and priced at the table rate) and composite executors such as
 * `manus_api+claude_sonnet` / `openai/o3-mini+claude_sonnet` (priced from the table, not billed per call).
 * They are summed apart so the ALL-TIME cost is only what was really measured.
 */
export function isEstimatedModel(model: string): boolean {
  return model === 'mcp_obsidian' || model.includes('+')
}

export interface EstimatedTotals {
  cost: number
  tokens: number
  requests: number
}

export interface TotalStats {
  /** Measured cost only: rows from isEstimatedModel models are NOT in here (see `estimated`). */
  totalCost: number
  totalTokens: number
  totalRequests: number
  unpricedRequests: number
  /** Cost, tokens and calls of the estimated rows, kept out of totalCost. */
  estimated: EstimatedTotals
  byModel: Record<string, ModelStats>
}

const EMPTY_TOTALS: TotalStats = {
  totalCost: 0,
  totalTokens: 0,
  totalRequests: 0,
  unpricedRequests: 0,
  estimated: { cost: 0, tokens: 0, requests: 0 },
  byModel: {},
}

type UsageTotalsRow = { cost_usd: number | null; input_tokens: number; output_tokens: number; model: string }

/** Supabase's API returns at most this many rows per request, whatever is asked for. */
export const USAGE_PAGE_SIZE = 1000

/** Every jarvis_usage row, page by page in a stable order; null if any page fails. */
async function readAllUsageRows(): Promise<UsageTotalsRow[] | null> {
  const rows: UsageTotalsRow[] = []
  for (let from = 0; ; from += USAGE_PAGE_SIZE) {
    const { data, error } = await getClient()
      .from('jarvis_usage')
      .select('cost_usd, input_tokens, output_tokens, model')
      .order('id', { ascending: true })
      .range(from, from + USAGE_PAGE_SIZE - 1)
    if (error || !data) return null
    rows.push(...(data as UsageTotalsRow[]))
    if (data.length < USAGE_PAGE_SIZE) return rows
  }
}

export async function loadTotalStats(): Promise<TotalStats> {
  try {
    const rows = await readAllUsageRows()
    if (!rows) return EMPTY_TOTALS

    const byModel: Record<string, ModelStats> = {}
    const estimated: EstimatedTotals = { cost: 0, tokens: 0, requests: 0 }
    let measuredCost = 0

    for (const row of rows) {
      const key = row.model ?? 'unknown'
      const isEstimate = isEstimatedModel(key)
      const tokens = (row.input_tokens ?? 0) + (row.output_tokens ?? 0)
      if (!byModel[key]) byModel[key] = { cost: 0, tokens: 0, requests: 0, unpriced: 0, ...(isEstimate ? { estimated: true as const } : {}) }
      if (row.cost_usd === null) byModel[key].unpriced += 1
      else byModel[key].cost += row.cost_usd
      byModel[key].tokens += tokens
      byModel[key].requests += 1
      if (isEstimate) {
        estimated.cost += row.cost_usd ?? 0
        estimated.tokens += tokens
        estimated.requests += 1
      } else {
        measuredCost += row.cost_usd ?? 0
      }
    }

    return {
      totalCost: measuredCost,
      totalTokens: rows.reduce((s, r) => s + (r.input_tokens ?? 0) + (r.output_tokens ?? 0), 0),
      totalRequests: rows.length,
      unpricedRequests: rows.filter(r => r.cost_usd === null).length,
      estimated,
      byModel,
    }
  } catch {
    return EMPTY_TOTALS
  }
}

// ─── In-session state ─────────────────────────────────────────────────────────

interface ConversationEntry {
  user: string
  assistant: string
}

let interactionCount = 0
const conversationBuffer: ConversationEntry[] = []
let _memoryContext = ''

export function getMemoryContext(): string {
  return _memoryContext
}

export function setMemoryContext(ctx: string): void {
  _memoryContext = ctx
}

export function recordInteraction(user: string, assistant: string): number {
  conversationBuffer.push({ user, assistant })
  if (conversationBuffer.length > 20) conversationBuffer.shift()
  interactionCount++
  return interactionCount
}

// Trigger every SUMMARY_INTERVAL interactions (default: 5, configurable via env)
const SUMMARY_INTERVAL = Number(process.env.JARVIS_SUMMARY_INTERVAL) || 5

export function shouldAutoSummarize(): boolean {
  return interactionCount > 0 && interactionCount % SUMMARY_INTERVAL === 0
}

export function getInteractionCount(): number {
  return interactionCount
}

export function hasUnsavedInteractions(): boolean {
  return interactionCount > 0 && interactionCount % SUMMARY_INTERVAL !== 0
}

export function getConversationBuffer(): ConversationEntry[] {
  return [...conversationBuffer]
}
