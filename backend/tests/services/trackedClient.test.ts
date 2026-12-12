const mockCreate = jest.fn()
jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockCreate } },
  }))
})

const mockLogUsage = jest.fn()
jest.mock('../../src/services/memory', () => ({
  ...jest.requireActual('../../src/services/memory'),
  logUsage: mockLogUsage,
}))

import { createTrackedClient, flushUsageLogs } from '../../src/services/trackedClient'

const MODEL = 'anthropic/claude-sonnet-4-6'
const PARAMS = { model: MODEL, max_tokens: 50, messages: [{ role: 'user' as const, content: 'hi' }] }
const NO_WAIT = [0, 0]

const mockFetch = jest.fn()

function completion(overrides: Record<string, unknown> = {}) {
  return {
    id: 'gen-123',
    choices: [{ message: { content: 'ok' } }],
    usage: { prompt_tokens: 1000, completion_tokens: 200 },
    ...overrides,
  }
}

function generationResponse(totalCost: number) {
  return { ok: true, status: 200, json: async () => ({ data: { total_cost: totalCost } }) }
}

async function* chunks(items: unknown[]) {
  for (const item of items) yield item
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env.JARVIS_USAGE_TRACKING = 'on'
  mockLogUsage.mockResolvedValue(undefined)
  global.fetch = mockFetch as unknown as typeof fetch
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  await flushUsageLogs() // a record still in flight must not leak into the next test
  process.env.JARVIS_USAGE_TRACKING = 'off'
  jest.restoreAllMocks()
})

describe('createTrackedClient — non-streaming', () => {
  test('returns the provider response untouched', async () => {
    const response = completion()
    mockCreate.mockResolvedValue(response)
    mockFetch.mockResolvedValue(generationResponse(0.0123))

    const result = await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(result).toBe(response)
    expect(mockCreate).toHaveBeenCalledWith(PARAMS)
  })

  test('logs the real OpenRouter cost with model, tokens, task type and duration', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch.mockResolvedValue(generationResponse(0.0123))

    await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(String(mockFetch.mock.calls[0][0])).toBe('https://openrouter.ai/api/v1/generation?id=gen-123')
    expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe('Bearer key')
    expect(mockLogUsage).toHaveBeenCalledTimes(1)
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: null,
      model: MODEL,
      taskType: 'qualifier',
      inputTokens: 1000,
      outputTokens: 200,
      costUsd: 0.0123,
      durationMs: expect.any(Number),
    }))
  })

  test('uses the cost OpenRouter reports in the response and makes no extra request', async () => {
    mockCreate.mockResolvedValue(completion({ usage: { prompt_tokens: 15, completion_tokens: 5, cost: 0.000105 } }))

    await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 15, outputTokens: 5, costUsd: 0.000105 }))
  })

  test('a reported cost of zero is a real cost, not a missing one', async () => {
    mockCreate.mockResolvedValue(completion({ usage: { prompt_tokens: 15, completion_tokens: 5, cost: 0 } }))

    await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ costUsd: 0 }))
  })

  test('the duration is the call itself, not the wait for the cost lookup', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch.mockResolvedValue(generationResponse(0.01))
    jest.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1250).mockReturnValue(9000)

    await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ durationMs: 250 }))
  })

  test('retries while the generation is not yet available (404) and then uses the real cost', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
      .mockResolvedValueOnce(generationResponse(0.05))

    await createTrackedClient('key', 'matcher', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ costUsd: 0.05 }))
  })

  test('falls back to the price-table estimate when the cost lookup keeps failing', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch.mockRejectedValue(new Error('network down'))

    await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    // 1000 in * $3/M + 200 out * $15/M
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ costUsd: expect.closeTo(0.006, 8) }))
  })

  test('does not retry a non-404 lookup failure and falls back to the estimate', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })

    await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ costUsd: expect.closeTo(0.006, 8) }))
  })

  test('estimates the cost without a lookup when the response carries no generation id', async () => {
    mockCreate.mockResolvedValue(completion({ id: undefined }))

    await createTrackedClient('key', 'drafter_sales', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ costUsd: expect.closeTo(0.006, 8) }))
  })

  test('the caller does not wait for the cost lookup', async () => {
    mockCreate.mockResolvedValue(completion())
    let releaseLookup: (value: unknown) => void = () => undefined
    mockFetch.mockReturnValue(new Promise(resolve => { releaseLookup = resolve }))

    const result = await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)

    expect(result.choices[0].message.content).toBe('ok')
    expect(mockLogUsage).not.toHaveBeenCalled()
    releaseLookup(generationResponse(0.01))
    await flushUsageLogs()
    expect(mockLogUsage).toHaveBeenCalledTimes(1)
  })

  test('a failing usage write never breaks the call', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch.mockResolvedValue(generationResponse(0.01))
    mockLogUsage.mockRejectedValue(new Error('supabase down'))

    await expect(
      createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    ).resolves.toBeDefined()
    await expect(flushUsageLogs()).resolves.toBeUndefined()
  })

  test('propagates a provider error and logs nothing', async () => {
    mockCreate.mockRejectedValue(new Error('402 insufficient credits'))

    await expect(
      createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    ).rejects.toThrow('402 insufficient credits')
    await flushUsageLogs()

    expect(mockLogUsage).not.toHaveBeenCalled()
  })

  test('track:false skips both the lookup and the log (the caller already reports the usage)', async () => {
    mockCreate.mockResolvedValue(completion())

    await createTrackedClient('key', 'chat', { track: false }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockLogUsage).not.toHaveBeenCalled()
  })

  test('JARVIS_USAGE_TRACKING=off disables tracking globally', async () => {
    process.env.JARVIS_USAGE_TRACKING = 'off'
    mockCreate.mockResolvedValue(completion())

    await createTrackedClient('key', 'qualifier').chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockFetch).not.toHaveBeenCalled()
    expect(mockLogUsage).not.toHaveBeenCalled()
  })

  test('records the session id when one is given', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch.mockResolvedValue(generationResponse(0.01))

    await createTrackedClient('key', 'summarizer', { sessionId: 'sess-1', retryDelaysMs: NO_WAIT }).chat.completions.create(PARAMS)
    await flushUsageLogs()

    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-1' }))
  })
})

