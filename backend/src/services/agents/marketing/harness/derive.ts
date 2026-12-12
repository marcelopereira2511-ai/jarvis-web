import type { VariantOutcome } from './run'
import { missingMandatoryCapFor } from '../matcherFlags'
import {
  MISSING_MANDATORY_CAP_FLAG,
  SCORE_IN_REVIEW_BAND_FLAG,
  TYPE_UNCERTAIN_FLAG,
  deriveOutcome,
  isInReviewBand,
} from '../scoring'
import { VARIANT_FLAGS } from './plan'

const CAPPED_FLAGS = { ...VARIANT_FLAGS.shadow, missingMandatoryCap: true }

/**
 * The `capped` variant, computed from the `shadow` answer without another model call. The cap is a
 * pure function of the shadow score and its validated missing_mandatory list, and the outcome comes
 * from the same missingMandatoryCapFor / deriveOutcome the matcher uses, so this equals what a real
 * run with both flags on would have produced from the same model answer. Hard-filtered and failed
 * items pass through unchanged.
 */
export function deriveCapped(shadow: VariantOutcome): VariantOutcome {
  if (shadow.score === null || shadow.status === null) return shadow
  const cap = missingMandatoryCapFor(CAPPED_FLAGS, shadow.missingMandatory.length)
  if (cap === null || shadow.score <= cap) return shadow

  const uncertain = shadow.redFlags.includes(TYPE_UNCERTAIN_FLAG)
  const { status } = deriveOutcome(cap, uncertain)
  // Same order as the matcher's buildRedFlags: the model's own flags, the cap, the band, then uncertain.
  const modelFlags = shadow.redFlags.filter(flag => flag !== SCORE_IN_REVIEW_BAND_FLAG && flag !== TYPE_UNCERTAIN_FLAG)
  return {
    ...shadow,
    status,
    score: cap,
    scoreBeforeCap: shadow.score,
    redFlags: [
      ...modelFlags,
      MISSING_MANDATORY_CAP_FLAG,
      ...(isInReviewBand(cap) ? [SCORE_IN_REVIEW_BAND_FLAG] : []),
      ...(uncertain ? [TYPE_UNCERTAIN_FLAG] : []),
    ],
  }
}
