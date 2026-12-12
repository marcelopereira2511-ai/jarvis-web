// Per-source funnel, persisted in pipeline_runs.summary.funnel_by_source (keyed by source).
// Each stage's count never exceeds the previous one; `quota_blocked`/`capped` are present only
// when true, same convention as the aggregate FunnelCounts in index.ts.

import type { SkippedEntry } from './skipped'

export interface SourceFunnel {
  fetched: number
  after_job_type: number
  after_eligibility: number
  after_filters: number
  after_dedup: number
  scored: number
  /** Cross-source duplicates dropped by the in-memory company+title key (Phase 2). */
  dedup_cross_source?: number
  /** Postings that passed the source's target-role pre-filter AND eligibility and reached scoring, per
   *  industry/keyword that let them through (`industry:<name>` / `keyword:<phrase>`). */
  prefilter_reasons?: Record<string, number>
  /** Same count taken before the eligibility cut, so the cost of eligibility per reason is visible. */
  prefilter_reasons_before_eligibility?: Record<string, number>
  /** The source's fetch threw: its error code or type. Its quota stays spent; the other sources still ran. */
  failed?: string
  /** Postings of the source's response skipped as malformed (missing or wrongly typed fields). */
  skipped_malformed?: number
  /** The source was skipped because its request quota was exhausted before the run started. */
  quota_blocked?: true
  /** Some of this source's opportunities were deferred by the per-run scoring cap. */
  capped?: true
  /** Postings of this source that were not scored, with the reason (compact; see skipped.ts). Capped
   *  at MAX_SKIPPED_ENTRIES over the whole run; present only when there are any. */
  skipped?: SkippedEntry[]
  /** Entries left out of `skipped` to respect that ceiling. */
  skipped_omitted?: number
  /** Postings dropped as duplicates (cross-source or already in the database), counted in full
   *  whether or not they fit in `skipped`. */
  dedup_dropped?: number
}

export type FunnelBySource = Record<string, SourceFunnel>

export function emptySourceFunnel(): SourceFunnel {
  return { fetched: 0, after_job_type: 0, after_eligibility: 0, after_filters: 0, after_dedup: 0, scored: 0 }
}

/** Funnel entry for a source that never ran because its quota was exhausted. */
export function quotaBlockedFunnel(): SourceFunnel {
  return { ...emptySourceFunnel(), quota_blocked: true }
}
