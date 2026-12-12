import { classifyOpportunityType } from '../../../../src/services/agents/marketing/classifier'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function opportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-1',
    original_url: 'https://remotive.com/remote-jobs/rm-1',
    title: 'Automation Engineer',
    description_raw: 'Build automation workflows.',
    posted_at: new Date(),
    budget: { type: 'unknown', amount: null, currency: 'EUR', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
    ...overrides,
  }
}

describe('classifyOpportunityType — signal 1: employment_hint (decisive)', () => {
  test('"contract"/"freelance" hints classify as inbound_freelance, never uncertain', () => {
    expect(classifyOpportunityType(opportunity({ employment_hint: 'contract' }))).toEqual(
      expect.objectContaining({ type: 'inbound_freelance', uncertain: false })
    )
    expect(classifyOpportunityType(opportunity({ employment_hint: 'freelance' }))).toEqual(
      expect.objectContaining({ type: 'inbound_freelance', uncertain: false })
    )
  })

  test('"full_time"/"part_time" hints classify as inbound_employment, never uncertain', () => {
    expect(classifyOpportunityType(opportunity({ employment_hint: 'full_time' }))).toEqual(
      expect.objectContaining({ type: 'inbound_employment', uncertain: false })
    )
    expect(classifyOpportunityType(opportunity({ employment_hint: 'part_time' }))).toEqual(
      expect.objectContaining({ type: 'inbound_employment', uncertain: false })
    )
  })

  test('the hint wins outright even when the text markers point the other way', () => {
    const result = classifyOpportunityType(
      opportunity({
        employment_hint: 'full_time',
        title: 'Freelance contractor role, hourly rate, project-based',
        description_raw: 'Fixed-price project, 1099 contractor basis.',
      })
    )
    expect(result.type).toBe('inbound_employment')
    expect(result.uncertain).toBe(false)
  })

  test('an unrecognized hint falls through to the heuristic cascade', () => {
    const result = classifyOpportunityType(
      opportunity({ employment_hint: 'internship', title: 'Freelance contractor', description_raw: 'Contract basis work.' })
    )
    expect(result.type).toBe('inbound_freelance')
  })
})

describe('classifyOpportunityType — signal 2: text markers (no hint)', () => {
  test('freelance markers (freelance/contractor/1099/hourly rate) classify as inbound_freelance', () => {
    const result = classifyOpportunityType(
      opportunity({ title: 'Freelance Contractor', description_raw: 'Hourly rate, 1099 basis, contract basis engagement.' })
    )
    expect(result.type).toBe('inbound_freelance')
    expect(result.uncertain).toBe(false)
  })

  test('employment markers (permanent/salaried/benefits/PTO/pension) classify as inbound_employment', () => {
    const result = classifyOpportunityType(
      opportunity({
        title: 'Permanent position',
        description_raw: 'Salaried role with benefits, PTO, and pension contributions.',
      })
    )
    expect(result.type).toBe('inbound_employment')
    expect(result.uncertain).toBe(false)
  })

  test('bare "full-time" counts as an employment marker', () => {
    const result = classifyOpportunityType(
      opportunity({ title: 'Full-time React Developer', description_raw: 'Join our team, W-2 employee, probation period applies.' })
    )
    expect(result.type).toBe('inbound_employment')
  })

  test('"full-time availability" does NOT count as an employment marker (freelance hours commitment)', () => {
    const result = classifyOpportunityType(
      opportunity({
        title: 'Freelance Contractor',
        description_raw: 'Requires full-time availability for the next 3 months, hourly rate negotiable.',
      })
    )
    expect(result.type).toBe('inbound_freelance')
  })
})

describe('classifyOpportunityType — signal 3: budget shape (weak)', () => {
  test('hourly budget nudges toward freelance when nothing else signals', () => {
    const result = classifyOpportunityType(
      opportunity({
        title: 'Automation Role', // no text markers
        budget: { type: 'hourly', amount: null, currency: 'EUR', rate_min: 50, rate_max: 70 },
        platform: 'manual', // no platform tiebreaker either
      })
    )
    expect(result.type).toBe('inbound_freelance')
  })

  test('a high fixed/annual amount with no project words nudges toward employment', () => {
    const result = classifyOpportunityType(
      opportunity({
        title: 'Automation Role',
        budget: { type: 'fixed', amount: 65000, currency: 'EUR', rate_min: null, rate_max: null },
        platform: 'manual',
      })
    )
    expect(result.type).toBe('inbound_employment')
  })

  test('a high fixed amount WITH project words does not get the employment nudge', () => {
    const result = classifyOpportunityType(
      opportunity({
        title: 'Fixed-price project',
        budget: { type: 'fixed', amount: 65000, currency: 'EUR', rate_min: null, rate_max: null },
        platform: 'manual',
      })
    )
    // "fixed-price" is itself a freelance marker (stronger signal), so this
    // should land freelance despite the high amount.
    expect(result.type).toBe('inbound_freelance')
  })
})

describe('classifyOpportunityType — signal 4: platform prior (tiebreaker only)', () => {
  test('remotive breaks a true tie toward freelance', () => {
    const result = classifyOpportunityType(opportunity({ title: 'Automation Role', platform: 'remotive' }))
    expect(result.type).toBe('inbound_freelance')
    expect(result.uncertain).toBe(true) // margin is only 1 (the tiebreak point itself) — still < 2
  })

  test('linkedin breaks a true tie toward employment', () => {
    const result = classifyOpportunityType(opportunity({ title: 'Automation Role', platform: 'linkedin' }))
    expect(result.type).toBe('inbound_employment')
    expect(result.uncertain).toBe(true)
  })

  test('the tiebreaker is NOT applied when signals 2/3 already resolved it', () => {
    const result = classifyOpportunityType(
      opportunity({
        title: 'Freelance Contractor', // freelance marker: +3
        platform: 'linkedin', // would push employment if applied — must not be, since not tied
      })
    )
    expect(result.type).toBe('inbound_freelance')
    expect(result.uncertain).toBe(false) // margin 3, decisive
  })
})

describe('classifyOpportunityType — TYPE_UNCERTAIN (margin < 2)', () => {
  test('no signals at all → true 0-0 tie on a platform with no prior (manual) → uncertain', () => {
    const result = classifyOpportunityType(opportunity({ title: 'Generic Role', platform: 'manual' }))
    expect(result.uncertain).toBe(true)
    expect(result.reason).toContain('TYPE_UNCERTAIN')
  })

  test('a decisive margin (>= 2) is never uncertain', () => {
    const result = classifyOpportunityType(
      opportunity({ title: 'Freelance Contractor', description_raw: '1099 basis, hourly rate.' })
    )
    expect(result.uncertain).toBe(false)
  })
})
