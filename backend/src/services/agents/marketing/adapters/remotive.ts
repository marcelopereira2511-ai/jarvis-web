import axios from 'axios'
import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { OpportunityRaw } from '../tracker'
import { normalizeEmploymentType } from '../normalize'
import { failureKind } from '../failureKind'

// First real fetch adapter for Agent 3 (M3-A2). Remotive's public API
// (https://remotive.com/api-documentation) — no OAuth, no key, no approval.

const REMOTIVE_API_URL = 'https://remotive.com/api/remote-jobs'

// Remotive's own terms ask for at most ~4 requests/day ("we advise max. 4
// times a day... excessive requests will be blocked" — from the API's own
// "0-legal-notice" response field). The API does not enforce this itself, so
// this is a hard limit on our side only: go over it and Remotive can revoke
// API access outright, which would break every future run, not just this one.
const MAX_REQUESTS_PER_DAY = 4
const RATE_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000

// Post-M3-A2 revision: this limit used to be an in-memory counter, reset on
// every process restart — which meant it did NOT actually protect against
// exceeding the real daily limit across dev's frequent `tsx watch` restarts.
// Persisted in Supabase instead (table `api_rate_limits`, one row per
// service) so the count survives restarts. Each marketing module defines its
// own private Supabase client (tracker.ts/deduplicator.ts's established
// convention) rather than sharing one across files.
const RATE_LIMIT_TABLE = 'api_rate_limits'
const RATE_LIMIT_SERVICE = 'remotive'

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

// Verified against a real call before writing this adapter (per the brief's
// own instruction not to assume): `employment-type=contract` /
// `employment-type=contract,freelance` is silently ignored by Remotive's live
// API — a query with and without it returns byte-identical jobs, full_time
// and part_time included. So "filter contract/freelance in the query itself"
// isn't actually achievable server-side against the real API. The param is
// still sent below (harmless, and future-proofs against Remotive someday
// honoring it), but ALLOWED_JOB_TYPES below is what actually does the
// filtering — applied immediately after the fetch, before anything else in
// this function touches the batch.
//
// Bloco 2: 'full_time' is now let through too (opened up per the brief) —
// classifier.ts routes it to inbound_employment via employment_hint instead
// of the old blanket reject. 'part_time' stays excluded: only full_time was
// asked for explicitly, and a part-time permanent role isn't a case Bloco 2
// covers.
const ALLOWED_JOB_TYPES = new Set(['contract', 'freelance', 'full_time'])

// Shape of one job in Remotive's real JSON response (confirmed by an actual
// call, not assumed): snake_case `job_type`, a single free-text `salary`
// string — no separate salaryMin/salaryMax/currency fields at all, and no
// client rating/reviews/country of any kind. Only the fields this adapter
// uses are declared; Remotive's response carries more (company_logo,
// tags, category, ...) that nothing here needs.
interface RemotiveJob {
  id: number | string | null
  url: string
  title: string
  company_name: string | null
  job_type: string | null
  publication_date: string | null
  candidate_required_location: string | null
  salary: string | null
  description: string | null
  /** Remotive's own free-text category name (e.g. "Software Development") — read but unused
   *  until etapa "Passo A.2" of the Lead Pipeline: a live test confirmed the API's own
   *  `category` query param is ignored server-side (16 jobs across 12 categories for a single
   *  category filter), so this field is matched LOCALLY instead — see
   *  fetchOpportunitiesFiltered. */
  category: string | null
}

interface RemotiveResponse {
  jobs?: RemotiveJob[]
}

/** Per-fetch-call stage counts (etapa 1c funnel, commit 3) — reported once per
 *  fetchOpportunities/fetchOpportunitiesFiltered call via the optional onFetchStages callback
 *  below, never via the return value (which stays exactly the filtered OpportunityRaw[] it
 *  always was). fetchOpportunities has no category/title filtering of its own, so its
 *  after_category/after_title are always equal to after_job_type (pass-through, not a no-op
 *  omission) — this keeps the funnel's stage semantics (each stage's count never exceeds the
 *  previous one) valid for both fetch paths. */
export interface RemotiveFetchStages {
  fetched: number
  after_job_type: number
  after_category: number
  after_title: number
  /** Present (always true) only when at least one of this call's requests was blocked by the
   *  persisted daily rate limit (canMakeRequest() returned false) — omitted otherwise, same
   *  convention as every other boolean flag in this etapa (never a `false` value). */
  quota_blocked?: true
  /** Present only when every request this call actually sent failed: the error's code, HTTP status or type. */
  failed?: string
}

