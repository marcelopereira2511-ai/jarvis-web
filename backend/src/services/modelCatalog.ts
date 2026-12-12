import axios from 'axios'

// OpenRouter's public model catalog (no key needed). Read at most once per CATALOG_TTL_MS and
// shared by everything that needs official names, prices, context length or supported
// parameters. A failed read returns null — callers fall back (raw ids, "price n/a"), they never
// invent values.

const CATALOG_URL = 'https://openrouter.ai/api/v1/models'
export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10_000

export interface CatalogPricing {
  /** USD per token, as OpenRouter reports it (strings in the API, parsed here). */
  prompt: number | null
  completion: number | null
  input_cache_read: number | null
  input_cache_write: number | null
}

export interface CatalogModel {
  id: string
  name: string
  created: number | null
  context_length: number | null
  pricing: CatalogPricing
  supported_parameters: string[]
}

type Json = Record<string, unknown>

function obj(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
}

function price(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function toCatalogModel(raw: unknown): CatalogModel | null {
  const row = obj(raw)
  if (!row || typeof row.id !== 'string' || typeof row.name !== 'string') return null
  const pricing = obj(row.pricing)
  return {
    id: row.id,
    name: row.name,
    created: typeof row.created === 'number' ? row.created : null,
    context_length: typeof row.context_length === 'number' ? row.context_length : null,
    pricing: {
      prompt: price(pricing?.prompt),
      completion: price(pricing?.completion),
      input_cache_read: price(pricing?.input_cache_read),
      input_cache_write: price(pricing?.input_cache_write),
    },
    supported_parameters: Array.isArray(row.supported_parameters)
      ? row.supported_parameters.filter((p): p is string => typeof p === 'string')
      : [],
  }
}

let cached: { at: number; value: Promise<Map<string, CatalogModel> | null> } | null = null

async function fetchCatalog(): Promise<Map<string, CatalogModel> | null> {
  try {
    const res = await axios.get<unknown>(CATALOG_URL, { timeout: REQUEST_TIMEOUT_MS })
    const data = obj(res.data)?.data
    if (!Array.isArray(data)) {
      console.error('[ModelCatalog] unexpected response shape (no data array)')
      return null
    }
    const models = new Map<string, CatalogModel>()
    for (const raw of data) {
      const model = toCatalogModel(raw)
      if (model) models.set(model.id, model)
    }
    return models
  } catch (err) {
    const status = axios.isAxiosError(err) ? (err.response?.status ?? err.code ?? 'network') : 'unexpected'
    console.error(`[ModelCatalog] OpenRouter catalog unavailable (${status})`)
    return null
  }
}

/** After a failed read, wait this long before asking OpenRouter again. */
export const CATALOG_RETRY_AFTER_FAILURE_MS = 60_000

/** The catalog keyed by model id, or null when it can't be read. A success is kept for
 *  CATALOG_TTL_MS; a failure only for CATALOG_RETRY_AFTER_FAILURE_MS. */
export async function getOpenRouterCatalog(nowMs: number = Date.now()): Promise<Map<string, CatalogModel> | null> {
  if (cached) {
    const age = nowMs - cached.at
    const value = await cached.value
    if (value && age < CATALOG_TTL_MS) return value
    if (!value && age < CATALOG_RETRY_AFTER_FAILURE_MS) return null
  }
  const value = fetchCatalog()
  cached = { at: nowMs, value }
  return value
}

/** Catalog entry for an id, tolerating a version written with a hyphen where the catalog uses
 *  a dot ("claude-sonnet-4-6" vs "claude-sonnet-4.6") or the other way round. Exact match wins,
 *  so dated ids ("gpt-4o-mini-2024-07-18") are found as they are. */
export function findCatalogModel(catalog: Map<string, CatalogModel>, id: string): CatalogModel | undefined {
  return catalog.get(id) ?? catalog.get(id.replace(/(\d)-(\d)/g, '$1.$2')) ?? catalog.get(id.replace(/(\d)\.(\d)/g, '$1-$2'))
}

export function resetCatalogCache(): void {
  cached = null
}
