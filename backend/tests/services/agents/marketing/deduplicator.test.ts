// A single builder shape that answers both query styles isAlreadySeen() uses
// (`.maybeSingle()` for the id-match lookup, `await`-the-builder-itself for
// the title scan) with the same result — so a test doesn't need to know in
// advance which code path a given call will take.
function builderResolvingTo(result: { data: unknown; error: { message: string } | null }) {
  const builder: Record<string, jest.Mock> = {}
  builder.select = jest.fn(() => builder)
  builder.eq = jest.fn(() => builder)
  builder.maybeSingle = jest.fn(() => Promise.resolve(result))
  ;(builder as unknown as { then: PromiseLike<unknown>['then'] }).then = (resolve, reject) =>
    Promise.resolve(result).then(resolve, reject)
  return builder
}

function makeIdMatchBuilder(matched: { id: string } | null) {
  return builderResolvingTo({ data: matched, error: null })
}

function makeTitleScanBuilder(rows: { title: string; client_name?: string | null }[]) {
  return builderResolvingTo({ data: rows, error: null })
}

const mockFrom = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({ from: mockFrom })),
}))

import { cosineSimilarity, isAlreadySeen, filterNew } from '../../../../src/services/agents/marketing/deduplicator'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function rawOpportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-123',
    original_url: 'https://remotive.com/remote-jobs/rm-123',
    title: 'Need a React developer',
    description_raw: 'Build a dashboard in React + TypeScript.',
    posted_at: null,
    budget: { type: 'fixed', amount: 2000, currency: 'EUR', rate_min: null, rate_max: null },
    remote: true,
    location: null,
    client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
    ...overrides,
  }
}

beforeEach(() => {
  mockFrom.mockReset()
  mockFrom.mockImplementation(() => builderResolvingTo({ data: null, error: null }))
})

describe('cosineSimilarity', () => {
  test('is 1 for identical titles', () => {
    expect(cosineSimilarity('React Developer Needed', 'React Developer Needed')).toBeCloseTo(1, 10)
  })

  test('is 1 for the same words in a different order/case', () => {
    expect(cosineSimilarity('React Developer Needed', 'needed developer react')).toBeCloseTo(1, 10)
  })

  test('is high (>=0.85) for near-duplicate wording (one word dropped)', () => {
    const similarity = cosineSimilarity(
      'React developer needed for dashboard project',
      'React developer needed dashboard project'
    )
    expect(similarity).toBeGreaterThanOrEqual(0.85)
  })

  test('is low for unrelated titles', () => {
    expect(cosineSimilarity('React frontend developer needed', 'Bookkeeper for small business')).toBeLessThan(0.3)
  })

  test('is 0 when either title has no usable tokens', () => {
    expect(cosineSimilarity('', 'React developer')).toBe(0)
    expect(cosineSimilarity('!!!', 'React developer')).toBe(0)
  })
})

describe('isAlreadySeen', () => {
  test('returns true on an exact platform_job_id match, without checking titles', async () => {
    const idCheckBuilder = makeIdMatchBuilder({ id: 'opp-1' })
    mockFrom.mockImplementationOnce(() => idCheckBuilder)

    const seen = await isAlreadySeen('remotive', 'rm-123', 'Need a React developer')

    expect(seen).toBe(true)
    expect(idCheckBuilder.eq).toHaveBeenNthCalledWith(1, 'platform', 'remotive')
    expect(idCheckBuilder.eq).toHaveBeenNthCalledWith(2, 'platform_job_id', 'rm-123')
    expect(mockFrom).toHaveBeenCalledTimes(1) // no title-scan needed once the id matched
  })

  test('falls through to the title scan when no platform_job_id match is found', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Need a React developer', client_name: 'Acme BV' }]))

    // Same words as the existing row, just reordered/recased — a real
    // duplicate, not a paraphrase (cosineSimilarity has its own tests for
    // partial overlap; this one only checks isAlreadySeen's control flow).
    const seen = await isAlreadySeen('linkedin', 'li-999', 'react developer a need', 'Acme BV')

    expect(seen).toBe(true)
    expect(mockFrom).toHaveBeenCalledTimes(2)
  })

  test('runs only the title scan when no platform_job_id is given', async () => {
    mockFrom.mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Need a React developer', client_name: 'Acme BV' }]))

    const seen = await isAlreadySeen('linkedin', null, 'react developer a need', 'Acme BV')

    expect(seen).toBe(true)
    expect(mockFrom).toHaveBeenCalledTimes(1)
  })

  test('matches a similar title regardless of platform (cross-platform dedup)', async () => {
    mockFrom.mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Need a React developer', client_name: 'Acme BV' }]))

    // Seen originally (elsewhere) under a different title casing/order, now
    // checked from LinkedIn with no job id at all — the title scan itself
    // carries no platform filter.
    const seen = await isAlreadySeen('linkedin', null, 'react developer a need', 'Acme BV')

    expect(seen).toBe(true)
  })

  test('returns false when nothing matches by id or title', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Bookkeeper for small business', client_name: 'Acme BV' }]))

    await expect(isAlreadySeen('remotive', 'rm-1', 'React frontend developer', 'Acme BV')).resolves.toBe(false)
  })

  test('throws when the id check itself fails', async () => {
    mockFrom.mockImplementationOnce(() => builderResolvingTo({ data: null, error: { message: 'Supabase down' } }))

    await expect(isAlreadySeen('remotive', 'rm-1', 'Title')).rejects.toThrow('Supabase down')
  })

  test('throws when the title scan itself fails', async () => {
    mockFrom.mockImplementationOnce(() => builderResolvingTo({ data: null, error: { message: 'relation does not exist' } }))

    await expect(isAlreadySeen('remotive', null, 'Title', 'Acme BV')).rejects.toThrow('relation does not exist')
  })
})

