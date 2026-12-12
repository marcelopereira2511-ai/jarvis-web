// B9: the UI model selector's route through orchestrate(). Every tool and provider is mocked.
const mockClassifyIntent = jest.fn()
const mockDetectExplicit = jest.fn()
jest.mock('../../src/services/router', () => ({
  classifyIntent: (...args: unknown[]) => mockClassifyIntent(...args),
  detectExplicitExecutor: (...args: unknown[]) => mockDetectExplicit(...args),
}))

const mockResolveModelOverride = jest.fn()
jest.mock('../../src/services/providers/modelOptions', () => ({ resolveModelOverride: (...args: unknown[]) => mockResolveModelOverride(...args) }))

const mockRunModelOverride = jest.fn()
jest.mock('../../src/services/tools/modelOverride', () => ({ runModelOverride: (...args: unknown[]) => mockRunModelOverride(...args) }))

const mockRunGithub = jest.fn()
jest.mock('../../src/services/tools/github', () => ({ runGithub: (...args: unknown[]) => mockRunGithub(...args) }))

const mockSonnetCreate = jest.fn()
jest.mock('../../src/services/agents/sales/shared', () => ({
  getSonnetClient: () => ({ chat: { completions: { create: mockSonnetCreate } } }),
}))

jest.mock('../../src/services/tools/gpt', () => ({ runGpt4oMini: jest.fn(), runCodex: jest.fn() }))
jest.mock('../../src/services/tools/manus', () => ({ runManus: jest.fn() }))
jest.mock('../../src/services/tools/tavily', () => ({ runTavilySearch: jest.fn() }))
jest.mock('../../src/services/tools/obsidian', () => ({ runObsidian: jest.fn() }))
jest.mock('../../src/services/tools/n8n', () => ({ runN8n: jest.fn() }))
jest.mock('../../src/services/tools/supabase_tool', () => ({ runSupabase: jest.fn() }))
jest.mock('../../src/services/tools/sales', () => ({}))
jest.mock('../../src/services/tools/pipeline', () => ({}))
jest.mock('../../src/socket', () => ({ getIo: () => ({ emit: jest.fn() }) }))

import { orchestrate } from '../../src/services/orchestrator'
import { pipelineModel, PIPELINE_TASKS } from '../../src/services/modelConfig'

const GROK = { provider: 'openrouter', model_id: 'x-ai/grok-5', name: 'Grok 5', input_per_m: 3, output_per_m: 15, created: 1, expensive: false, see_all_only: false, promo: null }

let warn: jest.SpyInstance
let log: jest.SpyInstance
beforeEach(() => {
  jest.clearAllMocks()
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  log = jest.spyOn(console, 'log').mockImplementation(() => {})
  mockDetectExplicit.mockReturnValue(null)
  mockClassifyIntent.mockResolvedValue({ intent: 'reasoning_complex', executor: 'claude_sonnet_self', requiresReview: false, confidence: 'high', reasoning: 'x' })
  mockSonnetCreate.mockResolvedValue({ choices: [{ message: { content: 'sonnet reply' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
  mockRunModelOverride.mockResolvedValue({ text: 'grok reply', model: 'x-ai/grok-5', inputTokens: 7, outputTokens: 3, durationMs: 1, costUsd: 0.001 })
})
afterEach(() => { warn.mockRestore(); log.mockRestore() })

test('an allowlisted model runs on its own executor, skips the classifier, carries the real cost', async () => {
  mockResolveModelOverride.mockResolvedValue(GROK)

  const result = await orchestrate('hello', 'en', '', undefined, { provider: 'openrouter', model_id: 'x-ai/grok-5' })

  expect(mockClassifyIntent).not.toHaveBeenCalled()
  expect(mockRunModelOverride).toHaveBeenCalledWith(GROK, [
    expect.objectContaining({ role: 'system' }),
    { role: 'user', content: '[LANG: en]\nhello' },
  ])
  expect(result).toMatchObject({ executor: 'model_override', model: 'x-ai/grok-5', costUsd: 0.001, text: 'grok reply' })
  expect(result.routing.intent).toBe('model_override')
})

test('an id the server does not allow falls back to AUTO (normal routing)', async () => {
  mockResolveModelOverride.mockResolvedValue(null)

  const result = await orchestrate('hello', 'en', '', undefined, { provider: 'openrouter', model_id: 'evil/model' })

  expect(mockRunModelOverride).not.toHaveBeenCalled()
  expect(mockClassifyIntent).toHaveBeenCalled()
  expect(result.executor).toBe('claude_sonnet_self')
  expect(result.costUsd).toBeUndefined()
})

test('a string forced executor still works exactly as before (MCP keeps its fixed model)', async () => {
  mockRunGithub.mockResolvedValue({ text: 'repo info', model: 'mcp_github', inputTokens: 0, outputTokens: 0, durationMs: 1 })

  const result = await orchestrate('list repos', 'en', '', undefined, 'mcp_github')

  expect(mockResolveModelOverride).not.toHaveBeenCalled()
  expect(mockRunModelOverride).not.toHaveBeenCalled()
  expect(result).toMatchObject({ executor: 'mcp_github', model: 'mcp_github' })
})

test('the pipeline is never routed through the selector: its models stay what modelConfig says', async () => {
  const before = PIPELINE_TASKS.map(task => pipelineModel(task))
  mockResolveModelOverride.mockResolvedValue(GROK)

  await orchestrate('hello', 'en', '', undefined, { provider: 'openrouter', model_id: 'x-ai/grok-5' })

  expect(PIPELINE_TASKS.map(task => pipelineModel(task))).toEqual(before)
  expect(before.every(model => model !== 'x-ai/grok-5')).toBe(true)
})

test('Codex: the Codex call and the Sonnet review are reported as two separate usages, each with its own model and tokens', async () => {
  const gpt = jest.requireMock('../../src/services/tools/gpt') as { runCodex: jest.Mock }
  gpt.runCodex.mockResolvedValue({ text: 'code', model: 'openai/o3-mini', inputTokens: 40, outputTokens: 60, durationMs: 5 })
  mockSonnetCreate.mockResolvedValue({ choices: [{ message: { content: 'reviewed code' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } })

  const result = await orchestrate('write a function', 'en', '', undefined, 'codex')

  expect(result.model).toBe('anthropic/claude-sonnet-5.5')
  expect(result).toMatchObject({ inputTokens: 100, outputTokens: 20, text: 'reviewed code' })
  expect(result.additionalUsage).toEqual([{ model: 'openai/o3-mini', inputTokens: 40, outputTokens: 60, durationMs: 5 }])
})
