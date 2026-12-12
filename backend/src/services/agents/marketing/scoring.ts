import type { MatchOutcome, MatchPriority } from './tracker'

// Score thresholds and the score -> outcome decision, pure and dependency-free so the matcher and
// the offline harness (which derives the capped variant from a shadow-mode run) share one source.

export const URGENT_THRESHOLD = 85
export const HIGH_THRESHOLD = 70
export const LOW_THRESHOLD = 50
// 40-49 used to be REJECTED; it now goes to a human as REVIEW. Nothing at or above
// LOW_THRESHOLD changes.
export const REVIEW_BAND_MIN = 40

export const SCORE_IN_REVIEW_BAND_FLAG = 'SCORE_IN_REVIEW_BAND'
export const TYPE_UNCERTAIN_FLAG = 'TYPE_UNCERTAIN'
export const MISSING_MANDATORY_CAP_FLAG = 'MISSING_MANDATORY_CAP'

export function isInReviewBand(score: number): boolean {
  return score >= REVIEW_BAND_MIN && score < LOW_THRESHOLD
}

/** Priority of a MATCH at this score — also what a human promotion to MATCH gets. */
export function matchPriorityFor(score: number): MatchPriority {
  if (score >= URGENT_THRESHOLD) return 'URGENT'
  if (score >= HIGH_THRESHOLD) return 'HIGH'
  return 'LOW'
}

/**
 * Below the review band: REJECTED regardless of type certainty (nothing worth a human
 * reviewing either way). Inside the review band (40-49): REVIEW. At/above the match floor:
 * a confidently-classified opportunity gets its normal URGENT/HIGH/LOW tier; a
 * TYPE_UNCERTAIN one is capped at REVIEW — never an automatic MATCH.
 */
export function deriveOutcome(score: number, uncertain: boolean): { status: MatchOutcome; priority: MatchPriority | null } {
  if (score < REVIEW_BAND_MIN) return { status: 'REJECTED', priority: null }
  if (isInReviewBand(score) || uncertain) return { status: 'REVIEW', priority: null }
  return { status: 'MATCH', priority: matchPriorityFor(score) }
}
