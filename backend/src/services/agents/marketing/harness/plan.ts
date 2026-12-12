import type { LabeledItem } from './labeled'
import { classifyOpportunityType } from '../classifier'
import { applyEmploymentHardFilters, applyFreelanceHardFilters } from '../hardFilters'
import { NO_MATCHER_FLAGS, type MatcherFlags } from '../matcherFlags'

/** Measured matcher cost per scoring call (CLAUDE.md, Inbound v2: "matcher ~$0.021 por pontuação"). */
export const MATCHER_COST_USD_PER_CALL = 0.021

/** Variants that call the model: off = production behaviour; shadow = prompt flag only (scores untouched). */
export type RunnableVariant = 'off' | 'shadow'
/** `capped` is never run: the cap is deterministic, so it is derived from the shadow answer (derive.ts). */
export type VariantName = RunnableVariant | 'capped'

export const VARIANT_FLAGS: Record<RunnableVariant, MatcherFlags> = {
  off: NO_MATCHER_FLAGS,
  shadow: { missingMandatoryPrompt: true, missingMandatoryCap: false },
}

/** --compare: the same postings with the flag off and on. */
export const COMPARE_VARIANTS: RunnableVariant[] = ['off', 'shadow']

export interface RunPlan {
  items: number
  /** Items the hard filters reject for free (no model call). */
  hardFiltered: number
  hardFilteredByCode: Record<string, number>
  /** Items that reach the model once per runnable variant. */
  modelCallsPerVariant: number
  variants: RunnableVariant[]
  /** Variants computed in code from another one's answer, at no cost. */
  derived: VariantName[]
  modelCalls: number
  estimatedCostUsd: number
  costPerCallUsd: number
}

/** The hard filter that stops this item before the model, or null when the matcher would call it. */
export function hardFilterCodeFor(item: LabeledItem): string | null {
  const type = classifyOpportunityType(item.opportunity).type
  const result = type === 'inbound_employment' ? applyEmploymentHardFilters(item.opportunity) : applyFreelanceHardFilters(item.opportunity)
  return result.rejected ? result.filter : null
}

/** What a run would do and cost, without calling anything: free classify + hard-filter pass only. */
export function planRun(items: LabeledItem[], variants: RunnableVariant[]): RunPlan {
  const hardFilteredByCode: Record<string, number> = {}
  let hardFiltered = 0
  for (const item of items) {
    const code = hardFilterCodeFor(item)
    if (!code) continue
    hardFiltered += 1
    hardFilteredByCode[code] = (hardFilteredByCode[code] ?? 0) + 1
  }
  const modelCallsPerVariant = items.length - hardFiltered
  const modelCalls = modelCallsPerVariant * variants.length
  return {
    items: items.length,
    hardFiltered,
    hardFilteredByCode,
    modelCallsPerVariant,
    variants,
    derived: variants.includes('shadow') ? ['capped'] : [],
    modelCalls,
    estimatedCostUsd: Math.round(modelCalls * MATCHER_COST_USD_PER_CALL * 1000) / 1000,
    costPerCallUsd: MATCHER_COST_USD_PER_CALL,
  }
}
