// TOOLS panel: the three inbound sources (Remotive, Himalayas, Jobicy) with used/limit, the window
// length ("24h" / "1h") and the rolling window's reset time in Lisbon time ("livre" when no window is
// open). Providers' HTTP calls and Supabase are mocked; api_rate_limits rows are served by service.
import { createSupabaseFake, type FakeResult, type RecordedQuery } from '../helpers/supabaseFake'

const mockGet = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: { get: (...args: unknown[]) => mockGet(...args), isAxiosError: () => false },
}))
const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))
const mockGetQuotaStatus = jest.fn()
jest.mock('../../src/services/agents/marketing/adapters/remotive', () => ({ getQuotaStatus: mockGetQuotaStatus }))

import { formatResetLabel, getToolUsage, resetToolUsageCache, type ToolUsage } from '../../src/services/toolUsage'

interface RateRow { request_count: number; window_start: string }

let rows: Record<string, RateRow | null>
let readError: Record<string, string>
let fake: ReturnType<typeof createSupabaseFake>
let errorSpy: jest.SpyInstance
const savedEnv = { ...process.env }

function serviceOf(query: RecordedQuery): string | undefined {
  const eq = query.calls.find(call => call.method === 'eq' && call.args[0] === 'service')
  return eq?.args[1] as string | undefined
}

function byId(tools: ToolUsage[], id: string): ToolUsage {
  const tool = tools.find(t => t.id === id)
  if (!tool) throw new Error(`no ${id}`)
  return tool
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-10-05T18:03:29Z'))
  resetToolUsageCache()
  process.env = { ...savedEnv, SUPABASE_URL: 'http://supabase.test', SUPABASE_SECRET_KEY: 'test-secret' }
  mockGet.mockResolvedValue({ data: {} })
  rows = {}
  readError = {}
  fake = createSupabaseFake((query): FakeResult => {
    if (query.table !== 'api_rate_limits') return { data: [], error: null }
    const service = serviceOf(query) ?? ''
    if (readError[service]) return { data: null, error: { message: readError[service] } }
    return { data: rows[service] ?? null, error: null }
  })
  mockFrom.mockImplementation(fake.from)
  mockGetQuotaStatus.mockResolvedValue({ used: 1, limit: 4, resets_at: '2026-10-06T16:09:31.402Z' })
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  jest.useRealTimers()
  errorSpy.mockRestore()
  process.env = savedEnv
})

describe('formatResetLabel', () => {
  test('same Lisbon day: "reset HH:MM" in Lisbon time (summer time is UTC+1)', () => {
    expect(formatResetLabel('2026-10-05T20:30:00Z', new Date('2026-10-05T18:00:00Z'))).toBe('reset 21:30')
  })

  test('another Lisbon day: "reset amanhã HH:MM"', () => {
    expect(formatResetLabel('2026-10-06T16:09:31.896Z', new Date('2026-10-05T18:03:29Z'))).toBe('reset amanhã 17:09')
  })

  test('winter time (UTC+0): the same UTC instant reads one hour earlier', () => {
    expect(formatResetLabel('2026-11-10T16:09:00Z', new Date('2026-11-09T18:00:00Z'))).toBe('reset amanhã 16:09')
  })

  test('the Lisbon day is the one that counts, not the UTC day', () => {
    // 23:30 UTC on 5 Oct is already 00:30 on 6 Oct in Lisbon; "now" at 22:30 UTC is 23:30 on the 5th.
    expect(formatResetLabel('2026-10-05T23:30:00Z', new Date('2026-10-05T22:30:00Z'))).toBe('reset amanhã 00:30')
  })

  test('null (no window open) is "livre"; an unparseable date is null, not a made-up time', () => {
    expect(formatResetLabel(null)).toBe('livre')
    expect(formatResetLabel('soon')).toBeNull()
  })
})

