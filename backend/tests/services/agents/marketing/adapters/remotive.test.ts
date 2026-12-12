// Post-M3-A2 revision: the rate limit is now persisted in Supabase
// (`api_rate_limits`, service='remotive') instead of an in-memory counter, so
// it survives process restarts. `table` below is this test file's own
// in-memory stand-in for that real table — declared here, outside any module
// the tests reload, so it can outlive a simulated "restart" (see the last
// describe block) exactly the way the real Supabase table would.

interface RateLimitRow {
  service: string
  request_count: number
  window_start: string
}

let table: Record<string, RateLimitRow> = {}
let forceError: string | null = null

function resetTable(row?: Partial<RateLimitRow>) {
  table = {}
  if (row) table.remotive = { service: 'remotive', request_count: 0, window_start: new Date().toISOString(), ...row }
  forceError = null
}

// Minimal chainable builder covering exactly this adapter's call shapes:
// .select().eq().maybeSingle(), .insert({...}) awaited directly (no .eq()),
// and .update({...}).eq(...) awaited directly. Mutates the shared `table`
// object above so reads reflect prior writes, same as a real table would.
function makeFromMock() {
  return jest.fn((_table: string) => {
    let mode: 'select' | 'insert' | 'update' | null = null
    let payload: RateLimitRow | Partial<RateLimitRow> | null = null
    let filterValue: string | null = null

    function resolveRead() {
      if (forceError) return Promise.resolve({ data: null, error: { message: forceError } })
      const row = filterValue ? (table[filterValue] ?? null) : null
      return Promise.resolve({ data: row, error: null })
    }

    function resolveWrite() {
      if (forceError) return Promise.resolve({ data: null, error: { message: forceError } })
      if (mode === 'insert' && payload) {
        table[(payload as RateLimitRow).service] = payload as RateLimitRow
      } else if (mode === 'update' && filterValue && table[filterValue]) {
        table[filterValue] = { ...table[filterValue], ...payload }
      }
      return Promise.resolve({ data: null, error: null })
    }

    const builder: Record<string, unknown> = {}
    builder.select = jest.fn(() => {
      mode = 'select'
      return builder
    })
    builder.insert = jest.fn((row: RateLimitRow) => {
      mode = 'insert'
      payload = row
      return builder
    })
    builder.update = jest.fn((fields: Partial<RateLimitRow>) => {
      mode = 'update'
      payload = fields
      return builder
    })
    builder.eq = jest.fn((_col: string, value: string) => {
      filterValue = value
      if (mode === 'update') return resolveWrite()
      return builder // select mode: continue to maybeSingle()
    })
    builder.maybeSingle = jest.fn(() => resolveRead())
    // insert() has no .eq() chained in the adapter — awaited directly, so the
    // builder itself must be thenable.
    ;(builder as unknown as { then: PromiseLike<unknown>['then'] }).then = (resolve, reject) =>
      (mode === 'insert' ? resolveWrite() : resolveRead()).then(resolve, reject)

    return builder
  })
}

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({ from: makeFromMock() })),
}))

import axios from 'axios'
import { fetchOpportunities, fetchOpportunitiesFiltered, getQuotaStatus } from '../../../../../src/services/agents/marketing/adapters/remotive'

jest.mock('axios')
const mockedAxios = axios as jest.Mocked<typeof axios>

function remotiveJob(overrides: Record<string, unknown> = {}) {
  return {
    id: 1919266,
    url: 'https://remotive.com/remote-jobs/software-dev/senior-independent-ai-engineer-1919266',
    title: 'Senior Independent AI Engineer / Architect',
    company_name: 'Acme Corp',
    job_type: 'contract',
    publication_date: '2026-09-11T20:16:48',
    candidate_required_location: 'Worldwide',
    salary: '$50 - $70 / hour',
    description: 'Build AI automation workflows.',
    // Artificial Intelligence has no title filter (TITLE_FILTER_BY_CATEGORY) — a neutral
    // default so tests not about category/title filtering don't need to think about them.
    category: 'Artificial Intelligence',
    ...overrides,
  }
}

function mockResponse(jobs: Record<string, unknown>[]) {
  return { data: { 'job-count': jobs.length, jobs } }
}

beforeEach(() => {
  mockedAxios.get.mockReset()
  // Fresh, empty-quota row by default so every non-rate-limit-focused test
  // can reach axios.get() without first thinking about the rate limit.
  resetTable({ request_count: 0, window_start: new Date().toISOString() })
})

