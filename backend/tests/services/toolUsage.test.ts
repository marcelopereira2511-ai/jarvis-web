// B7 — HUD cost tracker TOOLS section. Every provider call is mocked (axios, Supabase, the
// Remotive quota); fixtures follow the response shapes in each provider's documentation.
import { createSupabaseFake, type FakeResult } from '../helpers/supabaseFake'

const mockGet = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    get: (...args: unknown[]) => mockGet(...args),
    isAxiosError: (err: unknown) => Boolean((err as { isAxiosError?: boolean } | null)?.isAxiosError),
  },
}))

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

const mockGetQuotaStatus = jest.fn()
jest.mock('../../src/services/agents/marketing/adapters/remotive', () => ({ getQuotaStatus: mockGetQuotaStatus }))

import { formatPeriod, getToolUsage, resetToolUsageCache, MIN_REFRESH_MS, OPENAI_DIRECT_MODELS, type ToolUsage } from '../../src/services/toolUsage'

const KEYS = {
  FIRECRAWL_API_KEY: 'fc-test-key',
  TAVILY_API_KEY: 'tvly-test-key',
  MANUS_API_KEY: 'manus-test-key',
  OPENROUTER_API_KEY: 'sk-or-test-key',
}

const FIXTURES: Record<string, unknown> = {
  // v2 (current): camelCase inside `data`
  'https://api.firecrawl.dev/v2/team/credit-usage': {
    success: true,
    data: { remainingCredits: 2500, planCredits: 3000, billingPeriodStart: '2026-09-01T00:00:00Z', billingPeriodEnd: '2026-10-01T00:00:00Z' },
  },
  'https://api.tavily.com/usage': {
    key: { usage: 120, limit: null },
    account: { current_plan: 'Researcher', plan_usage: 340, plan_limit: 1000, paygo_usage: 0, paygo_limit: null },
  },
  'https://api.manus.ai/v2/usage.availableCredits': { ok: true, data: { total_credits: 850, pro_monthly_credits: 1900 } },
  // A lifetime ("total") limit: limit_reset null.
  'https://openrouter.ai/api/v1/key': {
    data: { label: 'Jarvis', usage: 2.65, usage_daily: 0.1, usage_weekly: 0.9, usage_monthly: 2.65, limit: 10, limit_remaining: 7.35, limit_reset: null },
  },
  'https://openrouter.ai/api/v1/credits': { data: { total_credits: 100, total_usage: 42.5 } },
}

let usageRows: FakeResult
let fake: ReturnType<typeof createSupabaseFake>
let errorSpy: jest.SpyInstance
const savedEnv = { ...process.env }

function httpError(status: number) {
  return Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status } })
}

function byId(tools: ToolUsage[], id: string): ToolUsage {
  const tool = tools.find(t => t.id === id)
  if (!tool) throw new Error(`no ${id}`)
  return tool
}

beforeEach(() => {
  jest.clearAllMocks()
  resetToolUsageCache()
  process.env = { ...savedEnv, ...KEYS }
  delete process.env.OPENROUTER_MANAGEMENT_KEY
  mockGet.mockImplementation((url: string) => Promise.resolve({ data: FIXTURES[url] }))
  usageRows = { data: [{ cost_usd: 0.4 }, { cost_usd: 0.1 }], error: null }
  fake = createSupabaseFake(() => usageRows)
  mockFrom.mockImplementation(fake.from)
  mockGetQuotaStatus.mockResolvedValue({ used: 2, limit: 4, resets_at: '2026-10-01T09:00:00.000Z' })
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  errorSpy.mockRestore()
  process.env = savedEnv
})

