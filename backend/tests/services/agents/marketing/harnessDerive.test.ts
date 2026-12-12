// The harness derives the `capped` variant from a shadow run. This proves the derivation equals what
// the real matcher produces with both flags on from the very same model answer.
const mockCreate = jest.fn()
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } })))
const mockLoadProfileContext = jest.fn()
jest.mock('../../../../src/services/agents/profileContext', () => ({ loadProfileContext: mockLoadProfileContext }))

import { scoreOpportunity } from '../../../../src/services/agents/marketing/matcher'
import { deriveCapped } from '../../../../src/services/agents/marketing/harness/derive'
import { VARIANT_FLAGS } from '../../../../src/services/agents/marketing/harness/plan'
import type { VariantOutcome } from '../../../../src/services/agents/marketing/harness/run'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

const PROFILE = { cv: 'CV', profile_md: 'PROFILE', target_roles: 'ROLES', pivot_narrative: 'PIVOT', offer_preferences: 'OFFER', icp: null }
const DESCRIPTION = 'Full-time remote role. Requires 5+ years of Salesforce administration. Candidates must have a CISSP certification.'
const ONE = { requirement: 'Salesforce', evidence: 'Requires 5+ years of Salesforce administration' }
const TWO = { requirement: 'CISSP', evidence: 'Candidates must have a CISSP certification' }

function employment(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'himalayas', platform_job_id: 'h-1', original_url: 'https://himalayas.app/x', title: 'AI Automation Specialist', description_raw: DESCRIPTION,
    posted_at: new Date(), budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null }, remote: true, location: 'Worldwide',
    client: { name: 'Acme', country: null, rating: null, reviews_count: null }, employment_hint: 'full_time', ...overrides,
  }
}

// Fills the rubric dimensions in order up to their maximums so any total from 0 to 100 is a valid breakdown.
function breakdownFor(total: number, maxes: Record<string, number>): Record<string, number> {
  let left = total
  return Object.fromEntries(Object.entries(maxes).map(([key, max]) => { const value = Math.min(max, left); left -= value; return [key, value] }))
}
const EMPLOYMENT_MAXES = { role_fit: 30, skills_fit: 25, seniority_fit: 15, eligibility_language_fit: 15, strategic_fit: 15 }
const FREELANCE_MAXES = { technical_fit: 40, commercial_fit: 25, operational_fit: 20, strategic_fit: 15 }
const answer = (total: number, missing: unknown[], maxes: Record<string, number> = EMPLOYMENT_MAXES) => ({
  choices: [{ message: { content: JSON.stringify({ score_breakdown: breakdownFor(total, maxes), match_summary: 'ok', fit_rationale: 'ok', red_flags: [], missing_mandatory: missing }) } }],
})

function asOutcome(r: Awaited<ReturnType<typeof scoreOpportunity>>): VariantOutcome {
  return {
    status: r.status, score: r.score, scoreBeforeCap: r.score_before_cap ?? null, hardFilter: r.hard_filter_triggered,
    missingMandatory: r.missing_mandatory ?? [], rejectedMissingMandatory: r.missing_mandatory_rejected ?? 0,
    rejectedMissingMandatoryItems: r.missing_mandatory_rejected_items ?? [], summary: r.match_summary, fitRationale: r.fit_rationale, redFlags: r.red_flags, error: null,
  }
}

async function realShadowAndCapped(total: number, missing: unknown[], opp: OpportunityRaw, maxes: Record<string, number> = EMPLOYMENT_MAXES) {
  mockCreate.mockResolvedValueOnce(answer(total, missing, maxes))
  const shadow = asOutcome(await scoreOpportunity(opp, VARIANT_FLAGS.shadow))
  mockCreate.mockResolvedValueOnce(answer(total, missing, maxes))
  const real = asOutcome(await scoreOpportunity(opp, { missingMandatoryPrompt: true, missingMandatoryCap: true }))
  return { shadow, real }
}

// The derived variant keeps the shadow run's summary text; the real matcher also writes a cap note into it.
const withoutSummary = (outcome: VariantOutcome) => ({ ...outcome, summary: null })

beforeEach(() => {
  mockCreate.mockReset()
  mockLoadProfileContext.mockReset().mockResolvedValue(PROFILE)
})

describe('deriveCapped equals a real run with both flags on', () => {
  test.each([
    ['no missing requirement', 78, []],
    ['one missing, score above 69', 78, [ONE]],
    ['one missing, score under 69', 62, [ONE]],
    ['two missing, score above 49', 78, [ONE, TWO]],
    ['two missing, score under 49', 45, [ONE, TWO]],
    ['one invalid item only (not quoted)', 78, [{ requirement: 'AWS', evidence: 'AWS is required' }]],
  ])('%s', async (_name, total, missing) => {
    const { shadow, real } = await realShadowAndCapped(total, missing, employment())
    expect(withoutSummary(deriveCapped(shadow))).toEqual(withoutSummary(real))
  })

  test('a TYPE_UNCERTAIN posting stays capped at REVIEW whatever the tier', async () => {
    // No employment hint and no type wording: the classifier guesses (freelance) and flags it uncertain.
    const uncertain = employment({ employment_hint: null, title: 'Operations Specialist', description_raw: 'Requires 5+ years of Salesforce administration. Candidates must have a CISSP certification.' })
    const { shadow, real } = await realShadowAndCapped(78, [ONE], uncertain, FREELANCE_MAXES)
    expect(shadow.redFlags).toContain('TYPE_UNCERTAIN')
    expect(shadow.status).toBe('REVIEW')
    expect(withoutSummary(deriveCapped(shadow))).toEqual(withoutSummary(real))
  })

  test('a failed shadow outcome passes through', () => {
    const failed: VariantOutcome = { status: null, score: null, scoreBeforeCap: null, hardFilter: null, missingMandatory: [], rejectedMissingMandatory: 0, rejectedMissingMandatoryItems: [], summary: null, fitRationale: null, redFlags: [], error: 'x' }
    expect(deriveCapped(failed)).toBe(failed)
  })
})
