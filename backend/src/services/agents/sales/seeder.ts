import axios from 'axios'
import { normalizeWebsite, createThrottle, throttledTavily } from './shared'
import { findCompanyWebsite } from '../../tools/tavily'
import type { PlatformAdapter } from '../platformAdapter'

export interface SeedCompany {
  name: string
  kvk: string
  website: string
  location: string
  sbiCode: string
}

interface OpenKvkBedrijf {
  naam?: string
  kvknummer?: string
  website?: string
  bezoeklocatie?: { plaats?: string }
}

interface OpenKvkResponse {
  _embedded?: { bedrijf?: OpenKvkBedrijf[] }
}

const OPENKVK_BASE_URL = 'https://api.overheid.io/v3/openkvk'
const RATE_LIMIT_MS = 1000
const MAX_PAGE_SIZE = 100
const MAX_PAGES = 20 // hard cap so a sparse SBI/city combo can't page forever
const RETURN_FIELDS = ['naam', 'kvknummer', 'website', 'bezoeklocatie']

// OpenKvK gets its own throttle; Tavily's shared throttledTavily (from ./shared)
// is imported instead of a local instance, since enricher.ts also calls Tavily
// and they need to share one account-wide rate-limit clock.
const throttledOpenKvk = createThrottle(RATE_LIMIT_MS)

function buildRequestUrl(sbiCode: string, city: string, page: number, pageSize: number): string {
  const params = new URLSearchParams()
  params.append('filters[sbi]', sbiCode)
  // An empty/falsy city (the dashboard's "All NL" state) omits the plaats
  // filter entirely rather than filtering on an empty string, which would
  // otherwise return zero results instead of "no city restriction".
  if (city) params.append('filters[bezoeklocatie.plaats]', city)
  params.append('size', String(pageSize))
  params.append('page', String(page))
  for (const field of RETURN_FIELDS) {
    params.append('fields[]', field)
  }
  return `${OPENKVK_BASE_URL}?${params.toString()}`
}

function toSeedCompany(
  bedrijf: OpenKvkBedrijf,
  city: string,
  sbiCode: string,
  website: string
): SeedCompany {
  return {
    // `||` (not `??`) so a blank/whitespace-only name from a malformed OpenKvK
    // record falls back too, not just a missing field.
    name: bedrijf.naam?.trim() || 'Unknown',
    kvk: bedrijf.kvknummer ?? '',
    website: normalizeWebsite(website),
    location: bedrijf.bezoeklocatie?.plaats ?? city,
    sbiCode,
  }
}

/**
 * Resolves a company's website, falling back to a Tavily search when OpenKvK
 * doesn't have it on file (which is most of the time — the field is populated
 * on roughly 1% of OpenKvK records). Returns null if no website can be found
 * either way, so the caller can discard the company.
 */
async function resolveWebsite(bedrijf: OpenKvkBedrijf, city: string): Promise<string | null> {
  if (bedrijf.website) return bedrijf.website

  const name = bedrijf.naam?.trim()
  if (!name) return null // can't search Tavily meaningfully with a blank company name

  try {
    return await throttledTavily(() => findCompanyWebsite(name, city))
  } catch (err) {
    // TAVILY_API_KEY is validated upfront in fetchCompaniesBySbi, so anything landing
    // here is a transient per-company failure (network blip, 429, etc.) — safe to
    // log and skip this one company rather than aborting the whole batch.
    console.error(
      `[Sales] Tavily website lookup failed for "${bedrijf.naam}":`,
      err instanceof Error ? err.message : err
    )
    return null
  }
}

/**
 * Fetches companies from the OpenKvK API (overheid.io) filtered by SBI code and city.
 * OpenKvK rarely has a website on file, so a missing one triggers a Tavily search
 * ("[company name] [city]") before the company is discarded. Paginates the OpenKvK
 * calls at 1 request/second (shared across concurrent calls).
 */
export async function fetchCompaniesBySbi(
  sbiCode: string,
  city: string,
  limit = 20
): Promise<SeedCompany[]> {
  const apiKey = process.env.OPENKVK_API_KEY
  if (!apiKey) throw new Error('OPENKVK_API_KEY not configured')
  // Fails fast here rather than letting resolveWebsite's per-company catch swallow
  // this as "no website found" for every single record (see code review finding).
  if (!process.env.TAVILY_API_KEY) throw new Error('TAVILY_API_KEY not configured')

  const results: SeedCompany[] = []
  const pageSize = Math.min(limit, MAX_PAGE_SIZE)
  let page = 1

  while (results.length < limit && page <= MAX_PAGES) {
    const url = buildRequestUrl(sbiCode, city, page, pageSize)
    const res = await throttledOpenKvk(() =>
      axios.get<OpenKvkResponse>(url, { headers: { 'ovio-api-key': apiKey } })
    )

    const bedrijven = res.data._embedded?.bedrijf ?? []
    if (bedrijven.length === 0) break

    for (const bedrijf of bedrijven) {
      const website = await resolveWebsite(bedrijf, city)
      if (!website) continue
      results.push(toSeedCompany(bedrijf, city, sbiCode, website))
      if (results.length >= limit) break
    }

    if (bedrijven.length < pageSize || results.length >= limit) break

    page += 1
  }

  return results
}

export interface OpenKvkFilters {
  /** Empty/omitted = no city restriction ("All NL"). */
  city?: string
  /** Max companies per SBI code (not across all codes). */
  limit?: number
}

const DEFAULT_LIMIT_PER_SBI = 20

/**
 * OpenKvK as a PlatformAdapter: `keywords` are SBI codes, each fetched
 * independently (same per-code semantics as fetchCompaniesBySbi, which stays
 * the entry point sales/index.ts uses so it can infer a sector per code) and
 * concatenated in order. Throws on missing API keys or an OpenKvK failure —
 * the caller decides whether one bad code aborts the run.
 */
export const openKvkAdapter: PlatformAdapter<SeedCompany, OpenKvkFilters> = {
  platform: 'openkvk',
  async fetchOpportunities(sbiCodes, filters = {}) {
    const { city = '', limit = DEFAULT_LIMIT_PER_SBI } = filters
    const batches: SeedCompany[][] = []
    for (const sbiCode of sbiCodes) {
      batches.push(await fetchCompaniesBySbi(sbiCode, city, limit))
    }
    return batches.flat()
  },
}
