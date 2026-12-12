import { companyTitleKey, dedupeAcrossSources } from '../../../../src/services/agents/marketing/crossSourceDedupe'
import type { OpportunityRaw, Platform } from '../../../../src/services/agents/marketing/tracker'

function job(platform: Platform, id: string, overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform,
    platform_job_id: id,
    original_url: `https://example.test/${platform}/${id}`,
    title: 'Senior Automation Engineer',
    description_raw: 'desc',
    posted_at: new Date('2026-10-01T00:00:00Z'),
    budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme BV', country: null, rating: null, reviews_count: null },
    ...overrides,
  }
}

describe('companyTitleKey', () => {
  test('is case, accent, punctuation and whitespace insensitive', () => {
    const a = companyTitleKey(job('jobicy', 'a', { client: { name: 'Café  Acme, B.V.', country: null, rating: null, reviews_count: null }, title: 'Automation Engineer (Remote)' }))
    const b = companyTitleKey(job('himalayas', 'b', { client: { name: 'cafe acme b v', country: null, rating: null, reviews_count: null }, title: 'automation engineer remote' }))
    expect(a).toBe(b)
    expect(a).not.toBeNull()
  })

  test('is null when the company or the title is empty', () => {
    expect(companyTitleKey(job('jobicy', 'a', { client: { name: null, country: null, rating: null, reviews_count: null } }))).toBeNull()
    expect(companyTitleKey(job('jobicy', 'a', { client: { name: '  ', country: null, rating: null, reviews_count: null } }))).toBeNull()
    expect(companyTitleKey(job('jobicy', 'a', { title: '!!!' }))).toBeNull()
  })
})

describe('dedupeAcrossSources', () => {
  test('the same company+title on two sources keeps exactly one and counts the loser\'s platform', () => {
    const { kept, droppedByPlatform } = dedupeAcrossSources([job('remotive', 'r1'), job('jobicy', 'j1')])

    expect(kept).toHaveLength(1)
    expect(droppedByPlatform).toEqual({ remotive: 1 }) // jobicy outranks remotive on the platform tie-break
    expect(kept[0].platform).toBe('jobicy')
  })

  test('similar but not exactly equal titles are never merged (no similarity matching)', () => {
    const { kept } = dedupeAcrossSources([job('remotive', 'r1'), job('jobicy', 'j1', { title: 'Senior Automation Engineers' })])
    expect(kept).toHaveLength(2)
  })

  test('same title at a different company is kept', () => {
    const other = { name: 'Other Co', country: null, rating: null, reviews_count: null }
    expect(dedupeAcrossSources([job('remotive', 'r1'), job('jobicy', 'j1', { client: other })]).kept).toHaveLength(2)
  })

  test('same-platform repeats are left to the existing dedupe, not dropped here', () => {
    const { kept, droppedByPlatform } = dedupeAcrossSources([job('remotive', 'r1'), job('remotive', 'r2')])
    expect(kept).toHaveLength(2)
    expect(droppedByPlatform).toEqual({})
  })

  test('postings without a company are never deduplicated', () => {
    const noCompany = { name: null, country: null, rating: null, reviews_count: null }
    expect(dedupeAcrossSources([job('remotive', 'r1', { client: noCompany }), job('jobicy', 'j1', { client: noCompany })]).kept).toHaveLength(2)
  })

  describe('tie-break (fixed, independent of input order)', () => {
    const pick = (a: OpportunityRaw, b: OpportunityRaw): string => {
      const forward = dedupeAcrossSources([a, b]).kept.map(o => o.platform_job_id)
      const backward = dedupeAcrossSources([b, a]).kept.map(o => o.platform_job_id)
      expect(forward).toEqual(backward)
      return forward[0] as string
    }

    test('1. a known posted_at beats an unknown one, even from a lower-priority source', () => {
      expect(pick(job('himalayas', 'h', { posted_at: null }), job('remotive', 'r'))).toBe('r')
    })

    test('2. with both dated, the longer description wins, even from a lower-priority source', () => {
      expect(pick(job('himalayas', 'h', { description_raw: 'short' }), job('remotive', 'r', { description_raw: 'a much longer description' }))).toBe('r')
    })

    test('3. otherwise platform priority decides: himalayas > jobicy > remotive', () => {
      expect(pick(job('remotive', 'r'), job('jobicy', 'j'))).toBe('j')
      expect(pick(job('jobicy', 'j'), job('himalayas', 'h'))).toBe('h')
    })

    test('with three sources the single best one survives and survivors keep input order', () => {
      const other = { name: 'Other Co', country: null, rating: null, reviews_count: null }
      const { kept } = dedupeAcrossSources([job('remotive', 'r'), job('jobicy', 'x', { client: other }), job('himalayas', 'h'), job('jobicy', 'j')])
      expect(kept.map(o => o.platform_job_id)).toEqual(['x', 'h'])
    })
  })
})
