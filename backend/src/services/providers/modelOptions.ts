import { getOpenRouterCatalog, type CatalogModel } from '../modelCatalog'
import { OPENAI_DISPLAY_NAMES } from '../modelNames'
import {
  getOpenAIModels,
  isDatedSnapshot,
  isOpenAIChatModel,
  OPENAI_FEATURED_IDS,
  OPENAI_PRICES,
  OPENAI_PRICE_SOURCE,
} from './openaiModels'
import { FAMILY_PREFIXES, providerForFamily, type ModelFamily, type ProviderId } from './registry'

// The chat model selector's lists, built server-side from cached catalogs (OpenRouter 24h,
// OpenAI 24h) — never per dropdown open. Also the allowlist an override is validated against:
// a model id from the client is only used when it is in one of these lists.

/** Input price above this (USD per 1M tokens) is flagged: orange in the UI + confirm once. */
export const EXPENSIVE_INPUT_PER_M = 5

export interface ModelOption {
  provider: ProviderId
  model_id: string
  name: string
  /** USD per 1M tokens; null = price n/a. */
  input_per_m: number | null
  output_per_m: number | null
  created: number | null
  expensive: boolean
  /** Only listed under "see all" (dated snapshots). */
  see_all_only: boolean
  promo: string | null
}

export interface ModelCatalogResponse {
  anthropic: ModelOption[] | null
  openai: { featured: ModelOption[]; others: ModelOption[]; price_source: string } | null
  other: Record<Exclude<ModelFamily, 'anthropic'>, ModelOption[]> | null
}

const PER_TOKEN_TO_PER_M = 1_000_000
const OTHER_FAMILIES: Exclude<ModelFamily, 'anthropic'>[] = ['gemini', 'deepseek', 'qwen', 'grok']

function withoutProviderPrefix(name: string): string {
  const separator = name.indexOf(': ')
  return separator > 0 ? name.slice(separator + 2) : name
}

/** Variants (":batch", ":free", ...), free models and test models are left out. */
function isListedOpenRouterModel(model: CatalogModel): boolean {
  if (model.id.includes(':')) return false
  if (/test/i.test(model.id)) return false
  const { prompt, completion } = model.pricing
  return !(prompt === 0 && completion === 0)
}

function perMillion(perToken: number | null): number | null {
  return perToken === null ? null : Math.round(perToken * PER_TOKEN_TO_PER_M * 10_000) / 10_000
}

function openRouterOption(model: CatalogModel, provider: ProviderId): ModelOption {
  const input = perMillion(model.pricing.prompt)
  return {
    provider,
    model_id: model.id,
    name: withoutProviderPrefix(model.name),
    input_per_m: input,
    output_per_m: perMillion(model.pricing.completion),
    created: model.created,
    expensive: input !== null && input > EXPENSIVE_INPUT_PER_M,
    see_all_only: false,
    promo: null,
  }
}

function newestFirst(a: ModelOption, b: ModelOption): number {
  return (b.created ?? 0) - (a.created ?? 0)
}

function familyOptions(catalog: Map<string, CatalogModel>, family: ModelFamily): ModelOption[] {
  const prefix = FAMILY_PREFIXES[family]
  const provider = providerForFamily(family)
  return [...catalog.values()]
    .filter(model => model.id.startsWith(prefix) && isListedOpenRouterModel(model))
    .map(model => openRouterOption(model, provider))
    .sort(newestFirst)
}

function openAIOption(id: string, created: number | null): ModelOption {
  const price = OPENAI_PRICES[id]
  return {
    provider: 'openai',
    model_id: id,
    name: OPENAI_DISPLAY_NAMES[id] ?? id,
    input_per_m: price?.input ?? null,
    output_per_m: price?.output ?? null,
    created,
    expensive: price !== undefined && price.input > EXPENSIVE_INPUT_PER_M,
    see_all_only: isDatedSnapshot(id),
    promo: price?.promo ?? null,
  }
}

export async function getModelCatalog(): Promise<ModelCatalogResponse> {
  const [openRouter, openAIModels] = await Promise.all([getOpenRouterCatalog(), getOpenAIModels()])

  let openai: ModelCatalogResponse['openai'] = null
  if (openAIModels) {
    const chat = openAIModels.filter(m => isOpenAIChatModel(m.id))
    const byId = new Map(chat.map(m => [m.id, m]))
    const featuredIds = new Set<string>(OPENAI_FEATURED_IDS)
    openai = {
      featured: OPENAI_FEATURED_IDS.filter(id => byId.has(id)).map(id => openAIOption(id, byId.get(id)!.created)),
      others: chat.filter(m => !featuredIds.has(m.id)).map(m => openAIOption(m.id, m.created)).sort(newestFirst),
      price_source: OPENAI_PRICE_SOURCE,
    }
  }

  return {
    anthropic: openRouter ? familyOptions(openRouter, 'anthropic') : null,
    openai,
    other: openRouter
      ? (Object.fromEntries(OTHER_FAMILIES.map(f => [f, familyOptions(openRouter, f)])) as Record<Exclude<ModelFamily, 'anthropic'>, ModelOption[]>)
      : null,
  }
}

export interface ModelOverrideRequest {
  provider: ProviderId
  model_id: string
}

/** The allowlisted option for a client-sent override, or null (unknown id, unavailable catalog). */
export async function resolveModelOverride(request: ModelOverrideRequest): Promise<ModelOption | null> {
  const catalog = await getModelCatalog()
  const candidates =
    request.provider === 'openai'
      ? [...(catalog.openai?.featured ?? []), ...(catalog.openai?.others ?? [])]
      : [...(catalog.anthropic ?? []), ...Object.values(catalog.other ?? {}).flat()]
  return candidates.find(option => option.model_id === request.model_id && option.provider === request.provider) ?? null
}
