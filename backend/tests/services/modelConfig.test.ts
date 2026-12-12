const mockGetCatalog = jest.fn()
jest.mock('../../src/services/modelCatalog', () => ({
  ...jest.requireActual('../../src/services/modelCatalog'),
  getOpenRouterCatalog: mockGetCatalog,
}))

import {
  PIPELINE_TASKS,
  DEFAULT_PIPELINE_MODEL,
  PREVIOUS_PIPELINE_MODEL,
  DEFAULT_CHAT_SONNET_MODEL,
  chatSonnetModel,
  pipelineModel,
  resetModelConfig,
  validateModelConfig,
} from '../../src/services/modelConfig'

const MODEL_ENV = [
  'PIPELINE_MODEL', 'MATCHER_MODEL', 'QUALIFIER_MODEL', 'DRAFTER_SALES_MODEL',
  'DRAFTER_MARKETING_MODEL', 'EMPLOYMENT_DRAFTER_MODEL', 'CHAT_SONNET_MODEL',
]

function catalogWith(...ids: string[]) {
  return new Map(ids.map(id => [id, { id, name: id }]))
}

let logSpy: jest.SpyInstance
let errorSpy: jest.SpyInstance

beforeEach(() => {
  jest.clearAllMocks()
  resetModelConfig()
  for (const name of MODEL_ENV) delete process.env[name]
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  for (const name of MODEL_ENV) delete process.env[name]
  logSpy.mockRestore()
  errorSpy.mockRestore()
})

describe('defaults and precedence', () => {
  test('the 5 pipeline tasks default to claude-sonnet-5.5; chat also defaults to claude-sonnet-5.5', () => {
    expect(DEFAULT_PIPELINE_MODEL).toBe('anthropic/claude-sonnet-5.5')
    for (const task of PIPELINE_TASKS) expect(pipelineModel(task)).toBe('anthropic/claude-sonnet-5.5')
    expect(chatSonnetModel()).toBe('anthropic/claude-sonnet-5.5')
  })

  test('PIPELINE_MODEL changes every pipeline task at once (revert = one variable)', () => {
    process.env.PIPELINE_MODEL = 'anthropic/claude-sonnet-4-6'
    for (const task of PIPELINE_TASKS) expect(pipelineModel(task)).toBe('anthropic/claude-sonnet-4-6')
    expect(chatSonnetModel()).toBe(DEFAULT_CHAT_SONNET_MODEL)
  })

  test('a per-task override wins over PIPELINE_MODEL for that task only', () => {
    process.env.PIPELINE_MODEL = 'anthropic/claude-sonnet-4-6'
    process.env.QUALIFIER_MODEL = 'anthropic/claude-opus-5.5'
    expect(pipelineModel('qualifier')).toBe('anthropic/claude-opus-5.5')
    expect(pipelineModel('matcher')).toBe('anthropic/claude-sonnet-4-6')
  })

  test('CHAT_SONNET_MODEL only moves the chat side, never the pipeline', () => {
    process.env.CHAT_SONNET_MODEL = 'anthropic/claude-sonnet-5.5'
    expect(chatSonnetModel()).toBe('anthropic/claude-sonnet-5.5')
    process.env.CHAT_SONNET_MODEL = 'anthropic/claude-haiku-4.5'
    expect(pipelineModel('matcher')).toBe(DEFAULT_PIPELINE_MODEL)
  })

  test('blank values are ignored', () => {
    process.env.PIPELINE_MODEL = '   '
    expect(pipelineModel('drafter_sales')).toBe(DEFAULT_PIPELINE_MODEL)
  })
})

describe('validateModelConfig (startup)', () => {
  test('valid ids: logs the effective id per task, nothing changes', async () => {
    mockGetCatalog.mockResolvedValue(catalogWith('anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-4.6'))
    const checks = await validateModelConfig()

    expect(checks.every(c => c.status === 'ok')).toBe(true)
    expect(logSpy).toHaveBeenCalledWith('[Models] matcher: anthropic/claude-sonnet-5.5')
    expect(logSpy).toHaveBeenCalledWith('[Models] chat: anthropic/claude-sonnet-5.5')
  })

  test('the hyphenated 4-6 id is accepted against the catalog\'s 4.6 entry', async () => {
    process.env.PIPELINE_MODEL = 'anthropic/claude-sonnet-4-6'
    mockGetCatalog.mockResolvedValue(catalogWith('anthropic/claude-sonnet-4.6'))
    const checks = await validateModelConfig()
    expect(checks.find(c => c.task === 'qualifier')?.status).toBe('ok')
  })

  test('an id missing from the catalog: clear error and fallback to the previous model', async () => {
    process.env.MATCHER_MODEL = 'anthropic/claude-sonet-typo'
    mockGetCatalog.mockResolvedValue(catalogWith('anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-4.6'))
    await validateModelConfig()

    expect(pipelineModel('matcher')).toBe(PREVIOUS_PIPELINE_MODEL)
    expect(pipelineModel('qualifier')).toBe('anthropic/claude-sonnet-5.5')
    expect(errorSpy).toHaveBeenCalledWith(
      '[Models] matcher: "anthropic/claude-sonet-typo" is not in the OpenRouter catalog — falling back to anthropic/claude-sonnet-4-6'
    )
  })

  test('an invalid CHAT_SONNET_MODEL falls back to the default chat model', async () => {
    process.env.CHAT_SONNET_MODEL = 'anthropic/nope'
    mockGetCatalog.mockResolvedValue(catalogWith('anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-4.6'))
    await validateModelConfig()
    expect(chatSonnetModel()).toBe(DEFAULT_CHAT_SONNET_MODEL)
  })

  test('catalog unavailable: nothing is changed, ids reported as unverified', async () => {
    process.env.MATCHER_MODEL = 'anthropic/whatever'
    mockGetCatalog.mockResolvedValue(null)
    const checks = await validateModelConfig()

    expect(checks.every(c => c.status === 'unverified')).toBe(true)
    expect(pipelineModel('matcher')).toBe('anthropic/whatever')
    expect(logSpy).toHaveBeenCalledWith('[Models] matcher: anthropic/whatever (catalog unavailable, not verified)')
  })

  test('logs carry model ids only', async () => {
    const savedKey = process.env.OPENROUTER_API_KEY
    process.env.OPENROUTER_API_KEY = 'sk-or-should-never-appear'
    mockGetCatalog.mockResolvedValue(catalogWith('anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-4.6'))
    await validateModelConfig()
    const logged = [...logSpy.mock.calls, ...errorSpy.mock.calls].flat().join(' ')
    expect(logged).not.toContain('sk-or-should-never-appear')
    process.env.OPENROUTER_API_KEY = savedKey
  })
})
