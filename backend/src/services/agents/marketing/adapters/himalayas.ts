import axios from 'axios'
import type { OpportunityRaw, EligibleFromPt } from '../tracker'
import type { SourceFetchResult, SourceFetchStages } from '../sources'
import { reserveSourceRequest } from '../sourceQuota'
import { isAiTrainingGig } from '../aiGigFilter'
import { resolveEmploymentType, stripHtml } from '../normalize'
import { failureKind } from '../failureKind'
import { trySkippedEntry, type SkippedEntry } from '../skipped'

// Himalayas public search API (https://himalayas.app/docs/remote-jobs-api, openapi.json): no key,
// data refreshed every 24h. One request per target role, page 1 only, no pagination in v1 (the
// search endpoint takes `page`; `cursor`/`nextCursor` belong to the browse endpoint and the search
// response carries no nextCursor). country=PT includes worldwide jobs; seniority is a
// comma-separated list. Attribution to himalayas.app is required wherever a posting is shown.

const HIMALAYAS_SEARCH_URL = 'https://himalayas.app/jobs/api/search'
const REQUEST_TIMEOUT_MS = 30_000
const MS_THRESHOLD = 1e12

/** One search per target role: the first three of the My Profile target_roles (priority order), then the medium-priority AI/ML engineering one. */
export const HIMALAYAS_QUERIES = ['technical customer success', 'ai automation specialist', 'implementation specialist', 'ai engineer'] as const
const SENIORITY = 'Entry-level,Mid-level'
const HOME_COUNTRY = 'PT'

type LocationRestriction = string | { name?: string; alpha2?: string }

export interface HimalayasJob {
  title: string
  companyName: string
  employmentType: string | null
  minSalary: number | null
  maxSalary: number | null
  salaryPeriod?: string | null
  currency?: string | null
  seniority: string[]
  locationRestrictions: LocationRestriction[]
  description: string
  pubDate: number | string | null
  applicationLink: string
  guid: string
}

interface HimalayasResponse {
  jobs?: HimalayasJob[]
}

function restrictionName(restriction: LocationRestriction): string {
  return typeof restriction === 'string' ? restriction : restriction.name ?? restriction.alpha2 ?? ''
}

/** Empty restrictions = worldwide (open to Portugal); otherwise Portugal must be listed. */
export function himalayasEligibility(restrictions: LocationRestriction[]): EligibleFromPt {
  if (restrictions.length === 0) return 'yes'
  const listsPortugal = restrictions.some(restriction =>
    typeof restriction === 'string'
      ? restriction.toLowerCase() === 'portugal'
      : restriction.alpha2?.toUpperCase() === HOME_COUNTRY || restriction.name?.toLowerCase() === 'portugal'
  )
  return listsPortugal ? 'yes' : 'no'
}

