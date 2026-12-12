import { limitSkipped, skippedEntry, trySkippedEntry, MAX_SKIPPED_ENTRIES, type SkippedEntry } from '../../../../src/services/agents/marketing/skipped'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function raw(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'jobicy',
    platform_job_id: '1',
    original_url: 'https://example.test/1',
    title: 'Customer Success Manager',
    description_raw: 'A long description that must never be copied into the summary',
    posted_at: new Date('2026-10-03T12:30:00Z'),
    budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true,
    location: 'Europe',
    client: { name: 'Acme', country: null, rating: null, reviews_count: null },
    ...overrides,
  }
}

const entry = (reason: SkippedEntry['reason'], title: string): SkippedEntry => ({ title, company: 'Acme', date: null, reason })

describe('skippedEntry', () => {
  test('keeps title, company, date (day only), reason and the pre-filter reason, no description', () => {
    const result = skippedEntry(raw({ prefilter_match: 'keyword:customer success' }), 'ineligible')
    expect(result).toEqual({ title: 'Customer Success Manager', company: 'Acme', date: '2026-10-03', reason: 'ineligible', via: 'keyword:customer success' })
    expect(JSON.stringify(result)).not.toContain('long description')
  })

  test('has no via without a pre-filter reason, and a null date without posted_at', () => {
    const result = skippedEntry(raw({ posted_at: null }), 'capped')
    expect(result).toEqual({ title: 'Customer Success Manager', company: 'Acme', date: null, reason: 'capped' })
  })

  test('truncates an absurdly long title', () => {
    expect(skippedEntry(raw({ title: 'x'.repeat(500) }), 'capped').title).toHaveLength(120)
  })
})

describe('trySkippedEntry', () => {
  test('a posting that cannot be converted is not listed, and does not throw', () => {
    expect(trySkippedEntry(() => { throw new Error('bad') }, 'ineligible')).toEqual([])
    expect(trySkippedEntry(() => raw(), 'filter')).toHaveLength(1)
  })
})

describe('limitSkipped', () => {
  test('under the ceiling everything is kept in order, nothing omitted', () => {
    const result = limitSkipped({ jobicy: [entry('capped', 'a'), entry('ineligible', 'b')], himalayas: [entry('dedup', 'c')] })
    expect(result.jobicy).toEqual({ entries: [entry('capped', 'a'), entry('ineligible', 'b')], omitted: 0 })
    expect(result.himalayas).toEqual({ entries: [entry('dedup', 'c')], omitted: 0 })
  })

  test('over the ceiling, capped entries win over ineligible, filter and dedup; the omitted count per source is exact', () => {
    const result = limitSkipped(
      { jobicy: [entry('dedup', 'd1'), entry('ineligible', 'i1'), entry('capped', 'c1')], himalayas: [entry('capped', 'c2'), entry('dedup', 'd2')] },
      3
    )
    expect(result.jobicy?.entries.map(e => e.title)).toEqual(['i1', 'c1'])
    expect(result.himalayas?.entries.map(e => e.title)).toEqual(['c2'])
    expect(result.jobicy?.omitted).toBe(1)
    expect(result.himalayas?.omitted).toBe(1)
  })

  test('the default ceiling is 150 entries over all sources together', () => {
    const many = Array.from({ length: 200 }, (_, i) => entry('capped', `t${i}`))
    const result = limitSkipped({ himalayas: many.slice(0, 120), jobicy: many.slice(120) })
    const kept = (result.himalayas?.entries.length ?? 0) + (result.jobicy?.entries.length ?? 0)
    expect(MAX_SKIPPED_ENTRIES).toBe(150)
    expect(kept).toBe(150)
    expect((result.himalayas?.omitted ?? 0) + (result.jobicy?.omitted ?? 0)).toBe(50)
  })
})
