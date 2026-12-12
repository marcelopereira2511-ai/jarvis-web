import { createClient, SupabaseClient } from '@supabase/supabase-js'
import type { OpportunityRaw, Platform } from './tracker'
import { normalizeCompanyName } from './normalize'

const OPPORTUNITIES_TABLE = 'marketing_opportunities'

// Two independently-worded postings of the same gig are still the same
// opportunity ("Need a React developer" vs "Looking for a React Developer,
// remote"); exact string equality would miss that. 0.85 was picked as a
// starting point (title wording overlap of unrelated postings in the same
// niche is rarely this high) — revisit with real cross-platform data once
// adapters land, this hasn't been calibrated against anything real yet.
const TITLE_SIMILARITY_THRESHOLD = 0.85

let supabase: SupabaseClient | null = null

function getSupabaseClient(): SupabaseClient {
  if (supabase) return supabase
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SECRET_KEY not set')
  supabase = createClient(url, key)
  return supabase
}

/** Lowercase, strips punctuation, collapses whitespace — same normalization
 *  on both sides of every comparison so wording/casing/punctuation
 *  differences alone never affect the similarity score. */
function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokenize(title: string): string[] {
  const normalized = normalizeTitle(title)
  return normalized.length > 0 ? normalized.split(' ') : []
}

/**
 * Cosine similarity between two titles' word-frequency vectors (bag-of-words,
 * order-independent) — 1.0 for identical token multisets, 0.0 for no overlap
 * at all (including either title being empty). Used instead of exact string
 * matching so reworded re-postings of the same opportunity still count as a
 * duplicate. Deliberately simple (no stemming/stopwords) — titles in this
 * domain are short job postings, not prose, so raw token overlap is already
 * a strong signal.
 */
export function cosineSimilarity(titleA: string, titleB: string): number {
  const tokensA = tokenize(titleA)
  const tokensB = tokenize(titleB)
  if (tokensA.length === 0 || tokensB.length === 0) return 0

  const freqA = new Map<string, number>()
  for (const token of tokensA) freqA.set(token, (freqA.get(token) ?? 0) + 1)
  const freqB = new Map<string, number>()
  for (const token of tokensB) freqB.set(token, (freqB.get(token) ?? 0) + 1)

  const allTokens = new Set([...freqA.keys(), ...freqB.keys()])
  let dotProduct = 0
  let magnitudeA = 0
  let magnitudeB = 0
  for (const token of allTokens) {
    const a = freqA.get(token) ?? 0
    const b = freqB.get(token) ?? 0
    dotProduct += a * b
    magnitudeA += a * a
    magnitudeB += b * b
  }
  if (magnitudeA === 0 || magnitudeB === 0) return 0
  return dotProduct / (Math.sqrt(magnitudeA) * Math.sqrt(magnitudeB))
}

/**
 * Checks whether an opportunity has already been persisted — two independent
 * checks, either one is enough to call it a duplicate:
 *
 * 1. Exact match on (platform, platform_job_id), when a job id is available.
 *    Scoped to the same platform (mirrors the idx_mkt_platform_job index) —
 *    a bare numeric id could otherwise collide across unrelated platforms.
 * 2. Same company (normalized, legal suffixes ignored) AND title similarity
 *    >= TITLE_SIMILARITY_THRESHOLD, checked against every existing row
 *    regardless of platform. Deliberately NOT scoped by platform: the same
 *    posting is routinely cross-listed under two different job ids. The
 *    company is part of the key because generic titles ("Customer Success
 *    Specialist") are posted by many unrelated companies. When either side
 *    has no company, only check 1 applies.
 *
 * Not scoped by date or row count yet — a full-table scan on every call.
 * Acceptable at current volume; revisit if the table grows large.
 */
export async function isAlreadySeen(
  platform: Platform,
  platformJobId: string | null,
  title: string,
  company: string | null = null
): Promise<boolean> {
  if (platformJobId) {
    const { data, error } = await getSupabaseClient()
      .from(OPPORTUNITIES_TABLE)
      .select('id')
      .eq('platform', platform)
      .eq('platform_job_id', platformJobId)
      .maybeSingle()

    if (error) {
      throw new Error(`[Marketing] Failed to check platform_job_id "${platformJobId}" on ${platform}: ${error.message}`)
    }
    if (data) return true
  }

  const incomingCompany = normalizeCompanyName(company)
  if (!incomingCompany) return false

  const { data, error } = await getSupabaseClient().from(OPPORTUNITIES_TABLE).select('title, client_name')
  if (error) throw new Error(`[Marketing] Failed to check for similar titles: ${error.message}`)

  const rows = (data ?? []) as { title: string; client_name: string | null }[]
  return rows.some(row => isSameCompanyAndTitle(row.client_name, row.title, incomingCompany, title))
}

/** Company equality (normalized, never empty) AND title cosine >= threshold. */
function isSameCompanyAndTitle(companyA: string | null, titleA: string, normalizedCompanyB: string, titleB: string): boolean {
  const normalizedCompanyA = normalizeCompanyName(companyA)
  if (!normalizedCompanyA || normalizedCompanyA !== normalizedCompanyB) return false
  return cosineSimilarity(titleA, titleB) >= TITLE_SIMILARITY_THRESHOLD
}

/**
 * Filters a batch down to the opportunities not already seen — checked both
 * against the DB (isAlreadySeen) and against opportunities already accepted
 * earlier in this same batch, so e.g. the same gig scraped from Upwork and
 * Malt in a single run survives as only one entry even before either has
 * been saved (isAlreadySeen alone wouldn't catch that: neither exists in the
 * DB yet at the time either is checked). Order is preserved; on a tie
 * between two same-batch near-duplicates, the first one wins.
 */
export async function filterNew(opportunities: OpportunityRaw[]): Promise<OpportunityRaw[]> {
  const accepted: OpportunityRaw[] = []

  for (const opportunity of opportunities) {
    const duplicateWithinBatch = accepted.some(existing => {
      const sameJobId =
        opportunity.platform_job_id !== null &&
        opportunity.platform_job_id === existing.platform_job_id &&
        opportunity.platform === existing.platform
      return (
        sameJobId ||
        isSameCompanyAndTitle(existing.client.name, existing.title, normalizeCompanyName(opportunity.client.name), opportunity.title)
      )
    })
    if (duplicateWithinBatch) continue

    const seen = await isAlreadySeen(opportunity.platform, opportunity.platform_job_id, opportunity.title, opportunity.client.name)
    if (!seen) accepted.push(opportunity)
  }

  return accepted
}
