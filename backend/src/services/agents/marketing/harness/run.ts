import { deriveCapped } from './derive'
import type { LabeledItem } from './labeled'
import { VARIANT_FLAGS, type RunnableVariant, type VariantName } from './plan'
import type { MatchResult } from '../matcher'
import type { MatcherFlags, MissingMandatoryItem, RejectedMissingMandatory } from '../matcherFlags'
import type { OpportunityRaw } from '../tracker'

export type Scorer = (opportunity: OpportunityRaw, flags: MatcherFlags) => Promise<MatchResult>

export interface VariantOutcome {
  status: string | null
  score: number | null
  scoreBeforeCap: number | null
  hardFilter: string | null
  missingMandatory: MissingMandatoryItem[]
  rejectedMissingMandatory: number
  rejectedMissingMandatoryItems: RejectedMissingMandatory[]
  /** The matcher's own words: its match_summary (code-generated when rejected or hard-filtered) and fit_rationale. */
  summary: string | null
  fitRationale: string | null
  redFlags: string[]
  error: string | null
}

export interface ItemRun {
  item: LabeledItem
  outcomes: Partial<Record<VariantName, VariantOutcome>>
}

function toOutcome(result: MatchResult): VariantOutcome {
  return {
    status: result.status,
    score: result.score,
    scoreBeforeCap: result.score_before_cap ?? null,
    hardFilter: result.hard_filter_triggered,
    missingMandatory: result.missing_mandatory ?? [],
    rejectedMissingMandatory: result.missing_mandatory_rejected ?? 0,
    rejectedMissingMandatoryItems: result.missing_mandatory_rejected_items ?? [],
    summary: result.match_summary,
    fitRationale: result.fit_rationale,
    redFlags: result.red_flags,
    error: null,
  }
}

const ERROR_OUTCOME = (message: string): VariantOutcome => ({
  status: null, score: null, scoreBeforeCap: null, hardFilter: null, missingMandatory: [], rejectedMissingMandatory: 0, rejectedMissingMandatoryItems: [], summary: null, fitRationale: null, redFlags: [], error: message,
})

async function scoreVariant(scorer: Scorer, item: LabeledItem, variant: RunnableVariant): Promise<VariantOutcome> {
  try {
    return toOutcome(await scorer(item.opportunity, VARIANT_FLAGS[variant]))
  } catch (err) {
    return ERROR_OUTCOME(err instanceof Error ? err.message : String(err))
  }
}

/**
 * Scores every item once per runnable variant, items in order and variants in the given order,
 * strictly one call at a time (no bursts). A failing call becomes an error outcome; the run keeps
 * going. When `shadow` ran, the `capped` variant is derived from it in code (no extra call).
 */
export async function runHarness(items: LabeledItem[], variants: RunnableVariant[], scorer: Scorer): Promise<ItemRun[]> {
  const runs: ItemRun[] = []
  for (const item of items) {
    const outcomes: ItemRun['outcomes'] = {}
    for (const variant of variants) outcomes[variant] = await scoreVariant(scorer, item, variant)
    if (outcomes.shadow) outcomes.capped = deriveCapped(outcomes.shadow)
    runs.push({ item, outcomes })
  }
  return runs
}