describe('provider read-outs (documented shapes)', () => {
  test('Firecrawl: used = plan_credits - remaining_credits, with the extras note and a readable period', async () => {
    const firecrawl = byId(await getToolUsage(), 'firecrawl')
    expect(firecrawl.period).toBe('1 Sep – 1 Oct 2026')
    expect(firecrawl).toMatchObject({ status: 'ok', unit: 'credits', used: 500, limit: 3000, remaining: 2500, note: 'packs and auto-recharge not included' })
    expect(mockGet).toHaveBeenCalledWith('https://api.firecrawl.dev/v2/team/credit-usage', expect.objectContaining({ headers: { Authorization: 'Bearer fc-test-key' } }))
  })

  test('Firecrawl: v1 snake_case without the data wrapper is accepted too', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('firecrawl') ? { remaining_credits: 10, plan_credits: 500 } : FIXTURES[url] })
    )
    expect(byId(await getToolUsage(), 'firecrawl')).toMatchObject({ status: 'ok', used: 490, limit: 500, remaining: 10 })
  })

  test('Tavily: account plan usage/limit, pay-as-you-go in the note', async () => {
    const tavily = byId(await getToolUsage(), 'tavily')
    expect(tavily).toMatchObject({ status: 'ok', used: 340, limit: 1000, period: 'plan', note: 'pay-as-you-go: 0' })
  })

  test('Tavily: falls back to key usage and a null limit when there is no account block', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('tavily') ? { key: { usage: 7, limit: null } } : FIXTURES[url] })
    )
    const tavily = byId(await getToolUsage(), 'tavily')
    expect(tavily).toMatchObject({ status: 'ok', used: 7, limit: null, period: 'key' })
  })

  test('Manus: total_credits is the balance, pro_monthly_credits the maximum', async () => {
    const manus = byId(await getToolUsage(), 'manus')
    expect(manus).toMatchObject({ status: 'ok', remaining: 850, limit: 1900, used: null })
    expect(mockGet).toHaveBeenCalledWith('https://api.manus.ai/v2/usage.availableCredits', expect.objectContaining({ headers: { 'x-manus-api-key': 'manus-test-key' } }))
  })

  test('Manus: no maximum when pro_monthly_credits is missing or 0 — balance only', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('manus') ? { ok: true, data: { total_credits: 30, pro_monthly_credits: 0 } } : FIXTURES[url] })
    )
    expect(byId(await getToolUsage(), 'manus')).toMatchObject({ remaining: 30, limit: null })
  })

  test('Manus: real shape — total_credits and refresh_credits at the top level, no data wrapper', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('manus') ? { total_credits: 420, refresh_credits: 300 } : FIXTURES[url] })
    )
    expect(byId(await getToolUsage(), 'manus')).toMatchObject({ status: 'ok', remaining: 420, limit: null })
  })

  test('Manus: neither top-level nor data.total_credits is an unexpected response', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('manus') ? { refresh_credits: 300 } : FIXTURES[url] })
    )
    expect(byId(await getToolUsage(), 'manus')).toMatchObject({ status: 'unavailable', reason: 'unexpected_response' })
  })

  test('OpenRouter: limit_reset null compares total key usage with the limit (KEY TOTAL); no /credits call without a management key', async () => {
    const openrouter = byId(await getToolUsage(), 'openrouter')
    expect(openrouter).toMatchObject({ status: 'ok', unit: 'usd', used: 2.65, limit: 10, remaining: 7.35, period: 'KEY TOTAL', account_balance: null })
    expect(mockGet).not.toHaveBeenCalledWith('https://openrouter.ai/api/v1/credits', expect.anything())
  })

  test.each([
    ['monthly', 'usage_monthly', 'THIS MONTH'],
    ['weekly', 'usage_weekly', 'THIS WEEK'],
    ['daily', 'usage_daily', 'TODAY'],
  ])('OpenRouter: limit_reset %s uses %s (%s)', async (reset, field, period) => {
    const data = { usage: 9, usage_daily: 1, usage_weekly: 2, usage_monthly: 3, limit: 5, limit_remaining: 4, limit_reset: reset }
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.endsWith('/key') ? { data } : FIXTURES[url] })
    )
    const openrouter = byId(await getToolUsage(), 'openrouter')
    expect(openrouter).toMatchObject({ used: data[field as keyof typeof data], period })
  })

  test('OpenRouter: an unknown limit_reset is an unexpected response, not a guessed window', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.endsWith('/key') ? { data: { usage: 1, limit: 5, limit_reset: 'hourly' } } : FIXTURES[url] })
    )
    expect(byId(await getToolUsage(), 'openrouter')).toMatchObject({ status: 'unavailable', reason: 'unexpected_response' })
  })

  test('OpenRouter: with OPENROUTER_MANAGEMENT_KEY adds the real account balance', async () => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'sk-or-mgmt-test'
    const openrouter = byId(await getToolUsage(), 'openrouter')
    expect(openrouter).toMatchObject({ used: 2.65, remaining: 7.35, account_balance: 57.5 })
    expect(mockGet).toHaveBeenCalledWith('https://openrouter.ai/api/v1/credits', expect.objectContaining({ headers: { Authorization: 'Bearer sk-or-mgmt-test' } }))
  })

  test('OpenRouter: a 403 on /credits drops only the balance, keeps the usage line', async () => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'sk-or-wrong'
    mockGet.mockImplementation((url: string) =>
      url.endsWith('/credits') ? Promise.reject(httpError(403)) : Promise.resolve({ data: FIXTURES[url] })
    )
    expect(byId(await getToolUsage(), 'openrouter')).toMatchObject({ status: 'ok', used: 2.65, account_balance: null })
  })

  test('Remotive: local x/4 counter from the quota row', async () => {
    expect(byId(await getToolUsage(), 'remotive')).toMatchObject({ status: 'ok', unit: 'requests', used: 2, limit: 4 })
  })

  test('OpenAI: month-to-date spend tracked by Jarvis only, never with a maximum', async () => {
    const openai = byId(await getToolUsage(Date.UTC(2026, 8, 30, 12)), 'openai')

    expect(openai.used).toBeCloseTo(0.5)
    expect(openai).toMatchObject({ status: 'ok', unit: 'usd', limit: null, note: null, period: 'this month, tracked by Jarvis only' })
    const [query] = fake.queries.filter(q => q.table === 'jarvis_usage')
    expect(fake.argsOf(query, 'or')).toEqual([[
      `model.in.(${OPENAI_DIRECT_MODELS.map(m => `"${m}"`).join(',')}),and(task_type.eq.model_override,model.not.like.*/*)`,
    ]])
    expect(fake.argsOf(query, 'gte')).toEqual([['timestamp', '2026-09-01T00:00:00.000Z']])
  })

  test('OpenAI: excludes the OpenRouter classifier rows (task_type router) that share the openai/gpt-4o-mini id', async () => {
    await getToolUsage()
    const [query] = fake.queries.filter(q => q.table === 'jarvis_usage')
    expect(fake.argsOf(query, 'not')).toEqual([['task_type', 'in', '(router)']])
  })

  test('OpenAI: unpriced rows are counted apart', async () => {
    usageRows = { data: [{ cost_usd: 0.2 }, { cost_usd: null }], error: null }
    const openai = byId(await getToolUsage(), 'openai')
    expect(openai).toMatchObject({ limit: null, note: '1 calls without price' })
    expect(openai.used).toBeCloseTo(0.2)
  })

  test('overheid.io: static info line, never an HTTP call', async () => {
    const overheid = byId(await getToolUsage(), 'overheid')
    expect(overheid).toMatchObject({ status: 'info', used: null, limit: null })
    expect(overheid.note).toBe('overheid.io: free plan (10,000-document sample, refreshed monthly)')
    expect(mockGet.mock.calls.some(([url]) => String(url).includes('overheid'))).toBe(false)
  })
})

