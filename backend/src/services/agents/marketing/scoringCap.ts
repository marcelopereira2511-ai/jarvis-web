import type { OpportunityRaw, Platform } from './tracker'

/** Per-run ceiling on how many newly-deduped opportunities get sent to the matcher — protects
 *  against one run burning an unbounded scoring budget. Deferred opportunities are never saved,
 *  so the deduplicator surfaces them as "new" again on a later run (known gap). */
export const MAX_SCORED_PER_RUN = 20
/** Slots each source is guaranteed (when it has that many) before the rest go by recency. */
export const MIN_SCORED_PER_SOURCE = 5

export interface ScoringCapResult {
  toScore: OpportunityRaw[]
  deferredCount: number
  /** Deferred per platform; only platforms that had something deferred. */
  deferredBySource: Partial<Record<Platform, number>>
}

/** Recency order, undated last. Array.prototype.sort is stable, so ties keep input order. */
function byRecency(a: OpportunityRaw, b: OpportunityRaw): number {
  if (a.posted_at === null && b.posted_at === null) return 0
  if (a.posted_at === null) return 1
  if (b.posted_at === null) return -1
  return b.posted_at.getTime() - a.posted_at.getTime()
}

/**
 * One pool for every source, capped AFTER dedupe and the hard filters:
 *  1. each source present in the pool is guaranteed min(MIN_SCORED_PER_SOURCE, cap / sources)
 *     slots, filled with its own most recent postings;
 *  2. the remaining slots go to the globally most recent leftovers, so a small source's unused
 *     guarantee flows to the others; undated postings come last.
 * A source with nothing in the pool (empty fetch, or skipped for quota) takes no slot. Under the
 * cap the input comes back untouched, in its original order.
 */
export function capForScoring(opportunities: OpportunityRaw[], cap: number = MAX_SCORED_PER_RUN): ScoringCapResult {
  if (opportunities.length <= cap) return { toScore: opportunities, deferredCount: 0, deferredBySource: {} }

  const bySource = new Map<Platform, OpportunityRaw[]>()
  for (const opportunity of opportunities) {
    bySource.set(opportunity.platform, [...(bySource.get(opportunity.platform) ?? []), opportunity])
  }

  const guaranteePerSource = Math.min(MIN_SCORED_PER_SOURCE, Math.floor(cap / bySource.size))
  const chosen = new Set<OpportunityRaw>()
  for (const group of bySource.values()) {
    for (const opportunity of [...group].sort(byRecency).slice(0, guaranteePerSource)) chosen.add(opportunity)
  }

  const leftovers = opportunities.filter(opportunity => !chosen.has(opportunity)).sort(byRecency)
  for (const opportunity of leftovers.slice(0, cap - chosen.size)) chosen.add(opportunity)

  const toScore = opportunities.filter(opportunity => chosen.has(opportunity)).sort(byRecency)
  const deferredBySource: Partial<Record<Platform, number>> = {}
  for (const opportunity of opportunities) {
    if (!chosen.has(opportunity)) deferredBySource[opportunity.platform] = (deferredBySource[opportunity.platform] ?? 0) + 1
  }
  return { toScore, deferredCount: opportunities.length - toScore.length, deferredBySource }
}
