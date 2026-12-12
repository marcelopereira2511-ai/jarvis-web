import { createSupabaseFake, type FakeResult } from '../../../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

const mockLoadAllStates = jest.fn()
jest.mock('../../../../src/services/agents/pipeline/leadsQuery', () => ({ loadAllStates: mockLoadAllStates }))
const mockGetQuotaStatus = jest.fn()
jest.mock('../../../../src/services/agents/marketing/adapters/remotive', () => ({ getQuotaStatus: mockGetQuotaStatus }))

import { getStats } from '../../../../src/services/agents/pipeline/stats'

let viewResult: FakeResult
let fake: ReturnType<typeof createSupabaseFake>

const outbound = (overrides: Record<string, unknown>) => ({
  kind: 'outbound',
  row: {
    id: 'o',
    qualification_status: 'QUALIFIED',
    approval_status: 'PENDING',
    outreach_status: 'NOT_SENT',
    email_draft: 'Hi',
    outreach_email: 'a@b.nl',
    last_send_error: null,
    red_flags: [],
    ...overrides,
  },
})
const inbound = (overrides: Record<string, unknown>) => ({
  kind: 'inbound',
  row: {
    id: 'i',
    match_status: 'MATCH',
    approval_status: 'PENDING',
    submission_status: 'NOT_SUBMITTED',
    opportunity_type: 'inbound_employment',
    proposal_draft: null,
    application_package: null,
    red_flags: [],
    match_summary: null,
    ...overrides,
  },
})

beforeEach(() => {
  jest.clearAllMocks()
  viewResult = {
    data: [
      { opportunity_type: 'outbound_pitch', match_status: 'QUALIFIED', normalized_status: 'PENDING' },
      { opportunity_type: 'outbound_pitch', match_status: 'REVIEW', normalized_status: 'PENDING' },
      { opportunity_type: 'inbound_employment', match_status: 'MATCH', normalized_status: 'SUBMITTED' },
      { opportunity_type: 'inbound_freelance', match_status: 'REJECTED', normalized_status: 'PENDING' },
      { opportunity_type: null, match_status: 'PENDING', normalized_status: 'PENDING' },
    ],
    error: null,
  }
  fake = createSupabaseFake(() => viewResult)
  mockFrom.mockImplementation(fake.from)
  mockLoadAllStates.mockResolvedValue([])
  mockGetQuotaStatus.mockResolvedValue({ used: 1, limit: 4, resets_at: '2026-09-30T10:00:00.000Z' })
})

test('counts per opportunity_type by decision (REVIEW included) and by normalized_status', async () => {
  const stats = await getStats()

  expect(stats.by_type.outbound_pitch).toEqual({
    total: 2,
    by_decision: { ACCEPTED: 1, REVIEW: 1, REJECTED: 0, PENDING: 0 },
    by_normalized_status: { PENDING: 2, SUBMITTED: 0, REPLIED: 0, WON: 0, CLOSED: 0 },
    rejected_by_hard_filter: 0,
    rejected_by_score: 0,
  })
  expect(stats.by_type.inbound_employment.by_decision.ACCEPTED).toBe(1)
  expect(stats.by_type.inbound_employment.by_normalized_status.SUBMITTED).toBe(1)
  expect(stats.by_type.inbound_freelance.by_decision.REJECTED).toBe(1)
  // Inbound rows written before the classifier existed have no type.
  expect(stats.by_type.unclassified.total).toBe(1)
})

test('rejected_by_hard_filter vs rejected_by_score: classified purely by hard_filter_triggered null/non-null, for both outbound and inbound, and always sums back to by_decision.REJECTED', async () => {
  viewResult = {
    data: [
      // outbound: 2 hard-filtered (H8 opt-out, H1 too-large), 1 score-based
      { opportunity_type: 'outbound_pitch', match_status: 'REJECTED', normalized_status: 'PENDING', hard_filter_triggered: 'H8' },
      { opportunity_type: 'outbound_pitch', match_status: 'REJECTED', normalized_status: 'PENDING', hard_filter_triggered: 'H1' },
      { opportunity_type: 'outbound_pitch', match_status: 'REJECTED', normalized_status: 'PENDING', hard_filter_triggered: null },
      // inbound freelance: 1 hard-filtered, 2 score-based
      { opportunity_type: 'inbound_freelance', match_status: 'REJECTED', normalized_status: 'PENDING', hard_filter_triggered: 'NON_EU_ONLY' },
      { opportunity_type: 'inbound_freelance', match_status: 'REJECTED', normalized_status: 'PENDING', hard_filter_triggered: null },
      { opportunity_type: 'inbound_freelance', match_status: 'REJECTED', normalized_status: 'PENDING', hard_filter_triggered: null },
      // non-REJECTED rows must never be counted in either bucket, whatever hard_filter_triggered holds
      { opportunity_type: 'outbound_pitch', match_status: 'QUALIFIED', normalized_status: 'PENDING', hard_filter_triggered: null },
    ],
    error: null,
  }

  const stats = await getStats()

  expect(stats.by_type.outbound_pitch.rejected_by_hard_filter).toBe(2)
  expect(stats.by_type.outbound_pitch.rejected_by_score).toBe(1)
  expect(stats.by_type.inbound_freelance.rejected_by_hard_filter).toBe(1)
  expect(stats.by_type.inbound_freelance.rejected_by_score).toBe(2)

  for (const type of ['outbound_pitch', 'inbound_freelance', 'inbound_employment'] as const) {
    const t = stats.by_type[type]
    expect(t.rejected_by_hard_filter + t.rejected_by_score).toBe(t.by_decision.REJECTED)
  }
})