describe('filterNew', () => {
  test('keeps an opportunity the DB has not seen before', async () => {
    mockFrom.mockImplementation(() => makeTitleScanBuilder([]))

    const opportunity = rawOpportunity({ platform_job_id: null })
    const result = await filterNew([opportunity])

    expect(result).toEqual([opportunity])
  })

  test('drops an opportunity already in the DB by platform_job_id', async () => {
    mockFrom.mockImplementationOnce(() => makeIdMatchBuilder({ id: 'opp-1' }))

    const result = await filterNew([rawOpportunity()])

    expect(result).toEqual([])
  })

  test('cross-platform dedup: the same title from Remotive and LinkedIn in one batch collapses to one entry', async () => {
    mockFrom.mockImplementation(() => makeIdMatchBuilder(null)) // no existing id match for either

    const remotive = rawOpportunity({ platform: 'remotive', platform_job_id: 'rm-1', title: 'Need a React developer' })
    const linkedin = rawOpportunity({ platform: 'linkedin', platform_job_id: 'li-1', title: 'react developer a need' })

    const result = await filterNew([remotive, linkedin])

    expect(result).toEqual([remotive])
  })

  test('preserves order among the survivors', async () => {
    mockFrom.mockImplementation(() => makeIdMatchBuilder(null))

    const a = rawOpportunity({ platform_job_id: 'a', title: 'React developer' })
    const b = rawOpportunity({ platform_job_id: 'b', title: 'Bookkeeper for small business' })

    const result = await filterNew([a, b])

    expect(result).toEqual([a, b])
  })

  test('returns an empty array for an empty batch, without calling Supabase', async () => {
    const result = await filterNew([])

    expect(result).toEqual([])
    expect(mockFrom).not.toHaveBeenCalled()
  })
})

describe('stored rows vs an incoming posting from another source (inbound v2 cross-source)', () => {
  // The title scan compares against EVERY stored row, any platform, any age, and cosine similarity
  // is 1 for equal titles — so a posting a source listed on an earlier day is already caught here
  // without looking at the company. The stored row wins by construction: the incoming one is dropped.
  test('a posting stored from jobicy on an earlier day is a duplicate of the same posting arriving from himalayas today', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Senior Automation Engineer (Remote)', client_name: 'Acme BV' }]))

    const seen = await isAlreadySeen('himalayas', 'h-42', 'senior automation engineer remote', 'Acme BV')

    expect(seen).toBe(true)
  })

  test('filterNew drops the incoming posting and keeps nothing when its twin is already stored', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Senior Automation Engineer', client_name: 'Acme BV' }]))
    const incoming = rawOpportunity({ platform: 'himalayas', platform_job_id: 'h-42', title: 'Senior Automation Engineer' })

    await expect(filterNew([incoming])).resolves.toEqual([])
  })

  test('a different role from another source stays new', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Senior Automation Engineer', client_name: 'Acme BV' }]))
    const incoming = rawOpportunity({ platform: 'himalayas', platform_job_id: 'h-43', title: 'Bookkeeper for small business' })

    await expect(filterNew([incoming])).resolves.toEqual([incoming])
  })
})

describe('company-aware duplicate rule', () => {
  test('same generic title at a different company is not a duplicate', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Customer Success Specialist', client_name: 'iMerit Technology' }]))

    await expect(isAlreadySeen('himalayas', 'h-1', 'Customer Success Specialist', 'garden3d')).resolves.toBe(false)
  })

  test('same company, near-identical title, legal suffix differs: duplicate', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Customer Success Specialist', client_name: 'Acme Inc.' }]))

    await expect(isAlreadySeen('jobicy', 'j-1', 'Customer Success Specialist', 'ACME')).resolves.toBe(true)
  })

  test('an incoming posting with no company is only checked by id, never scanned', async () => {
    mockFrom.mockImplementationOnce(() => makeIdMatchBuilder(null))

    await expect(isAlreadySeen('jobicy', 'j-2', 'Customer Success Specialist', '')).resolves.toBe(false)
    expect(mockFrom).toHaveBeenCalledTimes(1)
  })

  test('a stored row with no company never matches by title', async () => {
    mockFrom
      .mockImplementationOnce(() => makeIdMatchBuilder(null))
      .mockImplementationOnce(() => makeTitleScanBuilder([{ title: 'Customer Success Specialist', client_name: null }]))

    await expect(isAlreadySeen('jobicy', 'j-3', 'Customer Success Specialist', 'Acme BV')).resolves.toBe(false)
  })

  test('filterNew keeps same-title postings from different companies in one batch', async () => {
    mockFrom.mockImplementation(() => makeIdMatchBuilder(null))
    const a = rawOpportunity({ platform_job_id: 'a', title: 'Customer Success Specialist', client: { name: 'iMerit', country: null, rating: null, reviews_count: null } })
    const b = rawOpportunity({ platform_job_id: 'b', title: 'Customer Success Specialist', client: { name: 'garden3d', country: null, rating: null, reviews_count: null } })

    await expect(filterNew([a, b])).resolves.toEqual([a, b])
  })

  test('filterNew collapses same-company near-duplicates in one batch even across platforms', async () => {
    mockFrom.mockImplementation(() => makeIdMatchBuilder(null))
    const a = rawOpportunity({ platform: 'himalayas', platform_job_id: 'a', title: 'Customer Success Specialist' })
    const b = rawOpportunity({ platform: 'jobicy', platform_job_id: 'b', title: 'customer success specialist' })

    await expect(filterNew([a, b])).resolves.toEqual([a])
  })
})
