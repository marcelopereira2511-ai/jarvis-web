const mockGet = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    get: (...args: unknown[]) => mockGet(...args),
    isAxiosError: (err: unknown) => Boolean((err as { isAxiosError?: boolean } | null)?.isAxiosError),
  },
}))

import {
  getOpenAIModels,
  isDatedSnapshot,
  isOpenAIChatModel,
  openAICost,
  OPENAI_FEATURED_IDS,
  OPENAI_PRICES,
  resetOpenAIModelsCache,
} from '../../../src/services/providers/openaiModels'

describe('chat filter (approved rule)', () => {
  test.each([
    'gpt-6.1-sol', 'gpt-6-astra', 'gpt-5.5', 'gpt-4o-mini', 'o3-mini', 'o4-mini', 'chatgpt-4o-latest', 'gpt-4o-2024-08-06',
  ])('%s is a chat model', id => {
    expect(isOpenAIChatModel(id)).toBe(true)
  })

  test.each([
    'tts-1', 'gpt-4o-mini-tts', 'whisper-1', 'gpt-4o-transcribe', 'gpt-realtime', 'gpt-4o-audio-preview',
    'gpt-image-1', 'text-embedding-3-small', 'omni-moderation-latest', 'gpt-4o-search-preview',
    'gpt-6-diarize', 'gpt-live-1', 'gpt-3.5-turbo-instruct', 'davinci-002', 'babbage-002',
    'gpt-5-codex', 'gpt-5-pro', 'o1-pro', 'gpt-6-cyber', 'gpt-6-rosalind', 'gpt-6-preview', 'dall-e-3',
  ])('%s is excluded', id => {
    expect(isOpenAIChatModel(id)).toBe(false)
  })

  test('dated snapshots are flagged for "see all"', () => {
    expect(isDatedSnapshot('gpt-4o-2024-08-06')).toBe(true)
    expect(isDatedSnapshot('gpt-4-0613')).toBe(true)
    expect(isDatedSnapshot('gpt-6-sol')).toBe(false)
  })

  test('every featured id passes the filter', () => {
    for (const id of OPENAI_FEATURED_IDS) expect(isOpenAIChatModel(id)).toBe(true)
  })
})

describe('price table (OpenAI, 30 Sep 2026)', () => {
  test('matches the table given by Marcelo', () => {
    expect(OPENAI_PRICES['gpt-6-astra']).toEqual({ input: 10, cachedInput: 1, output: 50 })
    expect(OPENAI_PRICES['gpt-6-luna']).toEqual({ input: 0.1, cachedInput: 0.01, output: 0.5 })
    expect(OPENAI_PRICES['gpt-5.6-sol'].promo).toMatch(/21 Nov 2026/)
    expect(Object.keys(OPENAI_PRICES).sort()).toEqual([...OPENAI_FEATURED_IDS].sort())
  })

  test('cached tokens use the cached rate', () => {
    // gpt-6-sol: 100K input of which 40K cached, 10K output
    const cost = openAICost('gpt-6-sol', 100_000, 40_000, 10_000)
    expect(cost).toBeCloseTo((60_000 * 2 + 40_000 * 0.2 + 10_000 * 10) / 1_000_000)
  })

  test('no price, or more than 272K input tokens → n/a (null)', () => {
    expect(openAICost('gpt-4.1', 1000, 0, 1000)).toBeNull()
    expect(openAICost('gpt-6-sol', 272_001, 0, 10)).toBeNull()
    expect(openAICost('gpt-6-sol', 272_000, 0, 10)).not.toBeNull()
  })
})

describe('GET /v1/models (cached)', () => {
  const saved = process.env.OPENAI_API_KEY
  let errorSpy: jest.SpyInstance
  beforeEach(() => {
    jest.clearAllMocks()
    resetOpenAIModelsCache()
    process.env.OPENAI_API_KEY = 'sk-test-openai'
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    process.env.OPENAI_API_KEY = saved
    errorSpy.mockRestore()
  })

  test('lists ids with their created time, once per 24h', async () => {
    mockGet.mockResolvedValue({ data: { data: [{ id: 'gpt-6-sol', created: 10 }, { id: 'tts-1', created: 5 }, { nope: true }] } })
    expect(await getOpenAIModels(0)).toEqual([{ id: 'gpt-6-sol', created: 10 }, { id: 'tts-1', created: 5 }])
    await getOpenAIModels(1000)
    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(mockGet).toHaveBeenCalledWith('https://api.openai.com/v1/models', expect.objectContaining({ headers: { Authorization: 'Bearer sk-test-openai' } }))
  })

  test('failure → null, logged with the status only', async () => {
    mockGet.mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 401 } }))
    expect(await getOpenAIModels(0)).toBeNull()
    expect(errorSpy).toHaveBeenCalledWith('[OpenAIModels] model list unavailable (401)')
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain('sk-test-openai')
  })

  test('no key → null without any request', async () => {
    delete process.env.OPENAI_API_KEY
    expect(await getOpenAIModels(0)).toBeNull()
    expect(mockGet).not.toHaveBeenCalled()
  })
})
