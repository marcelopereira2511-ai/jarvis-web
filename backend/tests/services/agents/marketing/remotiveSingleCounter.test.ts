// Inbound v2: Remotive now has two code paths that know about the `api_rate_limits` row —
// the adapter (canMakeRequest/recordRequest, the only writer) and the shared per-source reader
// (sourceQuota.ts, read-only). This pins down that one Remotive request moves the counter by
// exactly one, whichever way the run reaches it, and that reading the quota never writes.

interface RateLimitRow {
  service: string
  request_count: number
  window_start: string
}

const mockWrites: { op: 'insert' | 'update'; payload: unknown }[] = []
let table: Record<string, RateLimitRow> = {}

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({
    from: jest.fn(() => {
      let mode: 'select' | 'insert' | 'update' = 'select'
      let payload: Partial<RateLimitRow> = {}
      const builder: Record<string, unknown> = {}
      builder.select = jest.fn(() => builder)
      builder.insert = jest.fn((row: RateLimitRow) => {
        mode = 'insert'
        payload = row
        mockWrites.push({ op: 'insert', payload: row })
        table[row.service] = row
        return Promise.resolve({ data: null, error: null })
      })
      builder.update = jest.fn((fields: Partial<RateLimitRow>) => {
        mode = 'update'
        payload = fields
        return builder
      })
      builder.eq = jest.fn((_col: string, value: string) => {
        if (mode === 'update') {
          mockWrites.push({ op: 'update', payload })
          table[value] = { ...table[value], ...payload }
          return Promise.resolve({ data: null, error: null })
        }
        return builder
      })
      builder.maybeSingle = jest.fn(() => Promise.resolve({ data: table.remotive ?? null, error: null }))
      return builder
    }),
  })),
}))

jest.mock('axios')

import axios from 'axios'
import { getQuotaStatus } from '../../../../src/services/agents/marketing/adapters/remotive'
import { getSourceFetcher } from '../../../../src/services/agents/marketing/sources'
import { checkSourceQuotas, getSourceQuotaStatus } from '../../../../src/services/agents/marketing/sourceQuota'

const mockedAxios = axios as jest.Mocked<typeof axios>

beforeEach(() => {
  mockWrites.length = 0
  table = { remotive: { service: 'remotive', request_count: 0, window_start: new Date().toISOString() } }
  mockedAxios.get.mockReset().mockResolvedValue({ data: { jobs: [] } })
})

describe('Remotive quota: a single counter', () => {
  test('reading the quota (adapter or shared reader) never writes', async () => {
    await getQuotaStatus()
    await getSourceQuotaStatus('remotive')
    await checkSourceQuotas(['remotive'], () => getQuotaStatus())

    expect(mockWrites).toEqual([])
    expect(table.remotive.request_count).toBe(0)
  })

  test('the run-level pre-check followed by one Remotive fetch increments request_count exactly once', async () => {
    await checkSourceQuotas(['remotive'], () => getQuotaStatus())

    const fetchRemotive = getSourceFetcher('remotive')!
    await fetchRemotive({ keywords: undefined, categories: ['Artificial Intelligence'], filters: {} })

    expect(mockedAxios.get).toHaveBeenCalledTimes(1)
    expect(table.remotive.request_count).toBe(1)
    expect(mockWrites.filter(w => w.op === 'update')).toEqual([{ op: 'update', payload: { request_count: 1 } }])
  })

  test('the shared reader and the adapter agree on the same row (limit 4, one used)', async () => {
    table.remotive.request_count = 1

    const viaAdapter = await getQuotaStatus()
    const viaShared = await getSourceQuotaStatus('remotive')

    expect(viaShared).toEqual(viaAdapter)
    expect(viaShared.limit).toBe(4)
  })
})
