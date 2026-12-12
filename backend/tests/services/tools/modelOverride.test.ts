const mockCreate = jest.fn()
const mockOpenAI = jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } }))
jest.mock('openai', () => ({ __esModule: true, default: mockOpenAI }))

import { runModelOverride } from '../../../src/services/tools/modelOverride'
import type { ModelOption } from '../../../src/services/providers/modelOptions'

function option(overrides: Partial<ModelOption>): ModelOption {
  return {
    provider: 'openai', model_id: 'gpt-6-sol', name: 'GPT-6 Sol', input_per_m: 2, output_per_m: 10,
    created: 1, expensive: false, see_all_only: false, promo: null, ...overrides,
  }
}

const MESSAGES = [{ role: 'user' as const, content: 'hi' }]
const saved = { ...process.env }

beforeEach(() => {
  jest.clearAllMocks()
  process.env.OPENAI_API_KEY = 'sk-test-openai'
  process.env.OPENROUTER_API_KEY = 'sk-or-test'
})
afterEach(() => { process.env = { ...saved } })

test('OpenAI: direct client, no retries, only model + messages (no temperature, top_p or tools)', async () => {
  mockCreate.mockResolvedValue({
    choices: [{ message: { content: 'Hello' } }],
    usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } },
  })

  const result = await runModelOverride(option({}), MESSAGES)

  expect(mockOpenAI).toHaveBeenCalledWith({ apiKey: 'sk-test-openai', maxRetries: 0 })
  expect(mockCreate).toHaveBeenCalledWith({ model: 'gpt-6-sol', messages: MESSAGES })
  expect(result).toMatchObject({ text: 'Hello', model: 'gpt-6-sol', inputTokens: 1000, outputTokens: 200 })
  expect(result.costUsd).toBeCloseTo((600 * 2 + 400 * 0.2 + 200 * 10) / 1_000_000)
})

test('OpenAI model without a price → cost n/a (null)', async () => {
  mockCreate.mockResolvedValue({ choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 5, completion_tokens: 5 } })
  expect((await runModelOverride(option({ model_id: 'gpt-4.1', name: 'gpt-4.1' }), MESSAGES)).costUsd).toBeNull()
})

test('OpenRouter: OpenRouter base URL, usage accounting, the cost OpenRouter reports', async () => {
  mockCreate.mockResolvedValue({ choices: [{ message: { content: 'Hey' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0042 } })

  const result = await runModelOverride(option({ provider: 'openrouter', model_id: 'x-ai/grok-5', name: 'Grok 5' }), MESSAGES)

  expect(mockOpenAI).toHaveBeenCalledWith({ apiKey: 'sk-or-test', baseURL: 'https://openrouter.ai/api/v1', maxRetries: 0 })
  expect(mockCreate).toHaveBeenCalledWith({ model: 'x-ai/grok-5', messages: MESSAGES, usage: { include: true } })
  expect(result.costUsd).toBe(0.0042)
})

test.each([
  [403, 'Model not available on this account.'],
  [404, 'Model not available on this account.'],
  [429, 'Rate limited by the provider'],
  [400, 'The model rejected the request parameters.'],
])('HTTP %i → a clear English message as the reply, no retry, nothing thrown', async (status, message) => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  mockCreate.mockRejectedValue(Object.assign(new Error('boom'), { status }))

  const result = await runModelOverride(option({}), MESSAGES)

  expect(result.text).toContain(message)
  expect(result.text).toContain('GPT-6 Sol')
  expect(result).toMatchObject({ model: 'gpt-6-sol(error)', inputTokens: 0, outputTokens: 0, costUsd: 0 })
  expect(mockCreate).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

test('any other failure is rethrown (the orchestrator falls back to its default model)', async () => {
  mockCreate.mockRejectedValue(Object.assign(new Error('socket hang up'), { status: 500 }))
  await expect(runModelOverride(option({}), MESSAGES)).rejects.toThrow('socket hang up')
})
