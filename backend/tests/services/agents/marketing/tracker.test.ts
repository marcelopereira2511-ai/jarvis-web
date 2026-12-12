// Minimal fake of supabase-js's chainable query builder — same shape as
// tests/services/agents/sales/tracker.test.ts. Every chain method returns the
// same builder; awaiting the builder (or .maybeSingle()) resolves to whatever
// `nextResult` currently holds.
let nextResult: { data: unknown; error: { message: string } | null } = { data: null, error: null }
let lastBuilder: Record<string, jest.Mock> | undefined

function makeQueryBuilder() {
  const builder: Record<string, jest.Mock> = {}
  builder.select = jest.fn(() => builder)
  builder.insert = jest.fn(() => builder)
  builder.update = jest.fn(() => builder)
  builder.eq = jest.fn(() => builder)
  builder.order = jest.fn(() => builder)
  builder.maybeSingle = jest.fn(() => Promise.resolve(nextResult))
  ;(builder as unknown as { then: PromiseLike<unknown>['then'] }).then = (resolve, reject) =>
    Promise.resolve(nextResult).then(resolve, reject)
  lastBuilder = builder
  return builder
}

const mockFrom = jest.fn(() => makeQueryBuilder())

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({ from: mockFrom })),
}))

import {
  saveOpportunities,
  getById,
  listPending,
  listAll,
  updateStatus,
  listStats,
  type OpportunityRaw,
  type OpportunityRow,
} from '../../../../src/services/agents/marketing/tracker'

function rawOpportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-123',
    original_url: 'https://remotive.com/remote-jobs/rm-123',
    title: 'Need a React developer',
    description_raw: 'Build a dashboard in React + TypeScript.',
    posted_at: new Date('2026-09-01T00:00:00.000Z'),
    budget: { type: 'fixed', amount: 2000, currency: 'EUR', rate_min: null, rate_max: null },
    remote: true,
    location: null,
    client: { name: 'Acme BV', country: 'NL', rating: 4.8, reviews_count: 12 },
    ...overrides,
  }
}

function row(overrides: Partial<OpportunityRow> = {}): OpportunityRow {
  return {
    id: 'opp-1',
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    platform: 'remotive',
    platform_job_id: 'rm-123',
    original_url: 'https://remotive.com/remote-jobs/rm-123',
    title: 'Need a React developer',
    description_raw: 'Build a dashboard in React + TypeScript.',
    posted_at: '2026-09-01T00:00:00.000Z',
    fetched_at: '2026-09-01T00:00:00.000Z',
    budget_type: 'fixed',
    budget_amount: 2000,
    budget_currency: 'EUR',
    rate_min: null,
    rate_max: null,
    remote: true,
    location: null,
    client_name: 'Acme BV',
    client_country: 'NL',
    client_rating: 4.8,
    client_reviews_count: 12,
    opportunity_type: 'inbound_freelance',
    match_status: 'PENDING',
    match_score: null,
    match_priority: null,
    hard_filter_triggered: null,
    score_technical: null,
    score_commercial: null,
    score_operational: null,
    score_strategic: null,
    score_breakdown: null,
    keyword_bump_matched: null,
    keyword_bump_points: 0,
    match_summary: null,
    fit_rationale: null,
    red_flags: null,
    proposal_draft: null,
    application_package: null,
    rate_suggested: null,
    approval_status: 'PENDING',
    approved_at: null,
    submitted_at: null,
    submission_status: 'NOT_SUBMITTED',
    follow_up_sent: false,
    follow_up_sent_at: null,
    won_at: null,
    revenue_amount: null,
    notes: null,
    ...overrides,
  }
}

beforeEach(() => {
  mockFrom.mockClear()
  nextResult = { data: null, error: null }
  lastBuilder = undefined
})

describe('saveOpportunities', () => {
  test('inserts mapped rows and returns them', async () => {
    nextResult = { data: [row()], error: null }

    const result = await saveOpportunities([rawOpportunity()])

    expect(mockFrom).toHaveBeenCalledWith('marketing_opportunities')
    expect(lastBuilder?.insert).toHaveBeenCalledWith([
      expect.objectContaining({
        platform: 'remotive',
        platform_job_id: 'rm-123',
        title: 'Need a React developer',
        budget_type: 'fixed',
        budget_amount: 2000,
        client_name: 'Acme BV',
        keyword_bump_points: 0,
        keyword_bump_matched: null,
      }),
    ])
    expect(result).toEqual([row()])
  })

  test('serializes posted_at to an ISO string, and null stays null', async () => {
    nextResult = { data: [row()], error: null }

    await saveOpportunities([rawOpportunity({ posted_at: null })])

    expect(lastBuilder?.insert).toHaveBeenCalledWith([
      expect.objectContaining({ posted_at: null }),
    ])
  })

  test('passes through keyword_bump fields when provided', async () => {
    nextResult = { data: [row()], error: null }

    await saveOpportunities([
      rawOpportunity({ keyword_bump_matched: ['n8n', 'automation'], keyword_bump_points: 10 }),
    ])

    expect(lastBuilder?.insert).toHaveBeenCalledWith([
      expect.objectContaining({ keyword_bump_matched: ['n8n', 'automation'], keyword_bump_points: 10 }),
    ])
  })

  test('passes through opportunity_type when provided, and defaults to null otherwise', async () => {
    nextResult = { data: [row()], error: null }

    await saveOpportunities([rawOpportunity({ opportunity_type: 'inbound_employment' })])
    expect(lastBuilder?.insert).toHaveBeenCalledWith([expect.objectContaining({ opportunity_type: 'inbound_employment' })])

    await saveOpportunities([rawOpportunity()])
    expect(lastBuilder?.insert).toHaveBeenCalledWith([expect.objectContaining({ opportunity_type: null })])
  })

  test('returns an empty array and never calls Supabase for an empty batch', async () => {
    const result = await saveOpportunities([])

    expect(result).toEqual([])
    expect(mockFrom).not.toHaveBeenCalled()
  })

  test('throws when the insert fails', async () => {
    nextResult = { data: null, error: { message: 'duplicate key' } }
    await expect(saveOpportunities([rawOpportunity()])).rejects.toThrow('duplicate key')
  })
})