describe('failures never break the panel', () => {
  test('missing key → unavailable(missing_key) without calling the provider', async () => {
    delete process.env.FIRECRAWL_API_KEY
    const tools = await getToolUsage()
    expect(byId(tools, 'firecrawl')).toMatchObject({ status: 'unavailable', reason: 'missing_key' })
    expect(mockGet).not.toHaveBeenCalledWith('https://api.firecrawl.dev/v2/team/credit-usage', expect.anything())
    expect(byId(tools, 'tavily').status).toBe('ok')
  })

  test.each([
    [429, 'rate_limited'],
    [401, 'auth_error'],
    [500, 'error'],
  ])('HTTP %i on one service → that service unavailable(%s), the rest still answer', async (status, reason) => {
    mockGet.mockImplementation((url: string) =>
      url.includes('tavily') ? Promise.reject(httpError(status)) : Promise.resolve({ data: FIXTURES[url] })
    )
    const tools = await getToolUsage()
    expect(byId(tools, 'tavily')).toMatchObject({ status: 'unavailable', reason })
    expect(byId(tools, 'firecrawl').status).toBe('ok')
  })

  test('a missing field → unavailable(unexpected_response), never a made-up number', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('firecrawl') ? { success: true, data: {} } : FIXTURES[url] })
    )
    expect(byId(await getToolUsage(), 'firecrawl')).toMatchObject({ status: 'unavailable', reason: 'unexpected_response', used: null, limit: null })
  })

  test('Remotive quota and jarvis_usage failures are per-service too', async () => {
    mockGetQuotaStatus.mockRejectedValue(new Error('permission denied'))
    usageRows = { data: null, error: { message: 'permission denied' } }
    const tools = await getToolUsage()
    expect(byId(tools, 'remotive').status).toBe('unavailable')
    expect(byId(tools, 'openai').status).toBe('unavailable')
  })

  test('a refused call logs service, status, top-level key names and the API error code — never values or the key', async () => {
    const refused = Object.assign(httpError(403), {
      response: { status: 403, data: { ok: false, error: { code: 'permission_denied', message: 'key manus-test-key lacks scope' } } },
    })
    mockGet.mockImplementation((url: string) => (url.includes('manus') ? Promise.reject(refused) : Promise.resolve({ data: FIXTURES[url] })))
    await getToolUsage()
    const logged = errorSpy.mock.calls.flat().join(' ')
    expect(logged).toContain('[ToolUsage] manus unavailable (status 403, keys=[ok,error] code=permission_denied)')
    expect(logged).not.toContain('lacks scope')
    for (const key of Object.values(KEYS)) expect(logged).not.toContain(key)
  })

  test('an unexpected shape logs status and top-level key names only', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({ status: 200, data: url.includes('manus') ? { ok: true, result: { credits: 12 } } : FIXTURES[url] })
    )
    await getToolUsage()
    const logged = errorSpy.mock.calls.flat().join(' ')
    expect(logged).toContain('[ToolUsage] manus unexpected response (status 200, keys=[ok,result])')
    expect(logged).not.toContain('12')
  })

  test('a free-text error field is not logged as a code', async () => {
    const refused = Object.assign(httpError(401), { response: { status: 401, data: { error: 'Invalid API key provided: tvly-***' } } })
    mockGet.mockImplementation((url: string) => (url.includes('tavily') ? Promise.reject(refused) : Promise.resolve({ data: FIXTURES[url] })))
    await getToolUsage()
    const logged = errorSpy.mock.calls.flat().join(' ')
    expect(logged).toContain('[ToolUsage] tavily unavailable (status 401, keys=[error])')
    expect(logged).not.toContain('Invalid API key')
  })

  test('the response never contains a key', async () => {
    process.env.OPENROUTER_MANAGEMENT_KEY = 'sk-or-mgmt-test'
    const serialized = JSON.stringify(await getToolUsage())
    for (const key of [...Object.values(KEYS), 'sk-or-mgmt-test']) expect(serialized).not.toContain(key)
  })
})

