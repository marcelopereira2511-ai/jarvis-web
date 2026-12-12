import { fetchOpportunities, fetchOpportunitiesFiltered, type RemotiveFetchStages, type RemotiveFilters } from './adapters/remotive'
import { fetchHimalayasJobs } from './adapters/himalayas'
import { fetchJobicyJobs } from './adapters/jobicy'
import type { OpportunityRaw, Platform } from './tracker'
import type { SkippedEntry } from './skipped'

// One entry per inbound source the generic fetch loop in index.ts can drive. Himalayas and Jobicy
// register here with their adapters (Phase 3); a platform without an entry is logged and skipped.

export interface FetchContext {
  keywords: string[] | undefined
  categories: string[] | undefined
  filters: RemotiveFilters
  shouldCancel?: () => boolean
}

/** Stage counts one source reports for one fetch. after_eligibility stays equal to after_title
 *  for sources that do no eligibility filtering (Remotive). */
export interface SourceFetchStages {
  fetched: number
  after_job_type: number
  after_category: number
  after_title: number
  after_eligibility: number
  /** Present (always true) only when a request was blocked by the source's persisted quota. */
  quota_blocked?: true
  /** Present only when the source failed: it threw, or every request it sent failed. The error's code, HTTP status or
   *  type (never its message, body or stack). */
  failed?: string
  /** Postings of the source's response that were skipped for missing or wrongly typed fields; present only when > 0. */
  skipped_malformed?: number
  /** Sources with a target-role pre-filter: how many postings passed it per reason
   *  (`industry:<name>` / `keyword:<phrase>`), counted BEFORE the eligibility cut. */
  prefilter_reasons_before_eligibility?: Record<string, number>
}

export interface SourceFetchResult {
  jobs: OpportunityRaw[]
  stages: SourceFetchStages
  /** Postings the adapter itself dropped (ineligible, filtered); present only when there are any. */
  skipped?: SkippedEntry[]
}

export type SourceFetcher = (context: FetchContext) => Promise<SourceFetchResult>

const NO_STAGES: SourceFetchStages = { fetched: 0, after_job_type: 0, after_category: 0, after_title: 0, after_eligibility: 0 }

function fromRemotiveStages(stages: RemotiveFetchStages | undefined): SourceFetchStages {
  if (!stages) return NO_STAGES
  return { ...stages, after_eligibility: stages.after_title }
}

/** Remotive on the generic contract: same two adapter calls, with the same arguments, as before. */
const fetchRemotive: SourceFetcher = async ({ keywords, categories, filters, shouldCancel }) => {
  let reported: RemotiveFetchStages | undefined
  const onFetchStages = (stages: RemotiveFetchStages): void => {
    reported = stages
  }
  const jobs =
    categories && categories.length > 0
      ? await fetchOpportunitiesFiltered(categories, filters, shouldCancel, onFetchStages)
      : await fetchOpportunities(keywords ?? [], filters, shouldCancel, onFetchStages)
  return { jobs, stages: fromRemotiveStages(reported) }
}

/** Himalayas and Jobicy search by their own fixed roles/geo, so keywords and categories do not apply. */
const SOURCE_FETCHERS: Partial<Record<Platform, SourceFetcher>> = {
  remotive: fetchRemotive,
  himalayas: ({ shouldCancel }) => fetchHimalayasJobs(shouldCancel),
  jobicy: ({ shouldCancel }) => fetchJobicyJobs(shouldCancel),
}

export function getSourceFetcher(platform: Platform): SourceFetcher | undefined {
  return SOURCE_FETCHERS[platform]
}

export { failureKind } from './failureKind'