describe('fetchOpportunities (Remotive adapter)', () => {
  test('sends search + employment-type params and returns normalized opportunities', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob()]))

    const result = await fetchOpportunities(['AI automation'], { category: 'software-dev' })

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://remotive.com/api/remote-jobs',
      expect.objectContaining({
        params: expect.objectContaining({
          search: 'AI automation',
          category: 'software-dev',
          'employment-type': 'contract,freelance',
        }),
      })
    )

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      platform: 'remotive',
      platform_job_id: '1919266',
      original_url: remotiveJob().url,
      title: 'Senior Independent AI Engineer / Architect',
      description_raw: 'Build AI automation workflows.',
      remote: true,
      location: 'Worldwide',
      client: { name: 'Acme Corp', country: null, rating: null, reviews_count: null },
    })
    expect(result[0].posted_at).toEqual(new Date('2026-09-11T20:16:48'))
  })

  test('omits category from params when not given', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))

    await fetchOpportunities(['n8n'])

    const params = mockedAxios.get.mock.calls[0][1]?.params
    expect(params).not.toHaveProperty('category')
  })

  test('makes one request per keyword', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))

    await fetchOpportunities(['AI automation', 'n8n', 'Supabase'])

    expect(mockedAxios.get).toHaveBeenCalledTimes(3)
  })

  test('lets full_time through (Bloco 2) but still filters out part_time', async () => {
    mockedAxios.get.mockResolvedValue(
      mockResponse([
        remotiveJob({ id: 1, job_type: 'full_time', title: 'Full-time role' }),
        remotiveJob({ id: 2, job_type: 'part_time', title: 'Part-time role' }),
        remotiveJob({ id: 3, job_type: 'contract', title: 'Contract role' }),
        remotiveJob({ id: 4, job_type: 'freelance', title: 'Freelance role' }),
      ])
    )

    const result = await fetchOpportunities(['n8n'])

    expect(result).toHaveLength(3)
    expect(result.map(o => o.title)).toEqual(['Full-time role', 'Contract role', 'Freelance role'])
  })

  test('sets employment_hint from Remotive\'s own job_type, for every allowed type', async () => {
    mockedAxios.get.mockResolvedValue(
      mockResponse([
        remotiveJob({ id: 1, job_type: 'full_time' }),
        remotiveJob({ id: 2, job_type: 'contract' }),
        remotiveJob({ id: 3, job_type: 'freelance' }),
      ])
    )

    const result = await fetchOpportunities(['n8n'])

    expect(result.map(o => o.employment_hint)).toEqual(['full_time', 'contract', 'freelance'])
  })

  test('drops jobs with a missing/unrecognized job_type rather than letting them through', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ job_type: null })]))

    const result = await fetchOpportunities(['n8n'])

    expect(result).toHaveLength(0)
  })

  describe('onFetchStages (etapa 1c funnel, commit 3)', () => {
    test('reports fetched/after_job_type accumulated across every keyword, with after_category/after_title passed through unchanged', async () => {
      mockedAxios.get
        .mockResolvedValueOnce(mockResponse([remotiveJob({ id: 1 }), remotiveJob({ id: 2, job_type: 'part_time' })]))
        .mockResolvedValueOnce(mockResponse([remotiveJob({ id: 3 })]))
      const onFetchStages = jest.fn()

      await fetchOpportunities(['a', 'b'], {}, undefined, onFetchStages)

      expect(onFetchStages).toHaveBeenCalledTimes(1)
      expect(onFetchStages).toHaveBeenCalledWith({ fetched: 3, after_job_type: 2, after_category: 2, after_title: 2 })
    })

    test('omitted onFetchStages does not throw — a true no-op, like the other optional callbacks', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob()]))
      await expect(fetchOpportunities(['n8n'])).resolves.toHaveLength(1)
    })

    test('shouldCancel stopping before any keyword still reports all-zero stages, not a skipped call', async () => {
      const onFetchStages = jest.fn()
      await fetchOpportunities(['a', 'b'], {}, () => true, onFetchStages)
      expect(onFetchStages).toHaveBeenCalledWith({ fetched: 0, after_job_type: 0, after_category: 0, after_title: 0 })
    })

    test('reports quota_blocked: true when the persisted daily quota is already exhausted', async () => {
      resetTable({ request_count: 4, window_start: new Date().toISOString() })
      const onFetchStages = jest.fn()

      await fetchOpportunities(['n8n'], {}, undefined, onFetchStages)

      expect(mockedAxios.get).not.toHaveBeenCalled()
      expect(onFetchStages).toHaveBeenCalledWith(
        expect.objectContaining({ fetched: 0, after_job_type: 0, quota_blocked: true })
      )
    })

    test('quota_blocked is omitted (not false) when the quota is not exhausted', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([]))
      const onFetchStages = jest.fn()

      await fetchOpportunities(['n8n'], {}, undefined, onFetchStages)

      expect(onFetchStages.mock.calls[0][0]).not.toHaveProperty('quota_blocked')
    })
  })

  describe('missing/malformed fields never throw and become null', () => {
    test('missing salary → unknown budget, all-null numeric fields', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ salary: '' })]))
      const [result] = await fetchOpportunities(['n8n'])
      expect(result.budget).toEqual({ type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null })
    })

    test('missing publication_date → null posted_at', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ publication_date: null })]))
      const [result] = await fetchOpportunities(['n8n'])
      expect(result.posted_at).toBeNull()
    })

    test('missing company_name/description/location → null/empty, no crash', async () => {
      mockedAxios.get.mockResolvedValue(
        mockResponse([remotiveJob({ company_name: null, description: null, candidate_required_location: null })])
      )
      const [result] = await fetchOpportunities(['n8n'])
      expect(result.client.name).toBeNull()
      expect(result.description_raw).toBe('')
      expect(result.location).toBeNull()
    })
  })

  describe('salary parsing', () => {
    test('hourly range ("$50 - $70 / hour") → type hourly, rate_min/rate_max set', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ salary: '$50 - $70 / hour' })]))
      const [result] = await fetchOpportunities(['n8n'])
      expect(result.budget).toEqual({ type: 'hourly', amount: null, currency: 'USD', rate_min: 50, rate_max: 70 })
    })

    test('comma-as-decimal "k" range ("$31,2k- $52k") → fixed range in whole dollars', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ salary: '$31,2k- $52k' })]))
      const [result] = await fetchOpportunities(['n8n'])
      expect(result.budget).toEqual({ type: 'fixed', amount: null, currency: 'USD', rate_min: 31200, rate_max: 52000 })
    })

    test('single figure ("€5000") → fixed amount, no range', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ salary: '€5000' })]))
      const [result] = await fetchOpportunities(['n8n'])
      expect(result.budget).toEqual({ type: 'fixed', amount: 5000, currency: 'EUR', rate_min: null, rate_max: null })
    })

    test('unparseable text → unknown, no throw', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ salary: 'Competitive' })]))
      const [result] = await fetchOpportunities(['n8n'])
      expect(result.budget).toEqual({ type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null })
    })
  })

  describe('persisted daily rate limit', () => {
    test('allows exactly 4 requests/day and blocks the 5th', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([]))

      for (let i = 0; i < 4; i++) {
        await fetchOpportunities([`keyword-${i}`])
      }
      expect(mockedAxios.get).toHaveBeenCalledTimes(4)
      expect(table.remotive.request_count).toBe(4)

      const result = await fetchOpportunities(['keyword-5'])

      expect(mockedAxios.get).toHaveBeenCalledTimes(4) // no 5th call made
      expect(result).toEqual([]) // blocked, not crashed
    })

    test('counts one request per keyword within a single call', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([]))

      // 3 keywords in one call use up 3 of the day's 4, so only 1 remains.
      await fetchOpportunities(['a', 'b', 'c'])
      expect(mockedAxios.get).toHaveBeenCalledTimes(3)

      await fetchOpportunities(['d', 'e'])
      // Only "d" gets through (4th and last for the day); "e" is blocked.
      expect(mockedAxios.get).toHaveBeenCalledTimes(4)
    })

    test('resets the count once the 24h window has elapsed', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([]))
      resetTable({ request_count: 4, window_start: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() })

      const result = await fetchOpportunities(['n8n'])

      expect(mockedAxios.get).toHaveBeenCalledTimes(1) // window expired, so this went through
      expect(result).toHaveLength(0) // (mockResponse([]) — just confirming no crash)
      expect(table.remotive.request_count).toBe(1) // reset to 0, then incremented once
      expect(new Date(table.remotive.window_start).getTime()).toBeGreaterThan(Date.now() - 5000)
    })

    test('does NOT reset just under the 24h boundary', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([]))
      resetTable({ request_count: 4, window_start: new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString() })

      const result = await fetchOpportunities(['n8n'])

      expect(mockedAxios.get).not.toHaveBeenCalled()
      expect(result).toEqual([])
    })

    test('a request that itself fails (network error) still counts against the quota', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
      mockedAxios.get.mockRejectedValue(new Error('ECONNRESET'))

      await fetchOpportunities(['n8n'])

      expect(table.remotive.request_count).toBe(1) // incremented on attempt, regardless of outcome
      errorSpy.mockRestore()
    })

    describe('fail-closed on any Supabase error', () => {
      test('blocks the request when the initial read fails', async () => {
        forceError = 'connection refused'
        mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob()]))

        const result = await fetchOpportunities(['n8n'])

        expect(mockedAxios.get).not.toHaveBeenCalled()
        expect(result).toEqual([])
      })

      test('blocks the request when creating a missing row fails', async () => {
        table = {} // no row at all — canMakeRequest() will try to insert one
        forceError = 'insert failed'
        mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob()]))

        const result = await fetchOpportunities(['n8n'])

        expect(mockedAxios.get).not.toHaveBeenCalled()
        expect(result).toEqual([])
      })

      test('blocks the request when resetting an expired window fails', async () => {
        resetTable({ request_count: 4, window_start: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() })
        forceError = 'update failed'
        mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob()]))

        const result = await fetchOpportunities(['n8n'])

        expect(mockedAxios.get).not.toHaveBeenCalled()
        expect(result).toEqual([])
      })
    })

    describe('survives a simulated process restart — proves the fix is real, not just a storage swap', () => {
      test('a fresh module instance still recognizes requests made before the "restart"', async () => {
        mockedAxios.get.mockResolvedValue(mockResponse([]))

        for (let i = 0; i < 4; i++) {
          await fetchOpportunities([`keyword-${i}`])
        }
        expect(mockedAxios.get).toHaveBeenCalledTimes(4)
        expect(table.remotive.request_count).toBe(4)

        // Simulate a process restart: clear Jest's module registry and
        // re-require everything fresh — a genuinely new module instance,
        // with its own fresh module-level `supabase` client singleton. Only
        // `table` (this test file's own stand-in for the real Supabase row,
        // declared outside any reloaded module) carries over — exactly the
        // property a real Supabase-backed table would have, and the in-memory
        // counter this replaced did NOT.
        jest.resetModules()
        const freshAxios = require('axios')
        freshAxios.get.mockResolvedValue(mockResponse([]))
        const fresh = require('../../../../../src/services/agents/marketing/adapters/remotive')

        const result = await fresh.fetchOpportunities(['keyword-after-restart'])

        expect(freshAxios.get).not.toHaveBeenCalled() // blocked — quota was already spent before the "restart"
        expect(result).toEqual([])
      })
    })
  })

  describe('error handling', () => {
    test('network error on one keyword → logs, returns [] for it, still processes the rest', async () => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
      mockedAxios.get
        .mockRejectedValueOnce(new Error('ECONNRESET'))
        .mockResolvedValueOnce(mockResponse([remotiveJob()]))

      const result = await fetchOpportunities(['bad-keyword', 'good-keyword'])

      expect(result).toHaveLength(1)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('bad-keyword'),
        expect.any(String)
      )
      errorSpy.mockRestore()
    })

    test('unexpected response shape (no jobs array) → returns [], no crash', async () => {
      mockedAxios.get.mockResolvedValue({ data: {} })

      const result = await fetchOpportunities(['n8n'])

      expect(result).toEqual([])
    })
  })
})

