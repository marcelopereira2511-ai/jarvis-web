import type { OpportunityRaw } from './tracker'
import type { OpportunityType } from '../opportunityType'

// Bloco 2 — opportunity_type classifier (Lead Pipeline doc item 7b: "usar
// campo de employment type quando existir, Claude quando não"). The exact
// signal ORDER and STRUCTURE below (employment_hint decisive, text markers
// second, budget shape weak/third, platform prior as a tiebreaker only, <2
// point margin → uncertain/REVIEW-capped) is the user's own decided design,
// not inferred. The individual point VALUES for signals 2-4 (marker weight,
// budget-signal weight, tiebreaker weight) were NOT specified — those are
// this session's own calibration, called out below where each is defined.
// They only matter for opportunities whose source has no employment_hint at
// all; Remotive (today's only live adapter) always sets one, so this
// fallback path is currently inert in production, same as it was before
// Bloco 2 — low risk to revisit later if a future adapter needs it tuned.

export interface ClassificationResult {
  type: OpportunityType
  /** True when the margin between the two candidate types was < 2 points —
   *  matcher.ts must cap the outcome at REVIEW in this case, never MATCH,
   *  regardless of the computed score. */
  uncertain: boolean
  /** Human-readable reason, folded into match_summary for a REVIEW-capped
   *  opportunity so a human reviewing it can see why the type was unclear. */
  reason: string
}

// ─── Signal 1: employment_hint (decisive) ─────────────────────────────────
// Set by the adapter from the source's own structured employment-type field
// (Remotive's job_type). When present and recognized, it wins outright — no
// scoring, no margin, never uncertain from this signal alone.
const FREELANCE_HINTS = new Set(['contract', 'freelance'])
const EMPLOYMENT_HINTS = new Set(['full_time', 'part_time'])

function classifyFromHint(hint: string | null | undefined): OpportunityType | null {
  if (!hint) return null
  const normalized = hint.toLowerCase().trim()
  if (FREELANCE_HINTS.has(normalized)) return 'inbound_freelance'
  if (EMPLOYMENT_HINTS.has(normalized)) return 'inbound_employment'
  return null
}

// ─── Signal 2: text markers ────────────────────────────────────────────────
// Exact phrase list per the user's brief. "full-time" is handled separately
// below (reused verbatim from the pre-Bloco-2 hard filter's exemption logic)
// because "full-time availability" describes a freelance contract's hourly
// commitment, not an employment type, and must not count as an employment
// marker — every other phrase here has no equivalent ambiguity.
const FREELANCE_MARKER_PATTERNS: RegExp[] = [
  /\bfreelance\b/i,
  /\bcontractor\b/i,
  /\bcontract basis\b/i,
  /\bproject[- ]based\b/i,
  /\bfixed[- ]price\b/i,
  /\bhourly rate\b/i,
  /\b1099\b/i,
]

const EMPLOYMENT_MARKER_PATTERNS: RegExp[] = [
  /\bpermanent (position|role|employee|contract|placement)\b/i,
  /\bpermanent employment\b/i,
  /\bsalaried (position|role|employee)\b/i,
  /\bW-?2 (employee|position|role)\b/i,
  /\bCDI\b/, // French "contrat à durée indéterminée" — indefinite/permanent contract
  /\bbenefits?\b/i,
  /\bPTO\b/,
  /\bpension\b/i,
  /\bequity\b/i,
  /\bprobation\b/i,
]

// Reused verbatim from the pre-Bloco-2 hard filter (matcher.ts, now removed
// from there): "full-time"/"full time" on its own usually does signal an
// employment position, but "full-time availability" or "available full-time"
// describes an hours commitment a freelancer can be asked for too — exempted
// so it doesn't count as an employment marker.
const FULL_TIME_PATTERN = /\bfull[- ]?time\b/gi
const FULL_TIME_EXEMPT_BEFORE = /\b(requires|available)\s*$/i
const FULL_TIME_EXEMPT_AFTER = /^\s*availability\b/i
const CONTEXT_WINDOW_CHARS = 15

function hasNonExemptFullTimeMention(text: string): boolean {
  const matches = [...text.matchAll(FULL_TIME_PATTERN)]
  return matches.some(match => {
    const matchIndex = match.index ?? 0
    const before = text.slice(Math.max(0, matchIndex - CONTEXT_WINDOW_CHARS), matchIndex)
    const after = text.slice(matchIndex + match[0].length, matchIndex + match[0].length + CONTEXT_WINDOW_CHARS)
    const exempt = FULL_TIME_EXEMPT_BEFORE.test(before) || FULL_TIME_EXEMPT_AFTER.test(after)
    return !exempt
  })
}

