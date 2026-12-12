const mockGet = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    get: (...args: unknown[]) => mockGet(...args),
    isAxiosError: (err: unknown) => Boolean((err as { isAxiosError?: boolean } | null)?.isAxiosError),
  },
}))

import { findCatalogModel, getOpenRouterCatalog, resetCatalogCache, CATALOG_TTL_MS, CATALOG_RETRY_AFTER_FAILURE_MS, type CatalogModel } from '../../src/services/modelCatalog'

const CATALOG = {
  data: [
    {
      id: 'anthropic/claude-sonnet-4-6',
      name: 'Anthropic: Claude Sonnet 4.6',
      created: 1760000000,
      context_length: 200000,
      pricing: { prompt: '0.000003', completion: '0.000015', input_cache_read: '0.0000003', input_cache_write: '0.00000375' },
      supported_parameters: ['max_tokens', 'temperature', 'response_format'],
    },
    { id: 'broken-entry' },
  ],
}

let errorSpy: jest.SpyInstance
beforeEach(() => {
  jest.clearAllMocks()
  resetCatalogCache()
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => errorSpy.mockRestore())

test('parses name, prices (strings to numbers), context and supported parameters; skips malformed rows', async () => {
  mockGet.mockResolvedValue({ data: CATALOG })
  const catalog = await getOpenRouterCatalog()

  expect(catalog?.size).toBe(1)
  expect(catalog?.get('anthropic/claude-sonnet-4-6')).toEqual({
    id: 'anthropic/claude-sonnet-4-6',
    name: 'Anthropic: Claude Sonnet 4.6',
    created: 1760000000,
    context_length: 200000,
    pricing: { prompt: 0.000003, completion: 0.000015, input_cache_read: 0.0000003, input_cache_write: 0.00000375 },
    supported_parameters: ['max_tokens', 'temperature', 'response_format'],
  })
  expect(mockGet).toHaveBeenCalledWith('https://openrouter.ai/api/v1/models', expect.objectContaining({ timeout: expect.any(Number) }))
})

test('missing prices stay null, never a default', async () => {
  mockGet.mockResolvedValue({ data: { data: [{ id: 'x/y', name: 'X: Y', pricing: {} }] } })
  const catalog = await getOpenRouterCatalog()
  expect(catalog?.get('x/y')?.pricing).toEqual({ prompt: null, completion: null, input_cache_read: null, input_cache_write: null })
})

test('cached for 24h: one request, then a refetch after the TTL', async () => {
  mockGet.mockResolvedValue({ data: CATALOG })
  const t0 = 1_000_000
  await getOpenRouterCatalog(t0)
  await getOpenRouterCatalog(t0 + CATALOG_TTL_MS - 1)
  expect(mockGet).toHaveBeenCalledTimes(1)
  await getOpenRouterCatalog(t0 + CATALOG_TTL_MS)
  expect(mockGet).toHaveBeenCalledTimes(2)
})

test('a failure returns null, is retried only after the back-off, and logs the status only', async () => {
  mockGet.mockRejectedValue(Object.assign(new Error('boom'), { isAxiosError: true, response: { status: 503 } }))
  const t0 = 1_000_000
  expect(await getOpenRouterCatalog(t0)).toBeNull()
  expect(await getOpenRouterCatalog(t0 + CATALOG_RETRY_AFTER_FAILURE_MS - 1)).toBeNull()
  expect(mockGet).toHaveBeenCalledTimes(1)
  expect(errorSpy).toHaveBeenCalledWith('[ModelCatalog] OpenRouter catalog unavailable (503)')

  mockGet.mockResolvedValue({ data: CATALOG })
  expect((await getOpenRouterCatalog(t0 + CATALOG_RETRY_AFTER_FAILURE_MS))?.size).toBe(1)
})

test('an unexpected shape is null', async () => {
  mockGet.mockResolvedValue({ data: { models: [] } })
  expect(await getOpenRouterCatalog()).toBeNull()
})

test('findCatalogModel: exact id first, then hyphen/dot variants in both directions', () => {
  const entry = (id: string) => ({ id, name: id } as CatalogModel)
  const catalog = new Map([
    ['anthropic/claude-sonnet-4.6', entry('anthropic/claude-sonnet-4.6')],
    ['vendor/model-2-1', entry('vendor/model-2-1')],
    ['openai/gpt-4o-mini-2024-07-18', entry('openai/gpt-4o-mini-2024-07-18')],
  ])
  expect(findCatalogModel(catalog, 'anthropic/claude-sonnet-4-6')?.id).toBe('anthropic/claude-sonnet-4.6')
  expect(findCatalogModel(catalog, 'vendor/model-2.1')?.id).toBe('vendor/model-2-1')
  expect(findCatalogModel(catalog, 'openai/gpt-4o-mini-2024-07-18')?.id).toBe('openai/gpt-4o-mini-2024-07-18')
  expect(findCatalogModel(catalog, 'vendor/unknown')).toBeUndefined()
})
