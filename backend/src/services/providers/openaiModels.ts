import axios from 'axios'

// OpenAI chat models for the model selector: the list comes from OpenAI's own API (GET
// /v1/models with OPENAI_API_KEY), never from OpenRouter. Cached 24h; a failed read returns
// null and the selector falls back to AUTO. /v1/models has no prices or display names.

const MODELS_URL = 'https://api.openai.com/v1/models'
export const OPENAI_CATALOG_TTL_MS = 24 * 60 * 60 * 1000
const OPENAI_RETRY_AFTER_FAILURE_MS = 60_000
const REQUEST_TIMEOUT_MS = 10_000

/** Chat-capable ids only (rule approved 1 Oct 2026). */
const CHAT_PREFIX = /^(gpt-|o\d|chatgpt-)/
const EXCLUDED_PARTS = [
  'tts', 'whisper', 'transcribe', 'realtime', 'audio', 'image', 'embedding', 'moderation', 'search',
  'diarize', 'live', 'instruct', 'davinci', 'babbage', 'codex', 'cyber', 'rosalind', 'preview',
]
const PRO_VARIANT = /-pro(-|$)/
/** Dated snapshots (gpt-4o-2024-08-06, gpt-4-0613) only show under "see all". */
const DATED_SNAPSHOT = /-(\d{4}-\d{2}-\d{2}|\d{4})$/

export function isOpenAIChatModel(id: string): boolean {
  if (!CHAT_PREFIX.test(id)) return false
  if (PRO_VARIANT.test(id)) return false
  return !EXCLUDED_PARTS.some(part => id.includes(part))
}

export function isDatedSnapshot(id: string): boolean {
  return DATED_SNAPSHOT.test(id)
}

/** Shown first, in this order (Marcelo's ChatGPT picker + the models Jarvis already uses). */
export const OPENAI_FEATURED_IDS = [
  'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna',
  'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5',
  'gpt-4o-mini', 'o3-mini',
] as const

export interface OpenAIPrice {
  /** USD per 1M tokens, standard tier, short context (<= 272K input tokens). */
  input: number
  cachedInput: number
  output: number
  promo?: string
}

export const OPENAI_PRICE_SOURCE = 'OpenAI official price table, 30 Sep 2026'
/** Above this many input tokens the short-context price no longer applies: cost n/a. */
export const OPENAI_SHORT_CONTEXT_MAX_INPUT = 272_000

export const OPENAI_PRICES: Record<string, OpenAIPrice> = {
  'gpt-6-astra': { input: 10.0, cachedInput: 1.0, output: 50.0 },
  'gpt-6.1-sol': { input: 2.0, cachedInput: 0.1, output: 10.0 },
  'gpt-6-sol': { input: 2.0, cachedInput: 0.2, output: 10.0 },
  'gpt-6-luna': { input: 0.1, cachedInput: 0.01, output: 0.5 },
  'gpt-5.6-sol': { input: 4.0, cachedInput: 0.4, output: 20.0, promo: 'promotional price, guaranteed at least until 21 Nov 2026' },
  'gpt-5.6-terra': { input: 2.0, cachedInput: 0.2, output: 12.0 },
  'gpt-5.6-luna': { input: 0.2, cachedInput: 0.02, output: 1.2 },
  'gpt-5.5': { input: 5.0, cachedInput: 0.5, output: 30.0 },
  'gpt-4o-mini': { input: 0.15, cachedInput: 0.075, output: 0.6 },
  'o3-mini': { input: 1.1, cachedInput: 0.55, output: 4.4 },
}

/** USD for one call from the price table, or null (price n/a, or past the short context). */
export function openAICost(model: string, inputTokens: number, cachedInputTokens: number, outputTokens: number): number | null {
  const price = OPENAI_PRICES[model]
  if (!price || inputTokens > OPENAI_SHORT_CONTEXT_MAX_INPUT) return null
  const cached = Math.min(cachedInputTokens, inputTokens)
  return ((inputTokens - cached) * price.input + cached * price.cachedInput + outputTokens * price.output) / 1_000_000
}

export interface OpenAIModelEntry {
  id: string
  created: number | null
}

let cached: { at: number; value: Promise<OpenAIModelEntry[] | null> } | null = null

async function fetchOpenAIModels(): Promise<OpenAIModelEntry[] | null> {
  const key = process.env.OPENAI_API_KEY
  if (!key) return null
  try {
    const res = await axios.get<unknown>(MODELS_URL, { headers: { Authorization: `Bearer ${key}` }, timeout: REQUEST_TIMEOUT_MS })
    const data = (res.data as { data?: unknown } | null)?.data
    if (!Array.isArray(data)) {
      console.error('[OpenAIModels] unexpected response shape (no data array)')
      return null
    }
    return data
      .filter((m): m is { id: string; created?: unknown } => !!m && typeof (m as { id?: unknown }).id === 'string')
      .map(m => ({ id: m.id, created: typeof m.created === 'number' ? m.created : null }))
  } catch (err) {
    const status = axios.isAxiosError(err) ? (err.response?.status ?? err.code ?? 'network') : 'unexpected'
    console.error(`[OpenAIModels] model list unavailable (${status})`)
    return null
  }
}

/** Every id OpenAI lists for this key (unfiltered), cached 24h; null when unreadable. */
export async function getOpenAIModels(nowMs: number = Date.now()): Promise<OpenAIModelEntry[] | null> {
  if (cached) {
    const age = nowMs - cached.at
    const value = await cached.value
    if (value && age < OPENAI_CATALOG_TTL_MS) return value
    if (!value && age < OPENAI_RETRY_AFTER_FAILURE_MS) return null
  }
  const value = fetchOpenAIModels()
  cached = { at: nowMs, value }
  return value
}

export function resetOpenAIModelsCache(): void {
  cached = null
}