test('applies since/until to created_at', async () => {
  await getStats({ since: '2026-09-01T00:00:00Z', until: '2026-09-30T00:00:00Z' })
  const [view] = fake.queries
  expect(fake.argsOf(view, 'gte')).toEqual([['created_at', '2026-09-01T00:00:00Z']])
  expect(fake.argsOf(view, 'lte')).toEqual([['created_at', '2026-09-30T00:00:00Z']])
})

test('work_queue counts what is waiting now, one queue per opportunity', async () => {
  mockLoadAllStates.mockResolvedValue([
    outbound({ qualification_status: 'REVIEW' }),
    outbound({}),
    outbound({ approval_status: 'APPROVED', last_send_error: 'invalid_grant' }),
    outbound({ approval_status: 'NEEDS_MANUAL_EMAIL' }),
    inbound({}),
    inbound({ approval_status: 'APPROVED' }),
    inbound({ approval_status: 'REJECTED' }),
  ])

  const { work_queue } = await getStats()

  expect(work_queue).toEqual({
    review: 1,
    approve: 1,
    draft: 1,
    manual_email: 1,
    send: 0,
    send_failed: 1,
    submit: 1,
    total: 6,
  })
})

test('reports the Remotive quota, and null (not a failure) when it cannot be read', async () => {
  expect((await getStats()).remotive_quota).toEqual({ used: 1, limit: 4, resets_at: '2026-09-30T10:00:00.000Z' })

  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  mockGetQuotaStatus.mockRejectedValue(new Error('permission denied'))
  expect((await getStats()).remotive_quota).toBeNull()
  errorSpy.mockRestore()
})

test('throws when the view cannot be read', async () => {
  viewResult = { data: null, error: { message: 'permission denied for view' } }
  await expect(getStats()).rejects.toThrow('permission denied for view')
})

describe('last_run', () => {
  const run = {
    id: 'r1', mode: 'inbound', status: 'completed',
    started_at: '2026-09-30T09:00:00.000Z', finished_at: '2026-09-30T09:02:00.000Z',
    summary: { funnel: { scored: 7 } }, error: null,
  }

  function routeByTable(runsResult: FakeResult) {
    fake = createSupabaseFake(query => (query.table === 'pipeline_runs' ? runsResult : viewResult))
    mockFrom.mockImplementation(fake.from)
  }

  test('reads the newest pipeline_runs row, any mode', async () => {
    routeByTable({ data: run, error: null })
    const stats = await getStats()

    expect(stats.last_run).toEqual(run)
    const runsQuery = fake.queries.find(q => q.table === 'pipeline_runs')!
    expect(fake.argsOf(runsQuery, 'order')).toEqual([['started_at', { ascending: false }]])
    expect(fake.argsOf(runsQuery, 'limit')).toEqual([[1]])
  })

  test('null when there has never been a run', async () => {
    routeByTable({ data: null, error: null })
    expect((await getStats()).last_run).toBeNull()
  })

  test('null (not a failure) when pipeline_runs cannot be read', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    routeByTable({ data: null, error: { message: 'relation does not exist' } })
    const stats = await getStats()
    expect(stats.last_run).toBeNull()
    expect(stats.work_queue.total).toBe(0)
    errorSpy.mockRestore()
  })
})

test('work_queue_by_kind splits the waiting total into inbound and outbound', async () => {
  mockLoadAllStates.mockResolvedValue([
    outbound({ qualification_status: 'REVIEW' }),
    outbound({}),
    outbound({ approval_status: 'REJECTED' }),
    inbound({}),
  ])

  const stats = await getStats()

  expect(stats.work_queue_by_kind).toEqual({ outbound: 2, inbound: 1 })
  expect(stats.work_queue_by_kind.outbound + stats.work_queue_by_kind.inbound).toBe(stats.work_queue.total)
})

describe('last_runs (a "both" launch is two runs)', () => {
  const inboundRun = {
    id: 'r-in', mode: 'inbound', status: 'completed',
    started_at: '2026-09-30T09:00:02.000Z', finished_at: '2026-09-30T09:02:00.000Z', summary: null, error: null,
  }
  const outboundRun = { ...inboundRun, id: 'r-out', mode: 'outbound', started_at: '2026-09-30T09:00:00.000Z' }

  function routeRuns(rows: unknown) {
    fake = createSupabaseFake(query => (query.table === 'pipeline_runs' ? { data: rows, error: null } : viewResult))
    mockFrom.mockImplementation(fake.from)
  }

  test('returns both sides when the two newest runs are of different modes and started together', async () => {
    routeRuns([inboundRun, outboundRun])
    expect((await getStats()).last_runs.map(r => r.id)).toEqual(['r-in', 'r-out'])
  })

  test('returns one run when the second newest is the same mode', async () => {
    routeRuns([inboundRun, { ...inboundRun, id: 'older' }])
    expect((await getStats()).last_runs.map(r => r.id)).toEqual(['r-in'])
  })

  test('returns one run when the other mode started long before (a separate launch)', async () => {
    routeRuns([inboundRun, { ...outboundRun, started_at: '2026-09-29T09:00:00.000Z' }])
    expect((await getStats()).last_runs.map(r => r.id)).toEqual(['r-in'])
  })

  test('is empty when there are no runs or they cannot be read', async () => {
    routeRuns([])
    expect((await getStats()).last_runs).toEqual([])
  })
})

describe('outbound_enabled', () => {
  const ORIGINAL = process.env.OUTBOUND_ENABLED
  afterEach(() => { process.env.OUTBOUND_ENABLED = ORIGINAL })

  test('reports the flag so the HUD can show Outbound as paused', async () => {
    delete process.env.OUTBOUND_ENABLED
    expect((await getStats()).outbound_enabled).toBe(false)
    process.env.OUTBOUND_ENABLED = 'true'
    expect((await getStats()).outbound_enabled).toBe(true)
  })
})