/** Unix seconds (as the live feed sends) or milliseconds (as the OpenAPI spec says). */
function parsePubDate(value: number | string | null): Date | null {
  if (value === null || value === undefined) return null
  const date = typeof value === 'number' ? new Date(value < MS_THRESHOLD ? value * 1000 : value) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function toBudget(job: HimalayasJob): OpportunityRaw['budget'] {
  const currency = job.currency ?? 'USD'
  if (job.minSalary === null && job.maxSalary === null) return { type: 'unknown', amount: null, currency, rate_min: null, rate_max: null }
  const type = job.salaryPeriod === 'hourly' ? 'hourly' : 'fixed'
  return { type, amount: null, currency, rate_min: job.minSalary, rate_max: job.maxSalary }
}

/** `searchQuery` is the (highest-priority) search the posting came from; it is carried as `q:<query>` in prefilter_match. */
export function toOpportunityRaw(job: HimalayasJob, searchQuery?: string): OpportunityRaw {
  const description = stripHtml(job.description)
  const employmentType = resolveEmploymentType(job.employmentType, description)
  const eligibleRegions = job.locationRestrictions.map(restrictionName).filter(Boolean)
  return {
    platform: 'himalayas',
    platform_job_id: job.guid,
    original_url: job.applicationLink,
    title: job.title,
    description_raw: description,
    posted_at: parsePubDate(job.pubDate),
    budget: toBudget(job),
    remote: true,
    location: eligibleRegions.length > 0 ? eligibleRegions.join(', ') : 'Worldwide',
    client: { name: job.companyName, country: null, rating: null, reviews_count: null },
    employment_hint: employmentType === 'unknown' ? null : employmentType,
    employment_type: employmentType,
    eligible_regions: eligibleRegions,
    eligible_from_pt: himalayasEligibility(job.locationRestrictions),
    required_languages: [],
    seniority_hint: job.seniority.length > 0 ? job.seniority.join(', ') : null,
    source_attribution: { name: 'Himalayas', url: 'https://himalayas.app' },
    ...(searchQuery ? { prefilter_match: `q:${searchQuery}` } : {}),
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** A posting the rest of the adapter can process: every field it reads is present and of the right type. */
export function isWellFormedHimalayasJob(job: unknown): job is HimalayasJob {
  if (typeof job !== 'object' || job === null) return false
  const j = job as Record<string, unknown>
  return (
    isText(j.guid) &&
    isText(j.title) &&
    isText(j.companyName) &&
    isText(j.applicationLink) &&
    typeof j.description === 'string' &&
    Array.isArray(j.locationRestrictions) &&
    j.locationRestrictions.every(entry => typeof entry === 'string' || (typeof entry === 'object' && entry !== null)) &&
    Array.isArray(j.seniority) &&
    j.seniority.every(level => typeof level === 'string')
  )
}

/** The raw postings of one search page; throws (so the request counts as failed) when `jobs` is not a list. */
async function requestPage(query: string): Promise<unknown[]> {
  const response = await axios.get<HimalayasResponse>(HIMALAYAS_SEARCH_URL, {
    params: { q: query, country: HOME_COUNTRY, seniority: SENIORITY, page: 1 },
    timeout: REQUEST_TIMEOUT_MS,
  })
  const jobs: unknown = response.data?.jobs
  if (!Array.isArray(jobs)) throw new Error('response has no jobs list')
  return jobs
}

/** Only an id and a title go to the log: never the posting's body. */
function warnMalformed(job: unknown): void {
  const j = (typeof job === 'object' && job !== null ? job : {}) as Record<string, unknown>
  const id = typeof j.guid === 'string' ? j.guid : '?'
  const title = typeof j.title === 'string' ? j.title.slice(0, 80) : '?'
  console.warn(`[Marketing] Himalayas: skipped a malformed posting (guid ${id}, title "${title}")`)
}

/**
 * One search per target role (quota-reserved before each request, fail-closed). Postings are
 * deduped by guid across the searches, then: AI-training gigs dropped, then postings not open to
 * Portugal dropped. No category or title filter — the q search is the relevance filter.
 */
export async function fetchHimalayasJobs(shouldCancel?: () => boolean): Promise<SourceFetchResult> {
  const unique = new Map<string, HimalayasJob>()
  // HIMALAYAS_QUERIES is in priority order, so the first search that returns a posting is its highest-priority one.
  const queryByGuid = new Map<string, string>()
  let quotaBlocked = false
  let skippedMalformed = 0
  let sent = 0
  let failures = 0
  let lastFailure: string | undefined

  for (const query of HIMALAYAS_QUERIES) {
    if (shouldCancel?.()) break
    if (!(await reserveSourceRequest('himalayas'))) {
      quotaBlocked = true
      break
    }
    sent += 1
    try {
      for (const job of await requestPage(query)) {
        if (!isWellFormedHimalayasJob(job)) {
          skippedMalformed += 1
          warnMalformed(job)
        } else if (!unique.has(job.guid)) {
          unique.set(job.guid, job)
          queryByGuid.set(job.guid, query)
        }
      }
    } catch (err) {
      failures += 1
      lastFailure = failureKind(err)
      console.error(`[Marketing] Himalayas search "${query}" failed:`, err instanceof Error ? err.message : err)
      if (axios.isAxiosError(err) && err.response?.status === 429) break
    }
  }

  const fetched = [...unique.values()]
  const notAiGig = fetched.filter(job => !isAiTrainingGig(job.title, job.companyName))
  const eligible = notAiGig.filter(job => himalayasEligibility(job.locationRestrictions) !== 'no')
  const skipped: SkippedEntry[] = [
    ...fetched
      .filter(job => isAiTrainingGig(job.title, job.companyName))
      .flatMap(job => trySkippedEntry(() => toOpportunityRaw(job, queryByGuid.get(job.guid)), 'filter')),
    ...notAiGig
      .filter(job => himalayasEligibility(job.locationRestrictions) === 'no')
      .flatMap(job => trySkippedEntry(() => toOpportunityRaw(job, queryByGuid.get(job.guid)), 'ineligible')),
  ]
  const jobs: OpportunityRaw[] = []
  for (const job of eligible) {
    try {
      jobs.push(toOpportunityRaw(job, queryByGuid.get(job.guid)))
    } catch {
      skippedMalformed += 1
      warnMalformed(job)
    }
  }
  const stages: SourceFetchStages = {
    fetched: fetched.length + skippedMalformed,
    after_job_type: notAiGig.length,
    after_category: notAiGig.length,
    after_title: notAiGig.length,
    after_eligibility: jobs.length,
    ...(skippedMalformed > 0 ? { skipped_malformed: skippedMalformed } : {}),
    ...(quotaBlocked ? { quota_blocked: true as const } : {}),
    // Every request that was actually sent failed: the source produced nothing because it is down, not because it is empty.
    ...(sent > 0 && failures === sent && lastFailure ? { failed: lastFailure } : {}),
  }
  return { jobs, stages, ...(skipped.length > 0 ? { skipped } : {}) }
}
