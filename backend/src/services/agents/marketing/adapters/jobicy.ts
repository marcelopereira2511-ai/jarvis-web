import axios from 'axios'
import type { OpportunityRaw, EligibleFromPt, Platform } from '../tracker'
import type { SourceFetchResult, SourceFetchStages } from '../sources'
import { reserveSourceRequest } from '../sourceQuota'
import { isAiTrainingGig } from '../aiGigFilter'
import { resolveEmploymentType, stripHtml } from '../normalize'
import { failureKind } from '../failureKind'
import { targetRoleMatch } from '../inboundTargets'
import { trySkippedEntry, type SkippedEntry } from '../skipped'

// Jobicy public API v2 (https://jobi.cy/apidocs): one request per run, geo=europe&count=100, no
// pagination in v1. Terms: credit Jobicy with a direct link and send applicants to the original
// job URL — carried in source_attribution.

const JOBICY_URL = 'https://jobicy.com/api/v2/remote-jobs'
const REQUEST_TIMEOUT_MS = 30_000
const PLATFORM: Platform = 'jobicy'
const REQUEST_PARAMS = { geo: 'europe', count: 100 }
const EUROPE_WIDE_GEOS = new Set(['europe', 'emea', 'eu', 'eea', 'european union'])

export interface JobicyJob {
  id: number | string
  url: string
  jobTitle: string
  companyName: string
  jobType: string[]
  jobIndustry: string[]
  jobGeo: string
  jobLevel?: string
  jobDescription: string
  pubDate: string | null
  salaryMin?: number | null
  salaryMax?: number | null
  salaryCurrency?: string | null
  salaryPeriod?: string | null
}