// Point value per matched marker — this session's own calibration (not
// specified in the brief), picked to make text markers a clearly stronger
// signal than the weak budget-shape signal below without being so strong
// that a single incidental word match (e.g. "equity") can override several
// budget/platform signals pointing the other way.
const MARKER_POINTS = 3

function countMarkerPoints(text: string, patterns: RegExp[]): number {
  return patterns.filter(pattern => pattern.test(text)).length * MARKER_POINTS
}

interface SignalTally {
  freelance: number
  employment: number
}

function applyTextMarkerSignal(opportunity: OpportunityRaw, tally: SignalTally): void {
  const text = `${opportunity.title}\n${opportunity.description_raw}`
  tally.freelance += countMarkerPoints(text, FREELANCE_MARKER_PATTERNS)
  tally.employment += countMarkerPoints(text, EMPLOYMENT_MARKER_PATTERNS)
  if (hasNonExemptFullTimeMention(text)) tally.employment += MARKER_POINTS
}

// ─── Signal 3: budget shape (weak weight per the brief) ───────────────────
// hourly → freelance; a high fixed/annual amount with no project-type words
// already present → employment. The exact "alto" (high) threshold wasn't
// given a number in the brief — €/$40k is this session's own calibration
// (a plausible floor for an annual salary figure, well above any realistic
// fixed-price freelance project quoted in the same currency-agnostic field).
const BUDGET_SIGNAL_POINTS = 1
const ANNUAL_HIGH_BUDGET_THRESHOLD = 40000

function applyBudgetShapeSignal(opportunity: OpportunityRaw, tally: SignalTally): void {
  const { budget } = opportunity
  if (budget.type === 'hourly') {
    tally.freelance += BUDGET_SIGNAL_POINTS
    return
  }
  if (budget.type !== 'fixed') return

  const amount = budget.amount ?? budget.rate_max
  if (amount === null || amount < ANNUAL_HIGH_BUDGET_THRESHOLD) return

  const text = `${opportunity.title}\n${opportunity.description_raw}`
  const hasProjectWords = FREELANCE_MARKER_PATTERNS.some(pattern => pattern.test(text))
  if (!hasProjectWords) tally.employment += BUDGET_SIGNAL_POINTS
}

// ─── Signal 4: platform prior (tiebreaker only) ───────────────────────────
// Applied ONLY when signals 2+3 leave an exact tie — a genuine tiebreaker,
// not a general-purpose nudge added every time. Weight (1 point) matches the
// budget signal's weak weight since neither number was specified explicitly
// beyond "weak"/"tiebreaker" — this session's own calibration.
const PLATFORM_TIEBREAK_POINTS = 1

function applyPlatformTiebreak(opportunity: OpportunityRaw, tally: SignalTally): void {
  if (tally.freelance !== tally.employment) return
  if (opportunity.platform === 'remotive') tally.freelance += PLATFORM_TIEBREAK_POINTS
  else if (opportunity.platform === 'linkedin') tally.employment += PLATFORM_TIEBREAK_POINTS
}

const UNCERTAIN_MARGIN = 2

function classifyByHeuristics(opportunity: OpportunityRaw): ClassificationResult {
  const tally: SignalTally = { freelance: 0, employment: 0 }
  applyTextMarkerSignal(opportunity, tally)
  applyBudgetShapeSignal(opportunity, tally)
  applyPlatformTiebreak(opportunity, tally)

  const margin = Math.abs(tally.freelance - tally.employment)
  const type: OpportunityType = tally.employment > tally.freelance ? 'inbound_employment' : 'inbound_freelance'
  const uncertain = margin < UNCERTAIN_MARGIN

  return {
    type,
    uncertain,
    reason: uncertain
      ? `TYPE_UNCERTAIN: heuristic scoring too close to call (freelance=${tally.freelance}, employment=${tally.employment}) — capped to REVIEW`
      : `Classified via text/budget/platform heuristics (freelance=${tally.freelance}, employment=${tally.employment})`,
  }
}

/**
 * Decides an opportunity's type: employment_hint wins outright when present
 * and recognized (never uncertain); otherwise falls back to the heuristic
 * cascade above (text markers → budget shape → platform tiebreaker), which
 * can come back `uncertain: true` on a close call — matcher.ts must then cap
 * the outcome at REVIEW regardless of the eventual score.
 */
export function classifyOpportunityType(opportunity: OpportunityRaw): ClassificationResult {
  const fromHint = classifyFromHint(opportunity.employment_hint)
  if (fromHint) {
    return { type: fromHint, uncertain: false, reason: `employment_hint="${opportunity.employment_hint}" (decisive)` }
  }
  return classifyByHeuristics(opportunity)
}