describe('getQuotaStatus (read-only, for /pipeline/stats)', () => {
  test('reports the requests used in the open window and when it resets', async () => {
    const windowStart = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    resetTable({ request_count: 3, window_start: windowStart })

    const status = await getQuotaStatus()

    expect(status).toEqual({
      used: 3,
      limit: 4,
      resets_at: new Date(new Date(windowStart).getTime() + 24 * 60 * 60 * 1000).toISOString(),
    })
  })

  test('an expired window reads as nothing used — without resetting the row', async () => {
    resetTable({ request_count: 4, window_start: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() })

    expect(await getQuotaStatus()).toEqual({ used: 0, limit: 4, resets_at: null })
    expect(table.remotive.request_count).toBe(4)
  })

  test('no row yet reads as nothing used — without creating one', async () => {
    resetTable()

    expect(await getQuotaStatus()).toEqual({ used: 0, limit: 4, resets_at: null })
    expect(table.remotive).toBeUndefined()
  })

  test('throws when the quota row cannot be read', async () => {
    resetTable({ request_count: 0 })
    forceError = 'permission denied'

    await expect(getQuotaStatus()).rejects.toThrow('permission denied')
  })
})

describe('fetchOpportunitiesFiltered', () => {
  test('sends no category and no search param — a single unfiltered request', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob()]))

    const result = await fetchOpportunitiesFiltered(['Artificial Intelligence'])

    const callArgs = mockedAxios.get.mock.calls[0]?.[1] as { params: Record<string, unknown> }
    expect(callArgs.params).not.toHaveProperty('category')
    expect(callArgs.params).not.toHaveProperty('search')
    expect(mockedAxios.get).toHaveBeenCalledTimes(1)
    expect(result).toHaveLength(1)
  })

  test('exactly one request regardless of how many categories are given', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))

    await fetchOpportunitiesFiltered(['Artificial Intelligence', 'Customer Service'])

    expect(mockedAxios.get).toHaveBeenCalledTimes(1)
    expect(table.remotive.request_count).toBe(1)
  })

  test('shares the persisted daily quota with fetchOpportunities', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))

    await fetchOpportunities(['a', 'b', 'c']) // uses 3 of 4
    const result = await fetchOpportunitiesFiltered(['Artificial Intelligence']) // the 4th and last

    expect(mockedAxios.get).toHaveBeenCalledTimes(4)
    expect(result).toHaveLength(0)
  })

  test('blocked when the quota is already exhausted — no request, empty result', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))
    for (let i = 0; i < 4; i++) await fetchOpportunities([`kw-${i}`])
    expect(mockedAxios.get).toHaveBeenCalledTimes(4)

    const result = await fetchOpportunitiesFiltered(['Artificial Intelligence'])

    expect(mockedAxios.get).toHaveBeenCalledTimes(4) // no 5th call
    expect(result).toEqual([])
  })

  test('the single request failing resolves to [] without throwing', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockedAxios.get.mockRejectedValue(new Error('ECONNRESET'))

    await expect(fetchOpportunitiesFiltered(['Artificial Intelligence'])).resolves.toEqual([])

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('single unfiltered fetch'), expect.any(String))
    errorSpy.mockRestore()
  })

  test('still filters by ALLOWED_JOB_TYPES same as fetchOpportunities', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ job_type: 'part_time' })]))
    const result = await fetchOpportunitiesFiltered(['Artificial Intelligence'])
    expect(result).toHaveLength(0)
  })

  describe('onFetchStages (etapa 1c funnel, commit 3)', () => {
    test('reports each stage narrowing independently: job_type, then category, then title', async () => {
      mockedAxios.get.mockResolvedValue(
        mockResponse([
          remotiveJob({ id: 1, category: 'Software Development', title: 'Senior Independent AI Engineer / Architect' }), // passes all 3
          remotiveJob({ id: 2, category: 'Software Development', title: 'Senior Shopify Developer' }), // job_type+category, not title
          remotiveJob({ id: 3, category: 'Writing' }), // job_type only, not category
          remotiveJob({ id: 4, job_type: 'part_time' }), // fails job_type
        ])
      )
      const onFetchStages = jest.fn()

      await fetchOpportunitiesFiltered(['Software Development'], {}, undefined, onFetchStages)

      expect(onFetchStages).toHaveBeenCalledTimes(1)
      expect(onFetchStages).toHaveBeenCalledWith({ fetched: 4, after_job_type: 3, after_category: 2, after_title: 1 })
    })

    test('omitted onFetchStages does not throw — a true no-op', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob()]))
      await expect(fetchOpportunitiesFiltered(['Artificial Intelligence'])).resolves.toHaveLength(1)
    })

    test('shouldCancel already true makes zero requests and never calls onFetchStages', async () => {
      const onFetchStages = jest.fn()
      await fetchOpportunitiesFiltered(['Artificial Intelligence'], {}, () => true, onFetchStages)
      expect(onFetchStages).not.toHaveBeenCalled()
    })

    test('reports quota_blocked: true when the persisted daily quota is already exhausted', async () => {
      resetTable({ request_count: 4, window_start: new Date().toISOString() })
      const onFetchStages = jest.fn()

      await fetchOpportunitiesFiltered(['Artificial Intelligence'], {}, undefined, onFetchStages)

      expect(mockedAxios.get).not.toHaveBeenCalled()
      expect(onFetchStages).toHaveBeenCalledWith(
        expect.objectContaining({ fetched: 0, after_job_type: 0, quota_blocked: true })
      )
    })

    test('quota_blocked is omitted (not false) when the quota is not exhausted', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([]))
      const onFetchStages = jest.fn()

      await fetchOpportunitiesFiltered(['Artificial Intelligence'], {}, undefined, onFetchStages)

      expect(onFetchStages.mock.calls[0][0]).not.toHaveProperty('quota_blocked')
    })
  })

  test('requires at least one category — throws rather than fetching everything unfiltered', async () => {
    await expect(fetchOpportunitiesFiltered([])).rejects.toThrow(/at least one category/)
    expect(mockedAxios.get).not.toHaveBeenCalled()
  })

  describe('local category filter', () => {
    test('keeps a job whose category matches (case-insensitive, trimmed) one of the given categories', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ category: 'Customer Service', title: 'Technical Support Lead' })]))
      const result = await fetchOpportunitiesFiltered([' customer service '])
      expect(result).toHaveLength(1)
    })

    test('discards a job whose category is not in the given list', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ category: 'Writing' })]))
      const result = await fetchOpportunitiesFiltered(['Artificial Intelligence'])
      expect(result).toHaveLength(0)
    })

    test('discards a job with a null or blank category, even with categories given', async () => {
      mockedAxios.get.mockResolvedValue(
        mockResponse([remotiveJob({ category: null }), remotiveJob({ category: '   ' })])
      )
      const result = await fetchOpportunitiesFiltered(['Artificial Intelligence'])
      expect(result).toHaveLength(0)
    })
  })

  describe('TITLE_FILTER_BY_CATEGORY', () => {
    test('Software Development: "Senior Independent AI Engineer / Architect" passes (matches \\bai\\b)', async () => {
      mockedAxios.get.mockResolvedValue(
        mockResponse([remotiveJob({ category: 'Software Development', title: 'Senior Independent AI Engineer / Architect' })])
      )
      const result = await fetchOpportunitiesFiltered(['Software Development'])
      expect(result).toHaveLength(1)
    })

    test('Software Development: "Senior Shopify Developer" does not pass', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ category: 'Software Development', title: 'Senior Shopify Developer' })]))
      const result = await fetchOpportunitiesFiltered(['Software Development'])
      expect(result).toHaveLength(0)
    })

    test('Customer Service: a title with "implementation" passes', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ category: 'Customer Service', title: 'Implementation Specialist' })]))
      const result = await fetchOpportunitiesFiltered(['Customer Service'])
      expect(result).toHaveLength(1)
    })

    test('Customer Service: a generic title does not pass', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ category: 'Customer Service', title: 'Customer Support Agent' })]))
      const result = await fetchOpportunitiesFiltered(['Customer Service'])
      expect(result).toHaveLength(0)
    })

    test('Artificial Intelligence: no title filter — anything with that category passes', async () => {
      mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ category: 'Artificial Intelligence', title: 'Random Ops Coordinator' })]))
      const result = await fetchOpportunitiesFiltered(['Artificial Intelligence'])
      expect(result).toHaveLength(1)
    })

    test('category given with different casing/whitespace still applies the correct title rule', async () => {
      mockedAxios.get.mockResolvedValue(
        mockResponse([remotiveJob({ category: 'Software Development', title: 'Senior Shopify Developer' })])
      )
      // ' artificial intelligence ' would pass this job through with no title filter at all —
      // using the SAME normalized lookup for the allow-list and the title-rule lookup is what's
      // under test here: 'software development' (lowercase, no extra space) must still find the
      // Software Development title rule, not silently fall through to "no rule".
      const result = await fetchOpportunitiesFiltered(['  software development'])
      expect(result).toHaveLength(0)
    })
  })
})

