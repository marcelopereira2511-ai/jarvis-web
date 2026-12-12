const mockGetCatalog = jest.fn()
jest.mock('../../src/services/modelCatalog', () => ({
  ...jest.requireActual('../../src/services/modelCatalog'),
  getOpenRouterCatalog: mockGetCatalog,
}))

import { classifyUsageModel, resolveDisplayNames } from '../../src/services/modelNames'

const catalog = new Map([
  ['anthropic/claude-sonnet-4-6', { id: 'anthropic/claude-sonnet-4-6', name: 'Anthropic: Claude Sonnet 4.6' }],
  ['openai/gpt-4o-mini', { id: 'openai/gpt-4o-mini', name: 'OpenAI: GPT-4o-mini' }],
])

beforeEach(() => {
  jest.clearAllMocks()
  mockGetCatalog.mockResolvedValue(catalog)
})

test.each([
  ['anthropic/claude-sonnet-4-6', 'openrouter'],
  ['openai/gpt-4o-mini', 'openrouter'],
  ['gpt-5.6-sol', 'openai'],
  ['o3-mini', 'openai'],
  ['whisper-1', 'audio'],
  ['tts-1', 'audio'],
  ['mcp_obsidian', 'executor'],
  ['manus_api', 'executor'],
  ['pipeline_run_inbound', 'executor'],
  ['openai/o3-mini+claude_sonnet', 'executor'],
  ['unknown', 'executor'],
])('%s is %s', (model, kind) => {
  expect(classifyUsageModel(model)).toBe(kind)
})

test('OpenRouter ids get the catalog name without the provider prefix', async () => {
  const names = await resolveDisplayNames(['anthropic/claude-sonnet-4-6', 'openai/gpt-4o-mini'])
  expect(names['anthropic/claude-sonnet-4-6']).toEqual({ kind: 'openrouter', name: 'Claude Sonnet 4.6' })
  expect(names['openai/gpt-4o-mini']).toEqual({ kind: 'openrouter', name: 'GPT-4o-mini' })
})

test('an id missing from the catalog, or no catalog at all, falls back to the raw id', async () => {
  expect((await resolveDisplayNames(['z-ai/new-model']))['z-ai/new-model']).toEqual({ kind: 'openrouter', name: 'z-ai/new-model' })
  mockGetCatalog.mockResolvedValue(null)
  expect((await resolveDisplayNames(['anthropic/claude-sonnet-4-6']))['anthropic/claude-sonnet-4-6'].name).toBe('anthropic/claude-sonnet-4-6')
})

test('OpenAI: featured ids use the configured names, the rest the id itself', async () => {
  const names = await resolveDisplayNames(['gpt-6.1-sol', 'gpt-5.6-terra', 'gpt-4o-mini'])
  expect(names['gpt-6.1-sol'].name).toBe('GPT-6.1 Sol')
  expect(names['gpt-5.6-terra'].name).toBe('GPT-5.6 Terra')
  expect(names['gpt-4o-mini'].name).toBe('gpt-4o-mini')
})

test('executors keep their own name and never trigger a catalog read', async () => {
  const names = await resolveDisplayNames(['mcp_github', 'manus_api'])
  expect(names.mcp_github).toEqual({ kind: 'executor', name: 'mcp_github' })
  expect(mockGetCatalog).not.toHaveBeenCalled()
})

test('the hyphenated claude-sonnet-4-6 id used in code resolves to the catalog 4.6 entry', async () => {
  mockGetCatalog.mockResolvedValue(new Map([['anthropic/claude-sonnet-4.6', { id: 'anthropic/claude-sonnet-4.6', name: 'Anthropic: Claude Sonnet 4.6' }]]))
  expect((await resolveDisplayNames(['anthropic/claude-sonnet-4-6']))['anthropic/claude-sonnet-4-6'].name).toBe('Claude Sonnet 4.6')
})

test('speech models are labelled STT / TTS with their id', async () => {
  const names = await resolveDisplayNames(['whisper-1', 'tts-1'])
  expect(names['whisper-1']).toEqual({ kind: 'audio', name: 'STT (whisper-1)' })
  expect(names['tts-1']).toEqual({ kind: 'audio', name: 'TTS (tts-1)' })
})

test('"(fallback)" / "(error)" suffixes keep the official name and the qualifier', async () => {
  mockGetCatalog.mockResolvedValue(new Map([['anthropic/claude-sonnet-4.6', { id: 'anthropic/claude-sonnet-4.6', name: 'Anthropic: Claude Sonnet 4.6' }]]))
  const names = await resolveDisplayNames(['anthropic/claude-sonnet-4-6(fallback)', 'mcp_github(error)'])
  expect(names['anthropic/claude-sonnet-4-6(fallback)']).toEqual({ kind: 'openrouter', name: 'Claude Sonnet 4.6 (fallback)' })
  expect(names['mcp_github(error)']).toEqual({ kind: 'executor', name: 'mcp_github (error)' })
})