interface JobicyResponse {
  jobs?: JobicyJob[]
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** A posting the rest of the adapter can process: every field it reads is present and of the right type. */
export function isWellFormedJobicyJob(job: unknown): job is JobicyJob {
  if (typeof job !== 'object' || job === null) return false
  const j = job as Record<string, unknown>
  return (
    (isText(j.id) || typeof j.id === 'number') &&
    isText(j.url) &&
    isText(j.jobTitle) &&
    isText(j.companyName) &&
    typeof j.jobGeo === 'string' &&
    typeof j.jobDescription === 'string' &&
    Array.isArray(j.jobType) &&
    (j.jobIndustry === undefined || Array.isArray(j.jobIndustry))
  )
}

/** Only an id and a title go to the log: never the posting's body. */
function warnMalformed(job: unknown): void {
  const j = (typeof job === 'object' && job !== null ? job : {}) as Record<string, unknown>
  const id = typeof j.id === 'string' || typeof j.id === 'number' ? String(j.id) : '?'
  const title = typeof j.jobTitle === 'string' ? j.jobTitle.slice(0, 80) : '?'
  console.warn(`[Marketing] Jobicy: skipped a malformed posting (id ${id}, title "${title}")`)
}

/** `jobGeo` is a comma-separated list: Anywhere/Portugal = yes, Europe-wide region = probable. */
export function jobicyEligibility(jobGeo: string): EligibleFromPt {
  const parts = jobGeo.split(',').map(part => part.trim().toLowerCase()).filter(Boolean)
  if (parts.length === 0) return 'unknown'
  if (parts.includes('portugal') || parts.includes('anywhere') || parts.includes('worldwide')) return 'yes'
  return parts.some(part => EUROPE_WIDE_GEOS.has(part)) ? 'probable' : 'no'
}

function toBudget(job: JobicyJob): OpportunityRaw['budget'] {
  const currency = job.salaryCurrency ?? 'USD'
  const min = job.salaryMin ?? null
  const max = job.salaryMax ?? null
  if (min === null && max === null) return { type: 'unknown', amount: null, currency, rate_min: null, rate_max: null }
  return { type: job.salaryPeriod === 'hourly' ? 'hourly' : 'fixed', amount: null, currency, rate_min: min, rate_max: max }
}

export function toOpportunityRaw(job: JobicyJob, prefilterMatch?: string): OpportunityRaw {
  const description = stripHtml(job.jobDescription)
  const employmentType = resolveEmploymentType(job.jobType[0], description)
  const regions = job.jobGeo.split(',').map(part => part.trim()).filter(Boolean)
  const posted = job.pubDate ? new Date(job.pubDate) : null
  return {
    platform: PLATFORM,
    platform_job_id: String(job.id),
    original_url: job.url,
    title: job.jobTitle,
    description_raw: description,
    posted_at: posted && !Number.isNaN(posted.getTime()) ? posted : null,
    budget: toBudget(job),
    remote: true,
    location: regions.join(', ') || null,
    client: { name: job.companyName, country: null, rating: null, reviews_count: null },
    employment_hint: employmentType === 'unknown' ? null : employmentType,
    employment_type: employmentType,
    eligible_regions: regions,
    eligible_from_pt: jobicyEligibility(job.jobGeo),
    required_languages: [],
    seniority_hint: job.jobLevel && job.jobLevel !== 'Any' ? job.jobLevel : null,
    source_attribution: { name: 'Jobicy', url: job.url },
    ...(prefilterMatch ? { prefilter_match: prefilterMatch } : {}),
  }
}

/**
 * One quota-reserved request (fail-closed). AI-training gigs dropped, then a cheap local
 * target-role pre-filter (industry / title keywords from inboundTargets.ts, since the feed cannot
 * be searched by role), then postings whose geo rules Portugal out dropped.
 */
export async function fetchJobicyJobs(shouldCancel?: () => boolean): Promise<SourceFetchResult> {
  const empty: SourceFetchStages = { fetched: 0, after_job_type: 0, after_category: 0, after_title: 0, after_eligibility: 0 }
  if (shouldCancel?.()) return { jobs: [], stages: empty }
  if (!(await reserveSourceRequest('jobicy'))) return { jobs: [], stages: { ...empty, quota_blocked: true } }

  let received: unknown[] = []
  try {
    const response = await axios.get<JobicyResponse>(JOBICY_URL, { params: REQUEST_PARAMS, timeout: REQUEST_TIMEOUT_MS })
    const jobs: unknown = response.data?.jobs
    if (!Array.isArray(jobs)) throw new Error('response has no jobs list')
    received = jobs
  } catch (err) {
    console.error('[Marketing] Jobicy request failed:', err instanceof Error ? err.message : err)
    return { jobs: [], stages: { ...empty, failed: failureKind(err) } }
  }

  const fetched: JobicyJob[] = []
  let skippedMalformed = 0
  for (const job of received) {
    if (isWellFormedJobicyJob(job)) {
      fetched.push(job)
    } else {
      skippedMalformed += 1
      warnMalformed(job)
    }
  }

  const notAiGig = fetched.filter(job => !isAiTrainingGig(job.jobTitle, job.companyName))
  const skipped: SkippedEntry[] = fetched
    .filter(job => isAiTrainingGig(job.jobTitle, job.companyName))
    .flatMap(job => trySkippedEntry(() => toOpportunityRaw(job), 'filter'))
  const onTarget = notAiGig.flatMap(job => {
    const match = targetRoleMatch(job.jobTitle, job.jobIndustry ?? [])
    return match ? [{ job, match }] : []
  })
  const prefilterReasons: Record<string, number> = {}
  for (const { match } of onTarget) prefilterReasons[match] = (prefilterReasons[match] ?? 0) + 1
  const eligible = onTarget.filter(({ job }) => jobicyEligibility(job.jobGeo) !== 'no')
  for (const { job, match } of onTarget.filter(({ job }) => jobicyEligibility(job.jobGeo) === 'no')) {
    skipped.push(...trySkippedEntry(() => toOpportunityRaw(job, match), 'ineligible'))
  }
  const jobs: OpportunityRaw[] = []
  for (const { job, match } of eligible) {
    try {
      jobs.push(toOpportunityRaw(job, match))
    } catch {
      skippedMalformed += 1
      warnMalformed(job)
    }
  }
  return {
    jobs,
    stages: {
      fetched: received.length,
      after_job_type: notAiGig.length,
      after_category: onTarget.length,
      after_title: onTarget.length,
      after_eligibility: jobs.length,
      prefilter_reasons_before_eligibility: prefilterReasons,
      ...(skippedMalformed > 0 ? { skipped_malformed: skippedMalformed } : {}),
    },
    ...(skipped.length > 0 ? { skipped } : {}),
  }
}