describe('shouldCancel — cooperative cancellation (etapa 1c)', () => {
  test('fetchOpportunities: stops before the next keyword once shouldCancel() is true, without breaking a request already in flight', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))
    let cancelled = false
    const shouldCancel = () => cancelled

    // Cancel after the first keyword's request completes, before the second starts.
    mockedAxios.get.mockImplementationOnce(async () => {
      cancelled = true
      return mockResponse([])
    })

    await fetchOpportunities(['a', 'b', 'c'], {}, shouldCancel)

    expect(mockedAxios.get).toHaveBeenCalledTimes(1) // "a" ran to completion; "b" and "c" never started
  })

  test('fetchOpportunities: omitted shouldCancel runs every keyword exactly as before', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))
    await fetchOpportunities(['a', 'b', 'c'])
    expect(mockedAxios.get).toHaveBeenCalledTimes(3)
  })

  test('fetchOpportunities: shouldCancel already true before the first keyword makes zero requests', async () => {
    const result = await fetchOpportunities(['a', 'b'], {}, () => true)
    expect(mockedAxios.get).not.toHaveBeenCalled()
    expect(result).toEqual([])
  })

  test('fetchOpportunitiesFiltered: shouldCancel already true makes zero requests', async () => {
    const result = await fetchOpportunitiesFiltered(['Artificial Intelligence'], {}, () => true)
    expect(mockedAxios.get).not.toHaveBeenCalled()
    expect(result).toEqual([])
  })

  test('fetchOpportunitiesFiltered: omitted shouldCancel makes the one request exactly as before', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))
    await fetchOpportunitiesFiltered(['Artificial Intelligence'])
    expect(mockedAxios.get).toHaveBeenCalledTimes(1)
  })
})