export interface RemotiveFilters {
  /** Remotive category slug (e.g. "software-dev"), forwarded as-is. Omitted
   *  from the request entirely when not given. Only meaningful for
   *  fetchOpportunities (keyword search) — fetchOpportunitiesFiltered never sends this
   *  server-side at all, since the server ignores it (see RemotiveJob.category above). */
  category?: string
}

// Case-insensitive, trimmed — a category name typed with different casing/whitespace
// ("artificial intelligence ", "Customer Service") must still match.
function normalizeCategoryKey(name: string): string {
  return name.trim().toLowerCase()
}

function matchesAllowedCategory(jobCategory: string | null, allowed: string[]): boolean {
  if (!jobCategory || !jobCategory.trim()) return false
  const normalizedJobCategory = normalizeCategoryKey(jobCategory)
  return allowed.some(category => normalizeCategoryKey(category) === normalizedJobCategory)
}

/**
 * Per-category title filter (decided 28-29 Set, Lead Pipeline "Passo A.2"): without this, the
 * category filter alone lets through almost everything Remotive tags "Software Development" or
 * "Customer Service" — categories that broad need a title-level signal too. Keyed by the
 * normalized category name; an unlisted category (anything beyond the 3 decided) has no entry
 * at all and is treated as "no title filter" — a permissive default, not an invented
 * restriction, for a category nobody has defined a rule for yet.
 */
const TITLE_FILTER_BY_CATEGORY: Record<string, RegExp | null> = {
  'software development': /(full[-\s]?stack|\bai\b|automation|llm|agent)/i,
  'customer service': /(customer success|technical|implementation|solutions)/i,
  'artificial intelligence': null,
}

function passesTitleFilter(category: string, title: string): boolean {
  const pattern = TITLE_FILTER_BY_CATEGORY[normalizeCategoryKey(category)]
  return pattern ? pattern.test(title) : true
}

/**
 * Persisted rate-limit check against `api_rate_limits` (service='remotive').
 *
 * FAIL-CLOSED: any read/write error against the table (Supabase down, table
 * missing, ...) blocks the request rather than assuming it's safe to proceed
 * — a request skipped for no real reason costs nothing; a request that goes
 * through when we couldn't actually verify the quota risks Remotive's API
 * access outright, which is exactly what this limit exists to protect. This
 * is a deliberate asymmetry: prefer under-using the quota to ever silently
 * over-using it.
 */
async function canMakeRequest(): Promise<boolean> {
  try {
    const { data, error } = await getSupabaseClient()
      .from(RATE_LIMIT_TABLE)
      .select('request_count, window_start')
      .eq('service', RATE_LIMIT_SERVICE)
      .maybeSingle()

    if (error) {
      console.error('[Marketing] Remotive rate limit check failed — failing closed (blocking request):', error.message)
      return false
    }

    // No row yet for this service: a fresh window has, by definition, made
    // no requests — create the row now (rather than waiting for the first
    // increment) so a concurrent reader never sees "no row" and misreads it
    // as unlimited. Row creation failing is treated the same as any other
    // write failure below: fail closed.
    if (!data) {
      const { error: insertError } = await getSupabaseClient()
        .from(RATE_LIMIT_TABLE)
        .insert({ service: RATE_LIMIT_SERVICE, request_count: 0, window_start: new Date().toISOString() })
      if (insertError) {
        console.error('[Marketing] Remotive rate limit row creation failed — failing closed (blocking request):', insertError.message)
        return false
      }
      return true
    }

    const row = data as RateLimitRow
    const windowExpired = Date.now() - new Date(row.window_start).getTime() >= RATE_LIMIT_WINDOW_MS

    if (windowExpired) {
      const { error: resetError } = await getSupabaseClient()
        .from(RATE_LIMIT_TABLE)
        .update({ request_count: 0, window_start: new Date().toISOString() })
        .eq('service', RATE_LIMIT_SERVICE)
      if (resetError) {
        console.error('[Marketing] Remotive rate limit window reset failed — failing closed (blocking request):', resetError.message)
        return false
      }
      return true
    }

    return row.request_count < MAX_REQUESTS_PER_DAY
  } catch (err) {
    console.error(
      '[Marketing] Remotive rate limit check threw unexpectedly — failing closed (blocking request):',
      err instanceof Error ? err.message : err
    )
    return false
  }
}