describe('inbound sources in the TOOLS panel', () => {
  test('Himalayas: 4/4 with a 24h window resets 24h after window_start, in Lisbon time', async () => {
    rows.himalayas = { request_count: 4, window_start: '2026-10-05T16:09:31.896+00:00' }
    const himalayas = byId(await getToolUsage(), 'himalayas')
    expect(himalayas).toMatchObject({
      label: 'HIMALAYAS', status: 'ok', unit: 'requests', used: 4, limit: 4, period: '24h',
      resets_at: '2026-10-06T16:09:31.896Z', reset_label: 'reset amanhã 17:09',
    })
  })

  test('Jobicy: a 1h window still open shows used/limit and its reset time today', async () => {
    jest.setSystemTime(new Date('2026-10-05T16:30:00Z'))
    rows.jobicy = { request_count: 1, window_start: '2026-10-05T16:09:34.537+00:00' }
    expect(byId(await getToolUsage(), 'jobicy')).toMatchObject({
      label: 'JOBICY', used: 1, limit: 1, period: '1h', resets_at: '2026-10-05T17:09:34.537Z', reset_label: 'reset 18:09',
    })
  })

  test('Jobicy: an expired window (the real 17:09 row, read at 19:03 Lisbon) is free', async () => {
    rows.jobicy = { request_count: 1, window_start: '2026-10-05T16:09:34.537+00:00' }
    expect(byId(await getToolUsage(), 'jobicy')).toMatchObject({ used: 0, limit: 1, period: '1h', resets_at: null, reset_label: 'livre' })
  })

  test('a source with no row at all is free', async () => {
    expect(byId(await getToolUsage(), 'himalayas')).toMatchObject({ used: 0, limit: 4, resets_at: null, reset_label: 'livre' })
  })

  test('Remotive: the same fields from its own quota reading', async () => {
    expect(byId(await getToolUsage(), 'remotive')).toMatchObject({
      used: 1, limit: 4, period: '24h', resets_at: '2026-10-06T16:09:31.402Z', reset_label: 'reset amanhã 17:09',
    })
    resetToolUsageCache()
    mockGetQuotaStatus.mockResolvedValue({ used: 0, limit: 4, resets_at: null })
    expect(byId(await getToolUsage(), 'remotive')).toMatchObject({ used: 0, resets_at: null, reset_label: 'livre' })
  })

  test('the three sources come back together, after the existing tools', async () => {
    const ids = (await getToolUsage()).map(t => t.id)
    expect(ids).toEqual(expect.arrayContaining(['remotive', 'himalayas', 'jobicy']))
    expect(ids[ids.length - 1]).toBe('overheid')
  })
})

describe('inbound sources: read-only and failure-tolerant', () => {
  test('only reads api_rate_limits: no insert, update, upsert or delete, and no HTTP call to the sources', async () => {
    rows.himalayas = { request_count: 2, window_start: '2026-10-05T16:09:31Z' }
    await getToolUsage()
    const quotaQueries = fake.queries.filter(q => q.table === 'api_rate_limits')
    expect(quotaQueries.map(serviceOf).sort()).toEqual(['himalayas', 'jobicy'])
    for (const query of quotaQueries) {
      expect(query.calls.map(call => call.method).filter(m => ['insert', 'update', 'upsert', 'delete'].includes(m))).toEqual([])
    }
    expect(mockGet.mock.calls.some(([url]) => /himalayas|jobicy/.test(String(url)))).toBe(false)
  })

  test('an unreadable row makes only that source unavailable, with no reset label; the others still answer', async () => {
    readError.himalayas = 'permission denied'
    const tools = await getToolUsage()
    expect(byId(tools, 'himalayas')).toMatchObject({ status: 'unavailable', reset_label: null, resets_at: null })
    expect(byId(tools, 'jobicy').status).toBe('ok')
    expect(byId(tools, 'remotive').status).toBe('ok')
  })

  test('tools that are not inbound sources carry no reset fields', async () => {
    const overheid = byId(await getToolUsage(), 'overheid')
    expect(overheid).toMatchObject({ resets_at: null, reset_label: null })
  })
})