describe('60 s minimum between provider calls', () => {
  test('a second read inside the window is served from cache', async () => {
    const t0 = Date.UTC(2026, 8, 30, 12)
    await getToolUsage(t0)
    const callsAfterFirst = mockGet.mock.calls.length
    await getToolUsage(t0 + MIN_REFRESH_MS - 1)
    expect(mockGet.mock.calls.length).toBe(callsAfterFirst)
    expect(mockGetQuotaStatus).toHaveBeenCalledTimes(1)
  })

  test('after the window each service is queried again', async () => {
    const t0 = Date.UTC(2026, 8, 30, 12)
    await getToolUsage(t0)
    const callsAfterFirst = mockGet.mock.calls.length
    await getToolUsage(t0 + MIN_REFRESH_MS)
    expect(mockGet.mock.calls.length).toBe(callsAfterFirst * 2)
  })
})

describe('formatPeriod', () => {
  test('same year: year once; across years: both; invalid: null', () => {
    expect(formatPeriod('2026-09-17T00:00:00Z', '2026-10-17T00:00:00Z')).toBe('17 Sep – 17 Oct 2026')
    expect(formatPeriod('2026-12-17T00:00:00Z', '2027-01-17T00:00:00Z')).toBe('17 Dec 2026 – 17 Jan 2027')
    expect(formatPeriod('soon', '2026-10-17T00:00:00Z')).toBeNull()
  })
})

