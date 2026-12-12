import type { OpportunityRaw, Platform } from './tracker'

// Compact record of the postings a run did NOT score, persisted in
// pipeline_runs.summary.funnel_by_source[source].skipped so a run can be audited afterwards
// (the postings themselves are never saved). Title, company, date and the reason only: no
// description or body.

export type SkipReason = 'ineligible' | 'capped' | 'dedup' | 'filter'

export interface SkippedEntry {
  title: string
  company: string | null
  /** Posting date, YYYY-MM-DD; null when the source gave none. */
  date: string | null
  reason: SkipReason
  /** The pre-filter reason (`industry:<name>` / `keyword:<phrase>`) or the search query of origin (`q:<query>`). */
  via?: string
}

/** Ceiling on the entries persisted per run, over all sources. */
export const MAX_SKIPPED_ENTRIES = 150

const MAX_TITLE_LENGTH = 120

/** Kept first when the ceiling bites: the ones the run's own limits caused matter most. */
const REASON_PRIORITY: SkipReason[] = ['capped', 'ineligible', 'filter', 'dedup']

export function skippedEntry(opportunity: OpportunityRaw, reason: SkipReason): SkippedEntry {
  return {
    title: opportunity.title.slice(0, MAX_TITLE_LENGTH),
    company: opportunity.client.name,
    date: opportunity.posted_at ? opportunity.posted_at.toISOString().slice(0, 10) : null,
    reason,
    ...(opportunity.prefilter_match ? { via: opportunity.prefilter_match } : {}),
  }
}

/** An adapter's skipped posting: a posting that cannot be converted is simply not listed (it is
 *  already counted as malformed by the adapter). */
export function trySkippedEntry(convert: () => OpportunityRaw, reason: SkipReason): SkippedEntry[] {
  try {
    return [skippedEntry(convert(), reason)]
  } catch {
    return []
  }
}

export interface LimitedSkipped {
  entries: SkippedEntry[]
  /** Entries dropped to respect the ceiling. */
  omitted: number
}

/** Applies MAX_SKIPPED_ENTRIES across all sources, keeping entries by reason priority, then in the
 *  order given; each source keeps its own relative order. */
export function limitSkipped(
  byPlatform: Partial<Record<Platform, SkippedEntry[]>>,
  max: number = MAX_SKIPPED_ENTRIES
): Partial<Record<Platform, LimitedSkipped>> {
  const flat = Object.entries(byPlatform).flatMap(([platform, entries]) =>
    (entries ?? []).map((entry, index) => ({ platform: platform as Platform, entry, index }))
  )
  const rank = (reason: SkipReason): number => REASON_PRIORITY.indexOf(reason)
  const keptSet = new Set(
    [...flat].sort((a, b) => rank(a.entry.reason) - rank(b.entry.reason)).slice(0, max)
  )
  const result: Partial<Record<Platform, LimitedSkipped>> = {}
  for (const item of flat) {
    const current = result[item.platform] ?? { entries: [], omitted: 0 }
    result[item.platform] = keptSet.has(item)
      ? { entries: [...current.entries, item.entry], omitted: current.omitted }
      : { entries: current.entries, omitted: current.omitted + 1 }
  }
  return result
}
