import { createSupabaseFake, type FakeResult } from '../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

import { isEstimatedModel, loadTotalStats, USAGE_PAGE_SIZE } from '../../src/services/memory'

let rows: FakeResult
let fake: ReturnType<typeof createSupabaseFake>

beforeEach(() => {
  jest.clearAllMocks()
  fake = createSupabaseFake(() => rows)
  mockFrom.mockImplementation(fake.from)
})

test('ALL-TIME totals skip null costs and count them as calls without price', async () => {
  rows = {
    data: [
      { model: 'anthropic/claude-sonnet-4-6', cost_usd: 0.02, input_tokens: 100, output_tokens: 50 },
      { model: 'mcp_obsidian', cost_usd: null, input_tokens: 0, output_tokens: 200 },
      { model: 'mcp_obsidian', cost_usd: 0.001, input_tokens: 0, output_tokens: 10 },
    ],
    error: null,
  }

  const stats = await loadTotalStats()

  expect(stats.totalCost).toBeCloseTo(0.02, 6) // measured only: the mcp_obsidian row ($0.001) is an estimate
  expect(stats.totalRequests).toBe(3)
  expect(stats.unpricedRequests).toBe(1)
  expect(stats.totalTokens).toBe(360)
  expect(stats.byModel.mcp_obsidian).toEqual({ cost: 0.001, tokens: 210, requests: 2, unpriced: 1, estimated: true })
  expect(stats.byModel['anthropic/claude-sonnet-4-6'].unpriced).toBe(0)
})

test('an unreadable table gives empty totals, including zero unpriced calls', async () => {
  rows = { data: null, error: { message: 'permission denied' } }
  expect(await loadTotalStats()).toEqual({
    totalCost: 0, totalTokens: 0, totalRequests: 0, unpricedRequests: 0, estimated: { cost: 0, tokens: 0, requests: 0 }, byModel: {},
  })
})

test('ALL-TIME reads every page, not just the first 1000 rows', async () => {
  const row = { model: 'anthropic/claude-sonnet-4-6', cost_usd: 0.001, input_tokens: 1, output_tokens: 1 }
  const total = USAGE_PAGE_SIZE * 2 + 5
  fake = createSupabaseFake(query => {
    const [[from, to]] = fake.argsOf(query, 'range') as [number, number][]
    const count = Math.max(0, Math.min(to, total - 1) - from + 1)
    return { data: Array.from({ length: count }, () => row), error: null }
  })
  mockFrom.mockImplementation(fake.from)

  const stats = await loadTotalStats()

  expect(stats.totalRequests).toBe(total)
  expect(fake.queries).toHaveLength(3)
  expect(fake.argsOf(fake.queries[1], 'range')).toEqual([[USAGE_PAGE_SIZE, USAGE_PAGE_SIZE * 2 - 1]])
  expect(fake.argsOf(fake.queries[0], 'order')).toEqual([['id', { ascending: true }]])
})

test('a failing page gives empty totals rather than a partial sum', async () => {
  let call = 0
  fake = createSupabaseFake(() => (++call === 1
    ? { data: Array.from({ length: USAGE_PAGE_SIZE }, () => ({ model: 'm', cost_usd: 1, input_tokens: 0, output_tokens: 0 })), error: null }
    : { data: null, error: { message: 'timeout' } }))
  mockFrom.mockImplementation(fake.from)
  expect((await loadTotalStats()).totalRequests).toBe(0)
})

describe('estimated rows are kept out of the ALL-TIME cost', () => {
  const measured = { model: 'anthropic/claude-sonnet-5.5', cost_usd: 0.5, input_tokens: 100, output_tokens: 10 }

  test('historical mcp_obsidian rows and composite executors go to estimated, not to totalCost', async () => {
    rows = {
      data: [
        measured,
        { model: 'mcp_obsidian', cost_usd: 0.3, input_tokens: 0, output_tokens: 1000 },
        { model: 'manus_api+claude_sonnet', cost_usd: 0.2, input_tokens: 10, output_tokens: 20 },
        { model: 'openai/o3-mini+claude_sonnet', cost_usd: 0.1, input_tokens: 5, output_tokens: 5 },
      ],
      error: null,
    }

    const stats = await loadTotalStats()

    expect(stats.totalCost).toBeCloseTo(0.5, 6)
    expect(stats.estimated.cost).toBeCloseTo(0.6, 6)
    expect(stats.estimated).toMatchObject({ requests: 3, tokens: 1000 + 30 + 10 })
    expect(stats.totalRequests).toBe(4) // requests and tokens still count every row
    expect(stats.byModel['manus_api+claude_sonnet'].estimated).toBe(true)
    expect(stats.byModel['anthropic/claude-sonnet-5.5']).not.toHaveProperty('estimated')
  })

  test('an unpriced estimated row adds nothing to the estimated cost and still counts as unpriced', async () => {
    rows = { data: [{ model: 'mcp_obsidian', cost_usd: null, input_tokens: 0, output_tokens: 200 }], error: null }

    const stats = await loadTotalStats()

    expect(stats.estimated).toEqual({ cost: 0, tokens: 200, requests: 1 })
    expect(stats.totalCost).toBe(0)
    expect(stats.unpricedRequests).toBe(1)
  })

  test('with no estimated rows the estimated block is zero and totalCost is the plain sum', async () => {
    rows = { data: [measured, { ...measured, cost_usd: 0.25 }], error: null }
    const stats = await loadTotalStats()
    expect(stats.estimated).toEqual({ cost: 0, tokens: 0, requests: 0 })
    expect(stats.totalCost).toBeCloseTo(0.75, 6)
  })

  test('isEstimatedModel: only mcp_obsidian and composites (a + in the id)', () => {
    expect(isEstimatedModel('mcp_obsidian')).toBe(true)
    expect(isEstimatedModel('manus_api+claude_sonnet')).toBe(true)
    expect(isEstimatedModel('anthropic/claude-sonnet-5.5')).toBe(false)
    expect(isEstimatedModel('mcp_github')).toBe(false)
    expect(isEstimatedModel('whisper-1')).toBe(false)
  })
})