describe('why a call failed (detail, status and API error code for the HUD)', () => {
  function failWith(error: unknown) {
    mockGet.mockImplementation((url: string) => (url.includes('api.manus.ai') ? Promise.reject(error) : Promise.resolve({ data: FIXTURES[url] })))
  }
  const manus = async () => {
    resetToolUsageCache() // the answers are cached for a minute; each call here is a fresh failure
    return byId(await getToolUsage(), 'manus')
  }
  const apiError = (status: number, data: unknown) =>
    Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, data } })

  test('401 is "key rejected", carrying the HTTP status and the provider error code', async () => {
    failWith(apiError(401, { ok: false, request_id: 'req_1', error: { code: 'unauthenticated', message: 'invalid credentials' } }))
    expect(await manus()).toMatchObject({ status: 'unavailable', reason: 'auth_error', detail: 'key_rejected', http_status: 401, error_code: 'unauthenticated' })
  })

  test('403 is "no permission", and a 401 without a parsable body still says key rejected', async () => {
    failWith(apiError(403, { ok: false, error: { code: 'permission_denied', message: 'x' } }))
    expect(await manus()).toMatchObject({ reason: 'auth_error', detail: 'no_permission', http_status: 403, error_code: 'permission_denied' })

    failWith(apiError(401, '<html>nope</html>'))
    expect(await manus()).toMatchObject({ detail: 'key_rejected', http_status: 401, error_code: null })
  })

  test('no response at all (connection refused, DNS, timeout) is "network"', async () => {
    failWith(Object.assign(new Error('connect ECONNREFUSED'), { isAxiosError: true, code: 'ECONNREFUSED' }))
    expect(await manus()).toMatchObject({ status: 'unavailable', reason: 'error', detail: 'network', http_status: null, error_code: null })
  })

  test('a 5xx or an unexpected error is "unknown"; a 5xx keeps its status', async () => {
    failWith(apiError(503, { error: 'upstream_down' }))
    expect(await manus()).toMatchObject({ reason: 'error', detail: 'unknown', http_status: 503, error_code: 'upstream_down' })

    failWith(new TypeError('boom'))
    expect(await manus()).toMatchObject({ reason: 'error', detail: 'unknown', http_status: null, error_code: null })
  })

  test('429 keeps its own reason and has no finer cause', async () => {
    failWith(apiError(429, {}))
    expect(await manus()).toMatchObject({ reason: 'rate_limited', detail: null, http_status: 429 })
  })

  test('a missing key and a healthy call carry no failure fields', async () => {
    delete process.env.MANUS_API_KEY
    expect(await manus()).toMatchObject({ reason: 'missing_key', detail: null, http_status: null, error_code: null })

    process.env.MANUS_API_KEY = KEYS.MANUS_API_KEY
    resetToolUsageCache()
    mockGet.mockImplementation((url: string) => Promise.resolve({ data: FIXTURES[url] }))
    expect(await manus()).toMatchObject({ status: 'ok', detail: null, http_status: null, error_code: null })
  })

  test('the answer never contains the key, the message or the response body', async () => {
    failWith(apiError(401, { ok: false, error: { code: 'unauthenticated', message: `bad key ${KEYS.MANUS_API_KEY}` }, secret: 'BODY-SECRET' }))

    const text = JSON.stringify(await manus())

    expect(text).not.toContain(KEYS.MANUS_API_KEY)
    expect(text).not.toContain('BODY-SECRET')
    expect(text).not.toContain('Request failed')
  })

  test('free-text "codes" are not passed on (only identifier-shaped ones)', async () => {
    failWith(apiError(401, { error: 'Invalid API key: abc def' }))
    expect((await manus()).error_code).toBeNull()
  })

  test('one failing service does not change the others', async () => {
    failWith(apiError(401, { error: { code: 'unauthenticated' } }))
    const tools = await getToolUsage()
    expect(byId(tools, 'firecrawl')).toMatchObject({ status: 'ok', detail: null })
    expect(byId(tools, 'tavily')).toMatchObject({ status: 'ok', detail: null })
  })
})