/**
 * Increments request_count for the attempt itself (see fetchOpportunities
 * below — called right after the rate-limit check passes, before the HTTP
 * call to Remotive), not gated on the request succeeding. The persisted
 * limit protects against the total volume of requests sent to Remotive
 * regardless of outcome: counting only successes would let a persistent
 * failure (an outage on their end, a network error) never trip the block,
 * allowing unlimited attempts exactly when something is already going
 * wrong. A failure here is logged but never thrown and never blocks the
 * caller — the attempt has already happened by this point, so failing the
 * whole fetch over a bookkeeping write would help nothing. Worst case on a
 * persistent failure here is undercounting (canMakeRequest's own
 * fail-closed behavior is the actual safety net against ever exceeding the
 * quota, not this increment).
 */
async function recordRequest(): Promise<void> {
  try {
    const { data, error } = await getSupabaseClient()
      .from(RATE_LIMIT_TABLE)
      .select('request_count')
      .eq('service', RATE_LIMIT_SERVICE)
      .maybeSingle()

    if (error || !data) {
      console.error(
        '[Marketing] Remotive rate limit increment failed to read current count:',
        error?.message ?? 'no row found for service "remotive"'
      )
      return
    }

    const { error: updateError } = await getSupabaseClient()
      .from(RATE_LIMIT_TABLE)
      .update({ request_count: (data as RateLimitRow).request_count + 1 })
      .eq('service', RATE_LIMIT_SERVICE)

    if (updateError) {
      console.error('[Marketing] Remotive rate limit increment failed to write:', updateError.message)
    }
  } catch (err) {
    console.error('[Marketing] Remotive rate limit increment threw unexpectedly:', err instanceof Error ? err.message : err)
  }
}

const CURRENCY_SYMBOLS: Record<string, string> = { '€': 'EUR', '£': 'GBP', '$': 'USD' }

// Matches number-like tokens in Remotive's free-text salary field, e.g.
// "31,2k", "52k", "50,000", "70000". The comma is genuinely ambiguous in
// practice — it's a thousands separator in "50,000" but, as Remotive itself
// sometimes writes it (seen in a real response: "$31,2k- $52k"), a decimal
// point in "31,2k" (= 31.2k = 31200). Resolved below by digit count: 1-2
// digits after the comma is treated as decimal, 3 as thousands.
const NUMBER_PATTERN = /\d+(?:[.,]\d+)?k|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/gi

function parseNumberToken(raw: string): number | null {
  const hasK = /k$/i.test(raw)
  const digits = raw.replace(/k$/i, '')
  const value = /,\d{1,2}$/.test(digits)
    ? parseFloat(digits.replace(',', '.')) // "31,2" → 31.2
    : parseFloat(digits.replace(/,/g, '')) // "50,000" / "50000" / "50.5"
  if (!Number.isFinite(value)) return null
  return hasK ? value * 1000 : value
}

/**
 * Best-effort parse of Remotive's free-text `salary` string (e.g.
 * "$31,2k- $52k", "" or missing entirely — the field is genuinely just
 * unstructured text) into the structured budget shape the pipeline expects.
 * Never throws: anything not confidently parseable degrades to
 * type:'unknown' with every numeric field null, exactly like a missing field
 * would — a garbled salary string is not an error condition for this
 * adapter, just an absence of usable budget data.
 */
function parseBudget(salary: string | null): OpportunityRaw['budget'] {
  const empty: OpportunityRaw['budget'] = { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null }
  if (!salary || !salary.trim()) return empty

  const currencySymbol = Object.keys(CURRENCY_SYMBOLS).find(symbol => salary.includes(symbol))
  const currency = currencySymbol ? CURRENCY_SYMBOLS[currencySymbol] : 'USD'
  const isHourly = /\/\s*(hour|hr)\b/i.test(salary) || /\bhourly\b/i.test(salary)

  const numbers = (salary.match(NUMBER_PATTERN) ?? [])
    .map(parseNumberToken)
    .filter((n): n is number => n !== null && n > 0)

  if (numbers.length === 0) return { ...empty, currency }

  if (numbers.length === 1) {
    return { type: isHourly ? 'hourly' : 'fixed', amount: numbers[0], currency, rate_min: null, rate_max: null }
  }

  return {
    type: isHourly ? 'hourly' : 'fixed',
    amount: null,
    currency,
    rate_min: Math.min(numbers[0], numbers[1]),
    rate_max: Math.max(numbers[0], numbers[1]),
  }
}