describe('Remotive on the inbound v2 schema', () => {
  test('fills the normalized employment_type and the attribution, and leaves eligible_from_pt unset', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([remotiveJob({ job_type: 'full_time' })]))

    const [result] = await fetchOpportunities(['ai'])

    expect(result.employment_type).toBe('full_time')
    expect(result.source_attribution).toEqual({ name: 'Remotive', url: result.original_url })
    expect(result.eligible_from_pt).toBeUndefined()
  })
})

describe('failed marker (a source that is down vs one that is merely empty)', () => {
  const netError = (code: string) => Object.assign(new Error('secret url in message'), { code })

  test('keyword search: every request failing reports failed with the code, never the message', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockedAxios.get.mockRejectedValue(netError('ECONNRESET'))
    const onFetchStages = jest.fn()

    await fetchOpportunities(['a', 'b'], {}, undefined, onFetchStages)

    expect(onFetchStages).toHaveBeenCalledWith(expect.objectContaining({ fetched: 0, failed: 'ECONNRESET' }))
    expect(JSON.stringify(onFetchStages.mock.calls)).not.toContain('secret url')
    errorSpy.mockRestore()
  })

  test('keyword search: one request failing while another worked is not a failed source', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockedAxios.get.mockRejectedValueOnce(netError('ECONNRESET')).mockResolvedValueOnce(mockResponse([remotiveJob()]))
    const onFetchStages = jest.fn()

    await fetchOpportunities(['a', 'b'], {}, undefined, onFetchStages)

    expect(onFetchStages.mock.calls[0][0]).not.toHaveProperty('failed')
    errorSpy.mockRestore()
  })

  test('an empty successful response is not a failure', async () => {
    mockedAxios.get.mockResolvedValue(mockResponse([]))
    const onFetchStages = jest.fn()
    await fetchOpportunities(['a'], {}, undefined, onFetchStages)
    expect(onFetchStages.mock.calls[0][0]).not.toHaveProperty('failed')
  })

  test('category fetch: the single request failing reports failed with the HTTP status', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockedAxios.get.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { status: 503, data: 'SECRET BODY' } }))
    const onFetchStages = jest.fn()

    await fetchOpportunitiesFiltered(['Artificial Intelligence'], {}, undefined, onFetchStages)

    expect(onFetchStages).toHaveBeenCalledWith(expect.objectContaining({ failed: 'HTTP_503' }))
    expect(JSON.stringify(onFetchStages.mock.calls)).not.toContain('SECRET BODY')
    errorSpy.mockRestore()
  })

  test('a request blocked by the quota is not a failure (nothing was sent)', async () => {
    resetTable({ request_count: 4 })
    const onFetchStages = jest.fn()
    await fetchOpportunitiesFiltered(['Artificial Intelligence'], {}, undefined, onFetchStages)
    expect(onFetchStages.mock.calls[0][0]).toMatchObject({ quota_blocked: true })
    expect(onFetchStages.mock.calls[0][0]).not.toHaveProperty('failed')
  })
})
