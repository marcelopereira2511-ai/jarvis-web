import axios from 'axios'
import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { getQuotaStatus } from './agents/marketing/adapters/remotive'
import { getSourceQuotaStatus, SOURCE_QUOTAS } from './agents/marketing/sourceQuota'

// Usage/credit read-outs for the HUD cost tracker's TOOLS section. Every provider call happens
// here, server-side: keys never leave the backend and are never logged (errors are logged by
// HTTP status / error code only). Each service is cached for at least MIN_REFRESH_MS, so no
// amount of frontend refreshing can call a provider more than once a minute.

export type ToolId = 'firecrawl' | 'tavily' | 'manus' | 'openrouter' | 'remotive' | 'himalayas' | 'jobicy' | 'openai' | 'overheid'

export type UnavailableReason = 'missing_key' | 'rate_limited' | 'auth_error' | 'unexpected_response' | 'error'

/**
 * Why a call failed, finer than `reason`, for the HUD: 401 = the key was rejected, 403 = the key has no
 * permission, network = no response at all, unknown = anything else (a 5xx, an unexpected error).
 * Only set for failed calls that reached the provider or tried to.
 */
export type FailureDetail = 'key_rejected' | 'no_permission' | 'network' | 'unknown'

export interface ToolUsage {
  id: ToolId
  label: string
  status: 'ok' | 'unavailable' | 'info'
  reason: UnavailableReason | null
  /** Finer cause of an `error` / `auth_error` failure (see FailureDetail); null otherwise. */
  detail: FailureDetail | null
  /** HTTP status of the provider's answer, when there was one. */
  http_status: number | null
  /** The provider's own error code when it looks like an identifier (e.g. unauthenticated); never free text. */
  error_code: string | null
  unit: 'credits' | 'usd' | 'requests' | null
  /** Consumed in the period (null when the provider doesn't say). */
  used: number | null
  /** Maximum for the period (null = no limit / not reported). */
  limit: number | null
  /** Left before `limit` (or the balance, when the provider reports a balance, not usage). */
  remaining: number | null
  /** Real account balance, when a separate account-level endpoint reports it. */
  account_balance: number | null
  period: string | null
  /** Inbound sources only: when the rolling quota window ends (ISO); null = no window open (quota free). */
  resets_at: string | null
  /** Inbound sources only: "reset 17:09" / "reset amanhã 17:09" (Lisbon time) or "livre"; null for every other tool. */
  reset_label: string | null
  note: string | null
  fetched_at: string
}

export const MIN_REFRESH_MS = 60_000
const REQUEST_TIMEOUT_MS = 8_000

const FIRECRAWL_URL = 'https://api.firecrawl.dev/v2/team/credit-usage'
const TAVILY_URL = 'https://api.tavily.com/usage'
const MANUS_URL = 'https://api.manus.ai/v2/usage.availableCredits'
const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key'
const OPENROUTER_CREDITS_URL = 'https://openrouter.ai/api/v1/credits'

// jarvis_usage.model values written by direct OpenAI API calls (gpt.ts, whisper.ts, tts.ts).
// The router's classifier logs the same 'openai/gpt-4o-mini' id but goes through OpenRouter
// (task_type 'router'), so those rows are excluded.
export const OPENAI_DIRECT_MODELS = ['openai/gpt-4o-mini', 'openai/o3-mini', 'gpt-4o-mini', 'o3-mini', 'whisper-1', 'tts-1']
export const OPENROUTER_TASK_TYPES_WITH_OPENAI_IDS = ['router']

const OVERHEID_NOTE = 'overheid.io: free plan (10,000-document sample, refreshed monthly)'

type Json = Record<string, unknown>

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function obj(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
}

function base(id: ToolId, label: string): ToolUsage {
  return {
    id, label, status: 'ok', reason: null, detail: null, http_status: null, error_code: null, unit: null, used: null, limit: null, remaining: null,
    account_balance: null, period: null, resets_at: null, reset_label: null, note: null, fetched_at: new Date().toISOString(),
  }
}

