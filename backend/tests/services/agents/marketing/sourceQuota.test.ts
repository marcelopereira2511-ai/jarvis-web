import { createSupabaseFake } from '../../../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

import { SOURCE_QUOTAS, checkSourceQuotas, getSourceQuotaStatus, reserveSourceRequest } from '../../../../src/services/agents/marketing/sourceQuota'
import { emptySourceFunnel, quotaBlockedFunnel } from '../../../../src/services/agents/marketing/funnel'

describe('SOURCE_QUOTAS', () => {
  test('one row per service with the agreed limits and windows', () => {
    expect(SOURCE_QUOTAS.remotive).toEqual({ limit: 4, windowMs: 24 * 3600_000 })
    expect(SOURCE_QUOTAS.himalayas).toEqual({ limit: 4, windowMs: 24 * 3600_000 })
    expect(SOURCE_QUOTAS.jobicy).toEqual({ limit: 1, windowMs: 3600_000 })
  })
})

describe('checkSourceQuotas', () => {
  const open = { used: 0, limit: 1, resets_at: null }

  test('a source with no quota left is blocked, the others are not', async () => {
    const read = jest.fn(async (source: string) => (source === 'jobicy' ? { used: 1, limit: 1, resets_at: '2026-10-04T10:00:00.000Z' } : open))

    const statuses = await checkSourceQuotas(['remotive', 'jobicy', 'himalayas'], read)

    expect(statuses.map(s => [s.source, s.blocked])).toEqual([
      ['remotive', false],
      ['jobicy', true],
      ['himalayas', false],
    ])
  })

  test('fails closed per source: an unreadable row blocks that source only', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const read = jest.fn(async (source: string) => {
      if (source === 'himalayas') throw new Error('permission denied')
      return open
    })

    const statuses = await checkSourceQuotas(['remotive', 'himalayas'], read)

    expect(statuses).toEqual([
      { source: 'remotive', used: 0, limit: 1, resets_at: null, blocked: false },
      { source: 'himalayas', used: 0, limit: 4, resets_at: null, blocked: true },
    ])
    errorSpy.mockRestore()
  })
})

describe('getSourceQuotaStatus', () => {
  function respondWith(result: { data: unknown; error: { message: string } | null }): void {
    mockFrom.mockImplementation(createSupabaseFake(() => result).from)
  }

  test('no row yet: nothing used, window closed', async () => {
    respondWith({ data: null, error: null })
    expect(await getSourceQuotaStatus('jobicy')).toEqual({ used: 0, limit: 1, resets_at: null })
  })

  test('an open window reports used count and when it resets', async () => {
    const windowStart = new Date(Date.now() - 10 * 60_000).toISOString()
    respondWith({ data: { request_count: 1, window_start: windowStart }, error: null })

    const status = await getSourceQuotaStatus('jobicy')

    expect(status.used).toBe(1)
    expect(status.resets_at).toBe(new Date(new Date(windowStart).getTime() + 3600_000).toISOString())
  })

  test('an expired window counts as unused', async () => {
    respondWith({ data: { request_count: 1, window_start: new Date(Date.now() - 2 * 3600_000).toISOString() }, error: null })
    expect(await getSourceQuotaStatus('jobicy')).toEqual({ used: 0, limit: 1, resets_at: null })
  })

  test('a read error throws', async () => {
    respondWith({ data: null, error: { message: 'permission denied' } })
    await expect(getSourceQuotaStatus('himalayas')).rejects.toThrow('permission denied')
  })
})

describe('per-source funnel helpers', () => {
  test('a quota-blocked source reports every stage as 0 plus quota_blocked', () => {
    expect(quotaBlockedFunnel()).toEqual({ ...emptySourceFunnel(), quota_blocked: true })
    expect(emptySourceFunnel()).not.toHaveProperty('quota_blocked')
  })
})

describe('reserveSourceRequest', () => {
  function fakeWith(row: unknown, errorOn?: string) {
    const fake = createSupabaseFake(query => {
      const isWrite = query.calls.some(c => c.method === 'insert' || c.method === 'update')
      if (errorOn === 'read' && !isWrite) return { data: null, error: { message: 'read failed' } }
      if (errorOn === 'write' && isWrite) return { data: null, error: { message: 'write failed' } }
      return { data: isWrite ? null : row, error: null }
    })
    mockFrom.mockImplementation(fake.from)
    return fake
  }

  test('first request ever creates the row with count 1', async () => {
    const fake = fakeWith(null)
    await expect(reserveSourceRequest('himalayas')).resolves.toBe(true)
    expect(fake.argsOf(fake.queries[1], 'insert')[0][0]).toMatchObject({ service: 'himalayas', request_count: 1 })
  })

  test('an open window below the limit increments the count', async () => {
    const fake = fakeWith({ request_count: 3, window_start: new Date().toISOString() })
    await expect(reserveSourceRequest('himalayas')).resolves.toBe(true)
    expect(fake.argsOf(fake.queries[1], 'update')[0][0]).toEqual({ request_count: 4 })
  })

  test('an open window at the limit refuses without writing', async () => {
    const fake = fakeWith({ request_count: 4, window_start: new Date().toISOString() })
    await expect(reserveSourceRequest('himalayas')).resolves.toBe(false)
    expect(fake.queries).toHaveLength(1)
  })

  test('an expired window restarts at count 1', async () => {
    const fake = fakeWith({ request_count: 4, window_start: new Date(Date.now() - 25 * 3600_000).toISOString() })
    await expect(reserveSourceRequest('himalayas')).resolves.toBe(true)
    expect(fake.argsOf(fake.queries[1], 'update')[0][0]).toMatchObject({ request_count: 1 })
  })

  test('fails closed on a read or a write error', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    fakeWith(null, 'read')
    await expect(reserveSourceRequest('jobicy')).resolves.toBe(false)
    fakeWith({ request_count: 0, window_start: new Date().toISOString() }, 'write')
    await expect(reserveSourceRequest('jobicy')).resolves.toBe(false)
    errorSpy.mockRestore()
  })
})