function toOpportunityRaw(job: RemotiveJob): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: job.id != null ? String(job.id) : null,
    original_url: job.url,
    title: job.title,
    description_raw: job.description ?? '',
    posted_at: job.publication_date ? new Date(job.publication_date) : null,
    budget: parseBudget(job.salary),
    remote: true, // Remotive lists remote jobs exclusively — there is no on-site listing to distinguish from
    location: job.candidate_required_location ?? null,
    client: {
      name: job.company_name ?? null,
      // Remotive's job payload carries no client country/rating/review-count
      // of any kind (confirmed against a real response) — always null here,
      // not a parsing gap.
      country: null,
      rating: null,
      reviews_count: null,
    },
    // Remotive's own job_type, passed through as classifier.ts's signal-1
    // input (decisive when recognized: 'contract'/'freelance' → freelance,
    // 'full_time' → employment). Never null here — ALLOWED_JOB_TYPES above
    // already guarantees job_type was truthy and recognized before a job
    // ever reaches toOpportunityRaw().
    employment_hint: job.job_type,
    // Inbound v2 normalized fields. eligible_from_pt is deliberately NOT set: Remotive's
    // candidate_required_location is already handled by the existing hard filters, and leaving
    // it undefined keeps the new eligibility gate (Phase 3) from touching Remotive's behavior.
    employment_type: normalizeEmploymentType(job.job_type),
    source_attribution: { name: 'Remotive', url: job.url },
  }
}

export interface RemotiveQuotaStatus {
  used: number
  limit: number
  /** When the current 24h window ends; null when no window is open (nothing used). */
  resets_at: string | null
}

/** Read-only view of the persisted daily quota (for /pipeline/stats) — never creates,
 *  resets or increments the row; canMakeRequest()/recordRequest() stay the only writers. */
export async function getQuotaStatus(): Promise<RemotiveQuotaStatus> {
  const { data, error } = await getSupabaseClient()
    .from(RATE_LIMIT_TABLE)
    .select('request_count, window_start')
    .eq('service', RATE_LIMIT_SERVICE)
    .maybeSingle()
  if (error) throw new Error(`[Marketing] Failed to read Remotive quota: ${error.message}`)
  if (!data) return { used: 0, limit: MAX_REQUESTS_PER_DAY, resets_at: null }

  const row = data as RateLimitRow
  const resetsAt = new Date(row.window_start).getTime() + RATE_LIMIT_WINDOW_MS
  if (Date.now() >= resetsAt) return { used: 0, limit: MAX_REQUESTS_PER_DAY, resets_at: null }
  return { used: row.request_count, limit: MAX_REQUESTS_PER_DAY, resets_at: new Date(resetsAt).toISOString() }
}

/**
 * One Remotive HTTP request (whatever `params` already fully describe) plus the quota
 * check/count around it. Returns the raw jobs Remotive sent back — job_type/category/title
 * filtering is each caller's own job below, since the two callers filter on different fields.
 * Never throws: a request blocked by the rate limit, a network error, or an unexpected
 * response all resolve to an empty array for this one request — logged, not crashed.
 */
async function fetchOneRequest(
  params: Record<string, string>,
  label: string
): Promise<{ jobs: RemotiveJob[]; blocked: boolean; failure?: string }> {
  if (!(await canMakeRequest())) {
    console.warn(`[Marketing] Remotive: rate limit reached (${MAX_REQUESTS_PER_DAY}/day) — skipping ${label}`)
    return { jobs: [], blocked: true }
  }

  // Counted on the attempt, before the HTTP call — not gated on success.
  // Matches M3-A2's original design: the rate limit protects the total
  // volume of requests sent to Remotive regardless of outcome, so a
  // network/HTTP failure (caught below) must still count against the
  // quota or a persistent failure would never trip the block.
  await recordRequest()

  try {
    const response = await axios.get<RemotiveResponse>(REMOTIVE_API_URL, { params })
    return { jobs: response.data?.jobs ?? [], blocked: false }
  } catch (err) {
    console.error(`[Marketing] Remotive fetch failed for ${label}:`, err instanceof Error ? err.message : err)
    // Empty for this one request — one bad request shouldn't discard results already
    // gathered from the others in the caller's loop.
    return { jobs: [], blocked: false, failure: failureKind(err) }
  }
}

