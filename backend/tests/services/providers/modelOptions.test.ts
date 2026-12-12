const mockGetOpenRouterCatalog = jest.fn()
jest.mock('../../../src/services/modelCatalog', () => ({ getOpenRouterCatalog: mockGetOpenRouterCatalog }))
const mockGetOpenAIModels = jest.fn()
jest.mock('../../../src/services/providers/openaiModels', () => ({
  ...jest.requireActual('../../../src/services/providers/openaiModels'),
  getOpenAIModels: mockGetOpenAIModels,
}))

import { getModelCatalog, resolveModelOverride } from '../../../src/services/providers/modelOptions'
import { providerForFamily, providerKeyStatus } from '../../../src/services/providers/registry'

function entry(id: string, name: string, prompt: number | null, completion: number | null, created: number) {
  return [id, { id, name, created, context_length: 1, pricing: { prompt, completion, input_cache_read: null, input_cache_write: null }, supported_parameters: [] }] as const
}

const openRouter = new Map([
  entry('anthropic/claude-sonnet-5.5', 'Anthropic: Claude Sonnet 5.5', 0.000002, 0.00001, 300),
  entry('anthropic/claude-opus-5.5', 'Anthropic: Claude Opus 5.5', 0.000015, 0.000075, 200),
  entry('anthropic/claude-sonnet-5.5:batch', 'Anthropic: Claude Sonnet 5.5 (batch)', 0.000001, 0.000005, 301),
  entry('google/gemini-3-pro', 'Google: Gemini 3 Pro', 0.000002, 0.000012, 250),
  entry('google/gemini-free:free', 'Google: Gemini Free', 0, 0, 260),
  entry('deepseek/deepseek-v4', 'DeepSeek: V4', 0.0000003, 0.0000012, 240),
  entry('deepseek/deepseek-test-model', 'DeepSeek: Test', 0.0000001, 0.0000001, 241),
  entry('qwen/qwen3-max', 'Qwen: Qwen3 Max', 0.000001, 0.000005, 230),
  entry('x-ai/grok-5', 'xAI: Grok 5', 0.000003, 0.000015, 220),
  entry('openai/gpt-6-sol', 'OpenAI: GPT-6 Sol', 0.000002, 0.00001, 400),
])

beforeEach(() => {
  jest.clearAllMocks()
  mockGetOpenRouterCatalog.mockResolvedValue(openRouter)
  mockGetOpenAIModels.mockResolvedValue([
    { id: 'gpt-6-sol', created: 50 }, { id: 'gpt-6-astra', created: 60 }, { id: 'gpt-4o-mini', created: 1 },
    { id: 'gpt-4.1', created: 40 }, { id: 'gpt-4o-2024-08-06', created: 2 }, { id: 'tts-1', created: 3 },
  ])
})

describe('provider registry', () => {
  test('every non-OpenAI family goes through OpenRouter (no direct client exists)', () => {
    for (const family of ['anthropic', 'gemini', 'deepseek', 'qwen', 'grok'] as const) {
      expect(providerForFamily(family)).toBe('openrouter')
    }
  })

  test('key status is booleans only, never values', () => {
    const status = providerKeyStatus()
    for (const value of Object.values(status)) expect(typeof value).toBe('boolean')
    expect(Object.keys(status)).toEqual(expect.arrayContaining(['OPENAI_API_KEY', 'OPENROUTER_API_KEY']))
  })
})

describe('getModelCatalog', () => {
  test('ANTHROPIC: anthropic/* only, newest first, no :batch, prices per 1M, >$5 input flagged', async () => {
    const { anthropic } = await getModelCatalog()
    expect(anthropic?.map(m => m.model_id)).toEqual(['anthropic/claude-sonnet-5.5', 'anthropic/claude-opus-5.5'])
    expect(anthropic?.[0]).toMatchObject({ provider: 'openrouter', name: 'Claude Sonnet 5.5', input_per_m: 2, output_per_m: 10, expensive: false })
    expect(anthropic?.[1]).toMatchObject({ input_per_m: 15, expensive: true })
  })

  test('OTHER MODELS: Gemini/DeepSeek/Qwen/Grok, no free or test models, never openai/*', async () => {
    const { other } = await getModelCatalog()
    expect(other?.gemini.map(m => m.model_id)).toEqual(['google/gemini-3-pro'])
    expect(other?.deepseek.map(m => m.model_id)).toEqual(['deepseek/deepseek-v4'])
    expect(other?.qwen.map(m => m.model_id)).toEqual(['qwen/qwen3-max'])
    expect(other?.grok.map(m => m.model_id)).toEqual(['x-ai/grok-5'])
    const all = Object.values(other ?? {}).flat().map(m => m.model_id)
    expect(all.some(id => id.startsWith('openai/'))).toBe(false)
  })

  test('OPENAI: from the OpenAI list, featured in the fixed order, the rest newest first, snapshots "see all", price or n/a', async () => {
    const { openai } = await getModelCatalog()
    expect(openai?.featured.map(m => m.model_id)).toEqual(['gpt-6-astra', 'gpt-6-sol', 'gpt-4o-mini'])
    expect(openai?.featured[0]).toMatchObject({ provider: 'openai', name: 'GPT-6 Astra', input_per_m: 10, output_per_m: 50, expensive: true })
    expect(openai?.others.map(m => m.model_id)).toEqual(['gpt-4.1', 'gpt-4o-2024-08-06'])
    expect(openai?.others[0]).toMatchObject({ input_per_m: null, output_per_m: null, see_all_only: false })
    expect(openai?.others[1].see_all_only).toBe(true)
    expect(openai?.price_source).toBe('OpenAI official price table, 30 Sep 2026')
  })

  test('a catalog that cannot be read is null (the UI keeps AUTO), the other still answers', async () => {
    mockGetOpenAIModels.mockResolvedValue(null)
    const catalog = await getModelCatalog()
    expect(catalog.openai).toBeNull()
    expect(catalog.anthropic).not.toBeNull()
  })
})

describe('resolveModelOverride (server-side allowlist)', () => {
  test('a listed model is resolved to its catalog option', async () => {
    expect(await resolveModelOverride({ provider: 'openai', model_id: 'gpt-6-sol' })).toMatchObject({ model_id: 'gpt-6-sol', provider: 'openai' })
    expect(await resolveModelOverride({ provider: 'openrouter', model_id: 'x-ai/grok-5' })).toMatchObject({ model_id: 'x-ai/grok-5' })
  })

  test.each([
    ['an id not in any list', { provider: 'openrouter' as const, model_id: 'anthropic/claude-made-up' }],
    ['an excluded variant', { provider: 'openrouter' as const, model_id: 'anthropic/claude-sonnet-5.5:batch' }],
    ['an OpenAI model asked through OpenRouter', { provider: 'openrouter' as const, model_id: 'openai/gpt-6-sol' }],
    ['a filtered-out OpenAI id', { provider: 'openai' as const, model_id: 'tts-1' }],
    ['a provider/model mismatch', { provider: 'openai' as const, model_id: 'x-ai/grok-5' }],
  ])('rejects %s', async (_label, request) => {
    expect(await resolveModelOverride(request)).toBeNull()
  })
})