describe('createTrackedClient — streaming', () => {
  const STREAM_PARAMS = { ...PARAMS, stream: true as const }

  test('yields every chunk and logs once, after the stream ends', async () => {
    const items = [
      { id: 'gen-stream', choices: [{ delta: { content: 'he' } }] },
      { id: 'gen-stream', choices: [{ delta: { content: 'llo' } }] },
      { id: 'gen-stream', choices: [], usage: { prompt_tokens: 30, completion_tokens: 7 } },
    ]
    mockCreate.mockResolvedValue(chunks(items))
    mockFetch.mockResolvedValue(generationResponse(0.002))

    const stream = await createTrackedClient('key', 'studio', { retryDelaysMs: NO_WAIT }).chat.completions.create(STREAM_PARAMS)
    const received: unknown[] = []
    for await (const chunk of stream) received.push(chunk)
    expect(mockLogUsage).not.toHaveBeenCalled()
    await flushUsageLogs()

    expect(received).toEqual(items)
    expect(String(mockFetch.mock.calls[0][0])).toContain('id=gen-stream')
    expect(mockLogUsage).toHaveBeenCalledTimes(1)
    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({
      taskType: 'studio',
      model: MODEL,
      inputTokens: 30,
      outputTokens: 7,
      costUsd: 0.002,
    }))
  })

  test('asks the provider to include usage in the stream', async () => {
    mockCreate.mockResolvedValue(chunks([]))

    const stream = await createTrackedClient('key', 'studio', { retryDelaysMs: NO_WAIT }).chat.completions.create(STREAM_PARAMS)
    for await (const chunk of stream) void chunk

    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ stream: true, stream_options: { include_usage: true } }))
  })

  test('with track:false the stream is passed through as is', async () => {
    const source = chunks([{ id: 'x', choices: [] }])
    mockCreate.mockResolvedValue(source)

    const stream = await createTrackedClient('key', 'studio', { track: false }).chat.completions.create(STREAM_PARAMS)

    expect(stream).toBe(source)
    expect(mockCreate).toHaveBeenCalledWith(STREAM_PARAMS)
  })
})

describe('createTrackedClient — no real cost and no price entry', () => {
  test('logs cost n/a (null) instead of an invented price', async () => {
    mockCreate.mockResolvedValue(completion())
    mockFetch.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) })

    await createTrackedClient('key', 'qualifier', { retryDelaysMs: NO_WAIT }).chat.completions.create({ ...PARAMS, model: 'vendor/unpriced-model' })
    await flushUsageLogs()

    expect(mockLogUsage).toHaveBeenCalledWith(expect.objectContaining({ model: 'vendor/unpriced-model', costUsd: null }))
  })
})

describe('OPENROUTER_MAX_RETRIES', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { sdkMaxRetriesFromEnv } = require('../../src/services/trackedClient') as typeof import('../../src/services/trackedClient')
  const OpenAIMock = require('openai') as jest.Mock // eslint-disable-line @typescript-eslint/no-require-imports

  test('unset or invalid = the SDK default (no maxRetries passed); a non-negative integer is used', () => {
    expect(sdkMaxRetriesFromEnv({})).toBeUndefined()
    expect(sdkMaxRetriesFromEnv({ OPENROUTER_MAX_RETRIES: '' })).toBeUndefined()
    expect(sdkMaxRetriesFromEnv({ OPENROUTER_MAX_RETRIES: 'abc' })).toBeUndefined()
    expect(sdkMaxRetriesFromEnv({ OPENROUTER_MAX_RETRIES: '-1' })).toBeUndefined()
    expect(sdkMaxRetriesFromEnv({ OPENROUTER_MAX_RETRIES: '0' })).toBe(0)
    expect(sdkMaxRetriesFromEnv({ OPENROUTER_MAX_RETRIES: '1' })).toBe(1)
  })

  test('the client is built with maxRetries only when the variable is set', () => {
    OpenAIMock.mockClear()
    createTrackedClient('key', 'matcher')
    expect(OpenAIMock.mock.calls[0][0]).not.toHaveProperty('maxRetries')

    process.env.OPENROUTER_MAX_RETRIES = '0'
    try {
      createTrackedClient('key', 'matcher')
      expect(OpenAIMock.mock.calls[1][0]).toMatchObject({ maxRetries: 0 })
    } finally {
      delete process.env.OPENROUTER_MAX_RETRIES
    }
  })
})