/**
 * Fetches contract/freelance opportunities from Remotive for each of the given keywords (one
 * HTTP request per keyword, each counted against the persisted daily cap independently).
 * Never throws — see fetchOneRequest.
 */
export async function fetchOpportunities(
  keywords: string[],
  filters: RemotiveFilters = {},
  shouldCancel?: () => boolean,
  onFetchStages?: (stages: RemotiveFetchStages) => void
): Promise<OpportunityRaw[]> {
  const results: OpportunityRaw[] = []
  let fetchedTotal = 0
  let afterJobTypeTotal = 0
  let quotaBlocked = false
  let sent = 0
  let failures = 0
  let lastFailure: string | undefined

  for (const keyword of keywords) {
    if (shouldCancel?.()) break
    const params = {
      search: keyword,
      ...(filters.category ? { category: filters.category } : {}),
      'employment-type': 'contract,freelance',
    }
    const { jobs, blocked, failure } = await fetchOneRequest(params, `search for "${keyword}"`)
    if (blocked) quotaBlocked = true
    else sent += 1
    if (failure) {
      failures += 1
      lastFailure = failure
    }
    fetchedTotal += jobs.length
    for (const job of jobs) {
      if (!job.job_type || !ALLOWED_JOB_TYPES.has(job.job_type)) continue
      afterJobTypeTotal++
      results.push(toOpportunityRaw(job))
    }
  }

  // No category/title filtering happens in this function — after_category/after_title
  // pass through after_job_type unchanged (see RemotiveFetchStages' own comment).
  onFetchStages?.({
    fetched: fetchedTotal,
    after_job_type: afterJobTypeTotal,
    after_category: afterJobTypeTotal,
    after_title: afterJobTypeTotal,
    ...(quotaBlocked ? { quota_blocked: true as const } : {}),
    ...(sent > 0 && failures === sent && lastFailure ? { failed: lastFailure } : {}),
  })

  return results
}

/**
 * Fetches opportunities from Remotive and filters them locally by category and title —
 * replaces the old per-category server-side request (a live test on 28-29 Set confirmed
 * Remotive's `category` and `limit` query params are both ignored server-side: a single
 * category filter returned jobs spanning 12 different categories). Exactly ONE HTTP request
 * total, no `category`/`search` param sent at all, regardless of how many categories are
 * given — the categories only decide what's kept from that one response, matched
 * case-insensitively against Remotive's own `category` field, then narrowed further by
 * TITLE_FILTER_BY_CATEGORY. Requires at least one category — no invented "everything" default
 * for an empty/omitted list; the caller (fetchFromPlatform) already guarantees this in
 * practice, so this is a defensive throw, not a normal path.
 */
export async function fetchOpportunitiesFiltered(
  categories: string[],
  filters: Omit<RemotiveFilters, 'category'> = {},
  shouldCancel?: () => boolean,
  onFetchStages?: (stages: RemotiveFetchStages) => void
): Promise<OpportunityRaw[]> {
  if (categories.length === 0) {
    throw new Error('[Marketing] fetchOpportunitiesFiltered requires at least one category')
  }
  if (shouldCancel?.()) return []

  const params = { 'employment-type': 'contract,freelance' }
  const { jobs, blocked, failure } = await fetchOneRequest(params, 'single unfiltered fetch (category/title filtered locally)')

  const results: OpportunityRaw[] = []
  let afterJobType = 0
  let afterCategory = 0
  let afterTitle = 0
  for (const job of jobs) {
    if (!job.job_type || !ALLOWED_JOB_TYPES.has(job.job_type)) continue
    afterJobType++
    if (!matchesAllowedCategory(job.category, categories)) continue
    afterCategory++
    const matchedCategory = categories.find(category => normalizeCategoryKey(category) === normalizeCategoryKey(job.category!))!
    if (!passesTitleFilter(matchedCategory, job.title)) continue
    afterTitle++
    results.push(toOpportunityRaw(job))
  }

  onFetchStages?.({
    fetched: jobs.length,
    after_job_type: afterJobType,
    after_category: afterCategory,
    after_title: afterTitle,
    ...(blocked ? { quota_blocked: true as const } : {}),
    ...(failure ? { failed: failure } : {}),
  })

  return results
}
