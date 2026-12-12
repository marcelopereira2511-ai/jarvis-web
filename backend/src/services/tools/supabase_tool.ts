import { createClient } from '@supabase/supabase-js'
import type { ToolResult } from './gpt'

type SupabaseOp = 'memory' | 'usage' | 'sessions'

function getClient() {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SECRET_KEY not set')
  return createClient(url, key)
}

function detectOp(text: string): SupabaseOp {
  const lower = text.toLowerCase()
  if (/\b(usage|cost|tokens?|gastos?|custo|model|spending)\b/.test(lower)) return 'usage'
  if (/\b(sessions?|sessão|sessoes|histórico|activity)\b/.test(lower)) return 'sessions'
  return 'memory'
}

async function queryMemory(): Promise<string> {
  const { data, error } = await getClient()
    .from('jarvis_memory')
    .select('category, key, value, source')
    .order('updated_at', { ascending: false })
    .limit(15)
  if (error) throw new Error(`Supabase memory query failed: ${error.message}`)
  if (!data?.length) return 'No persistent memory entries found.'
  return data
    .map(r => `[${r.category}] ${r.key}: ${r.value} (source: ${r.source})`)
    .join('\n')
}

async function queryUsage(): Promise<string> {
  const { data, error } = await getClient()
    .from('jarvis_usage')
    .select('model, cost_usd, input_tokens, output_tokens, timestamp')
    .order('timestamp', { ascending: false })
    .limit(20)
  if (error) throw new Error(`Supabase usage query failed: ${error.message}`)
  if (!data?.length) return 'No usage records found.'
  const totalCost = data.reduce((s, r) => s + (r.cost_usd ?? 0), 0)
  const totalTokens = data.reduce((s, r) => s + (r.input_tokens ?? 0) + (r.output_tokens ?? 0), 0)
  const unpriced = data.filter(r => r.cost_usd === null).length
  const unpricedNote = unpriced > 0 ? ` (${unpriced} calls without price)` : ''
  return `Last ${data.length} calls — total cost: $${totalCost.toFixed(4)}${unpricedNote}, tokens: ${totalTokens}\n` +
    data.map(r => `• ${r.model} | ${r.cost_usd === null ? 'n/a' : `$${r.cost_usd.toFixed(5)}`} | ${(r.input_tokens ?? 0) + (r.output_tokens ?? 0)} tokens`).join('\n')
}

async function querySessions(): Promise<string> {
  const { data, error } = await getClient()
    .from('jarvis_sessions')
    .select('id, started_at, last_active, summary')
    .order('last_active', { ascending: false })
    .limit(5)
  if (error) throw new Error(`Supabase sessions query failed: ${error.message}`)
  if (!data?.length) return 'No sessions found.'
  return data
    .map(r => `Session ${r.id.slice(0, 8)}… | started: ${new Date(r.started_at).toLocaleString('en-GB')} | ${r.summary ?? 'no summary'}`)
    .join('\n')
}

export async function runSupabase(userText: string, _language: string): Promise<ToolResult> {
  const start = Date.now()
  const op = detectOp(userText)

  const responseText = op === 'usage'
    ? await queryUsage()
    : op === 'sessions'
      ? await querySessions()
      : await queryMemory()

  return {
    text: responseText,
    model: 'mcp_supabase',
    // No model call happens here: 0 tokens (text length / 4 used to be logged as if it were).
    inputTokens: 0,
    outputTokens: 0,
    durationMs: Date.now() - start,
  }
}
