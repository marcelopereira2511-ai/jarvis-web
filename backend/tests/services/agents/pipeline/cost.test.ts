import { createSupabaseFake, type FakeResult } from '../../../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

import { computeRunCost } from '../../../../src/services/agents/pipeline/cost'
import type { RunRow } from '../../../../src/services/agents/pipeline/runs'

let result: FakeResult
let fake: ReturnType<typeof createSupabaseFake>

beforeEach(() => {
  jest.clearAllMocks()
  result = { data: [], error: null }
  fake = createSupabaseFake(() => result)
  mockFrom.mockImplementation(fake.from)
})

function run(overrides: Partial<RunRow> = {}): RunRow {
  return {
    id: 'run-1', mode: 'outbound', status: 'completed',
    triggered_by: null, started_at: '2026-09-29T10:00:00.000Z', finished_at: '2026-09-29T10:05:00.000Z',
    cancel_requested_at: null, params: null, summary: null, error: null,
    ...overrides,
  }
}

describe('computeRunCost', () => {
  test('sums cost_usd across matching rows, treating null as 0', async () => {
    result = { data: [{ cost_usd: 0.01 }, { cost_usd: null }, { cost_usd: 0.02 }], error: null }
    const cost = await computeRunCost(run())
    expect(cost).toEqual({ usd: 0.03, calls: 3, unpriced_calls: 1 })
  })

  test('queries jarvis_usage filtered by task_type IN [...] and the run\'s time window', async () => {
    await computeRunCost(run({ mode: 'outbound', started_at: '2026-09-29T10:00:00.000Z', finished_at: '2026-09-29T10:05:00.000Z' }))

    expect(mockFrom).toHaveBeenCalledWith('jarvis_usage')
    const [query] = fake.queries
    expect(fake.argsOf(query, 'in')).toEqual([['task_type', ['qualifier', 'drafter_sales']]])
    expect(fake.argsOf(query, 'gte')).toEqual([['timestamp', '2026-09-29T10:00:00.000Z']])
    // finished_at + 20s grace period (COST_SETTLE_GRACE_MS)
    expect(fake.argsOf(query, 'lte')).toEqual([['timestamp', '2026-09-29T10:05:20.000Z']])
  })

  test('inbound mode queries task_type=matcher only', async () => {
    await computeRunCost(run({ mode: 'inbound' }))
    const [query] = fake.queries
    expect(fake.argsOf(query, 'in')).toEqual([['task_type', ['matcher']]])
  })

  test('a still-running run (finished_at null) uses "now" as the upper bound', async () => {
    const before = Date.now()
    await computeRunCost(run({ status: 'running', finished_at: null }))
    const after = Date.now()

    const [query] = fake.queries
    const [[, upperBoundIso]] = fake.argsOf(query, 'lte')
    const upperBoundMs = new Date(upperBoundIso as string).getTime()
    expect(upperBoundMs).toBeGreaterThanOrEqual(before)
    expect(upperBoundMs).toBeLessThanOrEqual(after)
  })

  test('includes a settling note when finished_at is inside the 20s grace period', async () => {
    const recentlyFinished = new Date(Date.now() - 5_000).toISOString() // 5s ago
    const cost = await computeRunCost(run({ finished_at: recentlyFinished }))
    expect(cost?.note).toMatch(/may still be incomplete/i)
  })

  test('no settling note once the grace period has passed', async () => {
    const longFinished = new Date(Date.now() - 60_000).toISOString() // 60s ago
    const cost = await computeRunCost(run({ finished_at: longFinished }))
    expect(cost?.note).toBeUndefined()
  })

  test('no settling note while still running — nothing to settle towards yet', async () => {
    const cost = await computeRunCost(run({ status: 'running', finished_at: null }))
    expect(cost?.note).toBeUndefined()
  })

  test('returns null (never throws) when the query errors — a jarvis_usage failure must not break run reads', async () => {
    result = { data: null, error: { message: 'relation does not exist' } }
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    const cost = await computeRunCost(run())

    expect(cost).toBeNull()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('run-1'), expect.any(String))
    warnSpy.mockRestore()
  })

  test('an empty result set is a real zero, not null', async () => {
    result = { data: [], error: null }
    const cost = await computeRunCost(run())
    expect(cost).toEqual({ usd: 0, calls: 0 })
  })
})