function unavailable(
  id: ToolId,
  label: string,
  reason: UnavailableReason,
  failure: Partial<Pick<ToolUsage, 'detail' | 'http_status' | 'error_code'>> = {}
): ToolUsage {
  return { ...base(id, label), status: 'unavailable', reason, ...failure }
}

function reasonOf(err: unknown): UnavailableReason {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status
    if (status === 429) return 'rate_limited'
    if (status === 401 || status === 403) return 'auth_error'
  }
  return 'error'
}

/**
 * HTTP status, API error code and a cause label for a failed provider call. Only identifiers and numbers
 * leave this function: never the key, the message or the response body.
 */
function failureOf(err: unknown): Pick<ToolUsage, 'detail' | 'http_status' | 'error_code'> {
  if (!axios.isAxiosError(err)) return { detail: 'unknown', http_status: null, error_code: null }
  const status = err.response?.status ?? null
  const body = obj(err.response?.data)
  const error_code = body ? errorCodeOf(body) : null
  if (status === null) return { detail: 'network', http_status: null, error_code: null }
  if (status === 401) return { detail: 'key_rejected', http_status: status, error_code }
  if (status === 403) return { detail: 'no_permission', http_status: status, error_code }
  return { detail: 'unknown', http_status: status, error_code }
}

class UnexpectedResponse extends Error {
  constructor(readonly status: number | null, readonly body: unknown) {
    super('unexpected response shape')
  }
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
const MAX_LOGGED_KEYS = 12

/** An API error code only when it looks like an identifier (permission_denied), never free text. */
function errorCodeOf(body: Json): string | null {
  const nested = obj(body.error)
  const candidates = [body.code, body.error_code, nested?.code, nested?.type, body.error]
  const code = candidates.find(c => typeof c === 'string' && IDENTIFIER.test(c))
  return typeof code === 'string' ? code : null
}

/** Safe shape summary: top-level key names and an error code. Never values or the body. */
function describeBody(data: unknown): string {
  const body = obj(data)
  if (!body) return data === undefined || data === null ? 'body=empty' : 'body=non-object'
  const keys = Object.keys(body).slice(0, MAX_LOGGED_KEYS)
  const code = errorCodeOf(body)
  return `keys=[${keys.join(',')}]${code ? ` code=${code}` : ''}`
}

/** Service, HTTP status, top-level key names, API error code: never the key or any value. */
function logFailure(id: ToolId, err: unknown): void {
  if (err instanceof UnexpectedResponse) {
    console.error(`[ToolUsage] ${id} unexpected response (status ${err.status ?? 'n/a'}, ${describeBody(err.body)})`)
    return
  }
  if (axios.isAxiosError(err)) {
    const status = err.response?.status
    const detail = status ? `status ${status}, ${describeBody(err.response?.data)}` : `network ${err.code ?? 'error'}`
    console.error(`[ToolUsage] ${id} unavailable (${detail})`)
    return
  }
  console.error(`[ToolUsage] ${id} unavailable (unexpected error)`)
}

interface JsonResponse {
  status: number
  body: Json
}

async function getJson(url: string, headers: Record<string, string>): Promise<JsonResponse> {
  const res = await axios.get<unknown>(url, { headers, timeout: REQUEST_TIMEOUT_MS })
  const body = obj(res.data)
  if (!body) throw new UnexpectedResponse(res.status ?? null, res.data)
  return { status: res.status, body }
}

function unexpected(res: JsonResponse): UnexpectedResponse {
  return new UnexpectedResponse(res.status, res.body)
}

async function guarded(id: ToolId, label: string, run: () => Promise<ToolUsage>): Promise<ToolUsage> {
  try {
    return await run()
  } catch (err) {
    logFailure(id, err)
    if (err instanceof UnexpectedResponse) return unavailable(id, label, 'unexpected_response', { http_status: err.status })
    const reason = reasonOf(err)
    // A 429 is already its own reason; the finer cause is for the failures the reason lumps together.
    return unavailable(id, label, reason, reason === 'rate_limited' ? { http_status: 429 } : failureOf(err))
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "17 Sep – 17 Oct 2026" (year once when both ends share it); UTC, as the provider reports it.
 *  An unparseable date gives null rather than the raw string. */
export function formatPeriod(startIso: string, endIso: string): string | null {
  const start = new Date(startIso)
  const end = new Date(endIso)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null
  const day = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
  return start.getUTCFullYear() === end.getUTCFullYear()
    ? `${day(start)} – ${day(end)} ${end.getUTCFullYear()}`
    : `${day(start)} ${start.getUTCFullYear()} – ${day(end)} ${end.getUTCFullYear()}`
}

/** v2 answers camelCase; the v1 snake_case names are accepted too, with or without `data`. */
function pickNumber(data: Json, camel: string, snake: string): number | null {
  return num(data[camel]) ?? num(data[snake])
}

function pickString(data: Json, camel: string, snake: string): string | null {
  const value = data[camel] ?? data[snake]
  return typeof value === 'string' ? value : null
}

async function fetchFirecrawl(): Promise<ToolUsage> {
  const id: ToolId = 'firecrawl'
  const label = 'FIRECRAWL'
  const key = process.env.FIRECRAWL_API_KEY
  if (!key) return unavailable(id, label, 'missing_key')
  return guarded(id, label, async () => {
    const res = await getJson(FIRECRAWL_URL, { Authorization: `Bearer ${key}` })
    const data = obj(res.body.data) ?? res.body
    const remaining = pickNumber(data, 'remainingCredits', 'remaining_credits')
    const plan = pickNumber(data, 'planCredits', 'plan_credits')
    if (remaining === null && plan === null) throw unexpected(res)
    const start = pickString(data, 'billingPeriodStart', 'billing_period_start')
    const end = pickString(data, 'billingPeriodEnd', 'billing_period_end')
    return {
      ...base(id, label),
      unit: 'credits',
      used: remaining !== null && plan !== null ? Math.max(0, plan - remaining) : null,
      limit: plan,
      remaining,
      period: start && end ? formatPeriod(start, end) : null,
      note: 'packs and auto-recharge not included',
    }
  })
}

async function fetchTavily(): Promise<ToolUsage> {
  const id: ToolId = 'tavily'
  const label = 'TAVILY'
  const key = process.env.TAVILY_API_KEY
  if (!key) return unavailable(id, label, 'missing_key')
  return guarded(id, label, async () => {
    const res = await getJson(TAVILY_URL, { Authorization: `Bearer ${key}` })
    const account = obj(res.body.account)
    const keyUsage = obj(res.body.key)
    const planUsage = num(account?.plan_usage)
    const planLimit = num(account?.plan_limit)
    const used = planUsage ?? num(keyUsage?.usage)
    if (used === null) throw unexpected(res)
    const limit = planUsage !== null ? planLimit : num(keyUsage?.limit)
    const paygoUsage = num(account?.paygo_usage)
    const paygoLimit = num(account?.paygo_limit)
    return {
      ...base(id, label),
      unit: 'credits',
      used,
      limit,
      period: planUsage !== null ? 'plan' : 'key',
      note: paygoUsage !== null ? `pay-as-you-go: ${paygoUsage}${paygoLimit !== null ? `/${paygoLimit}` : ''}` : null,
    }
  })
}

async function fetchManus(): Promise<ToolUsage> {
  const id: ToolId = 'manus'
  const label = 'MANUS'
  const key = process.env.MANUS_API_KEY
  if (!key) return unavailable(id, label, 'missing_key')
  return guarded(id, label, async () => {
    const res = await getJson(MANUS_URL, { 'x-manus-api-key': key })
    // Real responses carry total_credits at the top level (no `data` wrapper); the documented
    // `data.total_credits` shape is still accepted.
    const data = obj(res.body.data)
    const total = num(res.body.total_credits) ?? num(data?.total_credits)
    if (res.body.ok === false || total === null) throw unexpected(res)
    const monthly = num(res.body.pro_monthly_credits) ?? num(data?.pro_monthly_credits)
    return {
      ...base(id, label),
      unit: 'credits',
      remaining: total,
      limit: monthly !== null && monthly > 0 ? monthly : null,
      note: 'balance',
    }
  })
}

/** limit_reset decides which usage counter the limit applies to; null = a lifetime (total) limit. */
const OPENROUTER_WINDOWS: Record<string, { field: string; period: string }> = {
  total: { field: 'usage', period: 'KEY TOTAL' },
  monthly: { field: 'usage_monthly', period: 'THIS MONTH' },
  weekly: { field: 'usage_weekly', period: 'THIS WEEK' },
  daily: { field: 'usage_daily', period: 'TODAY' },
}

async function fetchOpenRouter(): Promise<ToolUsage> {
  const id: ToolId = 'openrouter'
  const label = 'OPENROUTER'
  const key = process.env.OPENROUTER_API_KEY
  if (!key) return unavailable(id, label, 'missing_key')
  return guarded(id, label, async () => {
    const res = await getJson(OPENROUTER_KEY_URL, { Authorization: `Bearer ${key}` })
    const data = obj(res.body.data)
    if (!data) throw unexpected(res)
    const reset = data.limit_reset ?? 'total'
    const window = typeof reset === 'string' ? OPENROUTER_WINDOWS[reset] : undefined
    const used = window ? num(data[window.field]) : null
    if (!window || used === null) throw unexpected(res)
    const usage: ToolUsage = {
      ...base(id, label),
      unit: 'usd',
      used,
      limit: num(data.limit),
      remaining: num(data.limit_remaining),
      period: window.period,
    }
    const balance = await readOpenRouterBalance()
    return balance === null ? usage : { ...usage, account_balance: balance }
  })
}

/** Account balance needs OPENROUTER_MANAGEMENT_KEY (the normal key gets 403). Optional: any
 *  failure here only drops the balance, never the monthly usage line. */
async function readOpenRouterBalance(): Promise<number | null> {
  const managementKey = process.env.OPENROUTER_MANAGEMENT_KEY
  if (!managementKey) return null
  try {
    const res = await getJson(OPENROUTER_CREDITS_URL, { Authorization: `Bearer ${managementKey}` })
    const data = obj(res.body.data)
    const credits = num(data?.total_credits)
    const spent = num(data?.total_usage)
    return credits !== null && spent !== null ? credits - spent : null
  } catch (err) {
    logFailure('openrouter', err)
    return null
  }
}

const LISBON = 'Europe/Lisbon'
const HOUR_MS = 60 * 60 * 1000

function lisbonDay(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: LISBON })
}

/** "reset 17:09" (Lisbon time), "reset amanhã 17:09" when that is not today in Lisbon, "livre" when no window is
 *  open. An unparseable date gives null rather than a made-up time. */
export function formatResetLabel(resetsAt: string | null, now: Date = new Date()): string | null {
  if (resetsAt === null) return 'livre'
  const at = new Date(resetsAt)
  if (Number.isNaN(at.getTime())) return null
  const time = at.toLocaleTimeString('pt-PT', { timeZone: LISBON, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return lisbonDay(at) === lisbonDay(now) ? `reset ${time}` : `reset amanhã ${time}`
}

/** "24h" / "1h": the length of a source's rolling quota window. */
function windowLabel(windowMs: number): string {
  return `${windowMs / HOUR_MS}h`
}

interface WindowedQuota {
  used: number
  limit: number
  resets_at: string | null
}

function quotaUsage(id: ToolId, label: string, windowMs: number, quota: WindowedQuota): ToolUsage {
  return {
    ...base(id, label),
    unit: 'requests',
    used: quota.used,
    limit: quota.limit,
    period: windowLabel(windowMs),
    resets_at: quota.resets_at,
    reset_label: formatResetLabel(quota.resets_at),
  }
}

async function fetchRemotive(): Promise<ToolUsage> {
  const id: ToolId = 'remotive'
  const label = 'REMOTIVE'
  return guarded(id, label, async () => quotaUsage(id, label, SOURCE_QUOTAS.remotive.windowMs, await getQuotaStatus()))
}

/** Himalayas and Jobicy: read-only reading of their api_rate_limits row (never creates or resets it). */
function fetchSourceQuota(source: 'himalayas' | 'jobicy', label: string): () => Promise<ToolUsage> {
  return () => guarded(source, label, async () => quotaUsage(source, label, SOURCE_QUOTAS[source].windowMs, await getSourceQuotaStatus(source)))
}

let supabase: SupabaseClient | null = null

function getSupabaseClient(): SupabaseClient {
  if (supabase) return supabase
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SECRET_KEY not set')
  supabase = createClient(url, key)
  return supabase
}

function startOfMonthUtc(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
}

/** OpenAI's real spend (other apps, the dashboard) is not readable with a normal key, so this is
 *  only what Jarvis itself logged this month — no limit, no bar. */
async function fetchOpenAI(now: Date): Promise<ToolUsage> {
  const id: ToolId = 'openai'
  const label = 'OPENAI'
  return guarded(id, label, async () => {
    const { data, error } = await getSupabaseClient()
      .from('jarvis_usage')
      .select('cost_usd')
      // Fixed direct-call models, plus any OpenAI model picked in the HUD selector (its rows carry
      // task_type model_override and a bare OpenAI id; OpenRouter picks always contain a "/").
      .or(`model.in.(${OPENAI_DIRECT_MODELS.map(m => `"${m}"`).join(',')}),and(task_type.eq.model_override,model.not.like.*/*)`)
      .not('task_type', 'in', `(${OPENROUTER_TASK_TYPES_WITH_OPENAI_IDS.join(',')})`)
      .gte('timestamp', startOfMonthUtc(now))
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as { cost_usd: number | null }[]
    const priced = rows.filter(row => typeof row.cost_usd === 'number')
    const spent = priced.reduce((sum, row) => sum + (row.cost_usd as number), 0)
    const unpriced = rows.length - priced.length
    return {
      ...base(id, label),
      unit: 'usd',
      used: spent,
      limit: null,
      period: 'this month, tracked by Jarvis only',
      note: unpriced > 0 ? `${unpriced} calls without price` : null,
    }
  })
}

function overheidInfo(): ToolUsage {
  return { ...base('overheid', 'OVERHEID.IO'), status: 'info', note: OVERHEID_NOTE }
}

const FETCHERS: Record<Exclude<ToolId, 'overheid'>, (now: Date) => Promise<ToolUsage>> = {
  firecrawl: fetchFirecrawl,
  tavily: fetchTavily,
  manus: fetchManus,
  openrouter: fetchOpenRouter,
  remotive: fetchRemotive,
  himalayas: fetchSourceQuota('himalayas', 'HIMALAYAS'),
  jobicy: fetchSourceQuota('jobicy', 'JOBICY'),
  openai: fetchOpenAI,
}

const cache = new Map<ToolId, { at: number; value: Promise<ToolUsage> }>()

function cached(id: Exclude<ToolId, 'overheid'>, nowMs: number): Promise<ToolUsage> {
  const hit = cache.get(id)
  if (hit && nowMs - hit.at < MIN_REFRESH_MS) return hit.value
  const value = FETCHERS[id](new Date(nowMs))
  cache.set(id, { at: nowMs, value })
  return value
}

/** Every tool's usage; each provider is queried at most once per MIN_REFRESH_MS. */
export async function getToolUsage(nowMs: number = Date.now()): Promise<ToolUsage[]> {
  const ids = Object.keys(FETCHERS) as Exclude<ToolId, 'overheid'>[]
  const results = await Promise.all(ids.map(id => cached(id, nowMs)))
  return [...results, overheidInfo()]
}

export function resetToolUsageCache(): void {
  cache.clear()
}