describe('getById', () => {
  test('returns the row', async () => {
    nextResult = { data: row(), error: null }
    await expect(getById('opp-1')).resolves.toEqual(row())
    expect(lastBuilder?.eq).toHaveBeenCalledWith('id', 'opp-1')
  })

  test('returns null when no row matches', async () => {
    nextResult = { data: null, error: null }
    await expect(getById('missing')).resolves.toBeNull()
  })

  test('throws when the query fails', async () => {
    nextResult = { data: null, error: { message: 'network error' } }
    await expect(getById('opp-1')).rejects.toThrow('network error')
  })
})

describe('listPending', () => {
  test('filters on match_status=MATCH and approval_status=PENDING, ordered by score', async () => {
    nextResult = { data: [row({ match_status: 'MATCH' })], error: null }

    const result = await listPending()

    expect(lastBuilder?.eq).toHaveBeenNthCalledWith(1, 'match_status', 'MATCH')
    expect(lastBuilder?.eq).toHaveBeenNthCalledWith(2, 'approval_status', 'PENDING')
    expect(lastBuilder?.order).toHaveBeenCalledWith('match_score', { ascending: false })
    expect(result).toEqual([row({ match_status: 'MATCH' })])
  })

  test('returns an empty array rather than null', async () => {
    nextResult = { data: null, error: null }
    await expect(listPending()).resolves.toEqual([])
  })

  test('throws when the query fails', async () => {
    nextResult = { data: null, error: { message: 'relation does not exist' } }
    await expect(listPending()).rejects.toThrow('relation does not exist')
  })
})

describe('listAll', () => {
  test('returns every opportunity with no status filter, newest first', async () => {
    nextResult = { data: [row()], error: null }

    const result = await listAll()

    expect(lastBuilder?.eq).not.toHaveBeenCalled()
    expect(lastBuilder?.order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(result).toEqual([row()])
  })

  test('returns an empty array rather than null', async () => {
    nextResult = { data: null, error: null }
    await expect(listAll()).resolves.toEqual([])
  })
})

describe('updateStatus', () => {
  test('updates the given field plus updated_at', async () => {
    nextResult = { data: null, error: null }

    await updateStatus('opp-1', 'match_status', 'MATCH')

    expect(lastBuilder?.update).toHaveBeenCalledWith(
      expect.objectContaining({ match_status: 'MATCH', updated_at: expect.any(String) })
    )
    expect(lastBuilder?.eq).toHaveBeenCalledWith('id', 'opp-1')
  })

  test('works for arbitrary non-status columns too (e.g. proposal_draft)', async () => {
    nextResult = { data: null, error: null }

    await updateStatus('opp-1', 'proposal_draft', 'Hi, I can help with...')

    expect(lastBuilder?.update).toHaveBeenCalledWith(
      expect.objectContaining({ proposal_draft: 'Hi, I can help with...' })
    )
  })

  test('throws when the update fails', async () => {
    nextResult = { data: null, error: { message: 'row not found' } }
    await expect(updateStatus('opp-1', 'match_status', 'REJECTED')).rejects.toThrow('row not found')
  })
})

describe('listStats', () => {
  test('tallies counts per platform, match_status and match_priority', async () => {
    nextResult = {
      data: [
        { platform: 'remotive', match_status: 'MATCH', match_priority: 'HIGH' },
        { platform: 'remotive', match_status: 'PENDING', match_priority: null },
        { platform: 'linkedin', match_status: 'REJECTED', match_priority: null },
      ],
      error: null,
    }

    const stats = await listStats()

    expect(stats.total).toBe(3)
    expect(stats.byPlatform).toEqual({ remotive: 2, linkedin: 1 })
    expect(stats.byMatchStatus).toEqual({ MATCH: 1, PENDING: 1, REJECTED: 1 })
    expect(stats.byMatchPriority).toEqual({ HIGH: 1 })
  })

  test('throws when the query fails', async () => {
    nextResult = { data: null, error: { message: 'Supabase down' } }
    await expect(listStats()).rejects.toThrow('Supabase down')
  })
})
