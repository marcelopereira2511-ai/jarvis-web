import { createClient, SupabaseClient } from '@supabase/supabase-js'

// Per-source request quota, persisted in `api_rate_limits` (one row per service: service,
// request_count, window_start — the same table Remotive's adapter already uses). Limit and window
// are configured per source below; no schema change. FAIL-CLOSED, exactly like the Remotive
// adapter's canMakeRequest: any error reading or writing the row blocks the request, because
// skipping a request costs nothing while an unverifiable one risks the source revoking access.

const RATE_LIMIT_TABLE = 'api_rate_limits'
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export type InboundSource = 'remotive' | 'himalayas' | 'jobicy'

export interface SourceQuotaConfig {
  limit: number
  windowMs: number
}

export const SOURCE_QUOTAS: Record<InboundSource, SourceQuotaConfig> = {
  remotive: { limit: 4, windowMs: DAY_MS },
  himalayas: { limit: 4, windowMs: DAY_MS },
  jobicy: { limit: 1, windowMs: HOUR_MS },
}

export interface SourceQuotaStatus {
  source: InboundSource
  used: number
  limit: number
  /** When the current window ends; null when no window is open (nothing used). */
  resets_at: string | null
  blocked: boolean
}

type QuotaReading = Pick<SourceQuotaStatus, 'used' | 'limit' | 'resets_at'>

interface RateLimitRow {
  request_count: number
  window_start: string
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

/**
 * Read-only reading of one source's quota — never creates, resets or increments the row.
 * Throws when the row cannot be read; checkSourceQuotas turns that into a blocked source.
 */
export async function getSourceQuotaStatus(source: InboundSource): Promise<QuotaReading> {
  const { limit, windowMs } = SOURCE_QUOTAS[source]
  const { data, error } = await getSupabaseClient()
    .from(RATE_LIMIT_TABLE)
    .select('request_count, window_start')
    .eq('service', source)
    .maybeSingle()
  if (error) throw new Error(`[Marketing] Failed to read ${source} quota: ${error.message}`)

  if (!data) return { used: 0, limit, resets_at: null }

  const row = data as RateLimitRow
  const resetsAt = new Date(row.window_start).getTime() + windowMs
  if (Date.now() >= resetsAt) return { used: 0, limit, resets_at: null }
  return { used: row.request_count, limit, resets_at: new Date(resetsAt).toISOString() }
}

/** Status for every given source in parallel; a source whose quota cannot be read is reported
 *  blocked (fail closed) with the failure logged — one unreadable row never hides the others. */
export async function checkSourceQuotas(
  sources: InboundSource[],
  readStatus: (source: InboundSource) => Promise<QuotaReading> = getSourceQuotaStatus
): Promise<SourceQuotaStatus[]> {
  return Promise.all(
    sources.map(async (source): Promise<SourceQuotaStatus> => {
      try {
        const { used, limit, resets_at } = await readStatus(source)
        return { source, used, limit, resets_at, blocked: limit - used <= 0 }
      } catch (err) {
        console.error(`[Marketing] ${source} quota check failed — failing closed:`, err instanceof Error ? err.message : err)
        return { source, used: 0, limit: SOURCE_QUOTAS[source].limit, resets_at: null, blocked: true }
      }
    })
  )
}

/**
 * Reserves ONE request against a source's quota before it is sent: true = go ahead (the attempt
 * is already counted, whether or not it later succeeds), false = quota exhausted. FAIL-CLOSED like
 * the Remotive adapter: any read/write error returns false, because skipping a request costs
 * nothing while an uncounted one risks the source revoking access.
 */
export async function reserveSourceRequest(source: InboundSource): Promise<boolean> {
  const { limit, windowMs } = SOURCE_QUOTAS[source]
  try {
    const client = getSupabaseClient()
    const { data, error } = await client.from(RATE_LIMIT_TABLE).select('request_count, window_start').eq('service', source).maybeSingle()
    if (error) throw new Error(error.message)

    const now = new Date().toISOString()
    const row = data as RateLimitRow | null
    const windowOpen = row !== null && Date.now() - new Date(row.window_start).getTime() < windowMs

    if (!row) {
      const { error: insertError } = await client.from(RATE_LIMIT_TABLE).insert({ service: source, request_count: 1, window_start: now })
      if (insertError) throw new Error(insertError.message)
      return true
    }
    if (!windowOpen) {
      const { error: resetError } = await client.from(RATE_LIMIT_TABLE).update({ request_count: 1, window_start: now }).eq('service', source)
      if (resetError) throw new Error(resetError.message)
      return true
    }
    if (row.request_count >= limit) return false

    const { error: updateError } = await client.from(RATE_LIMIT_TABLE).update({ request_count: row.request_count + 1 }).eq('service', source)
    if (updateError) throw new Error(updateError.message)
    return true
  } catch (err) {
    console.error(`[Marketing] ${source} quota reservation failed — failing closed:`, err instanceof Error ? err.message : err)
    return false
  }
}
