import { findCatalogModel, getOpenRouterCatalog } from './modelCatalog'

// Display names for jarvis_usage.model values. That column mixes real model ids with executor
// names (mcp_github, manus_api, pipeline_*, sales_*, composites like "openai/o3-mini+claude_sonnet"),
// so every value is classified first; executors are never shown as a model nor lumped into OTHER.

export type UsageModelKind = 'openrouter' | 'openai' | 'audio' | 'executor'

export interface ModelDisplay {
  name: string
  kind: UsageModelKind
}

/**
 * OpenAI's /v1/models has no display names. Only the featured models (names as shown in the
 * ChatGPT model picker, from Marcelo's screenshot, 30 Sep 2026) get one here; every other
 * OpenAI id is shown as the id itself — never an invented name.
 */
export const OPENAI_DISPLAY_NAMES: Record<string, string> = {
  'gpt-6.1-sol': 'GPT-6.1 Sol',
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6-sol': 'GPT-6 Sol',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-5.6-sol': 'GPT-5.6 Sol',
  'gpt-5.6-terra': 'GPT-5.6 Terra',
  'gpt-5.6-luna': 'GPT-5.6 Luna',
  'gpt-5.5': 'GPT-5.5',
}

const OPENROUTER_ID = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9._:-]+$/
const OPENAI_BARE_ID = /^(gpt-|chatgpt-|o\d)/
const AUDIO_ID = /^(whisper-|tts-)/

// orchestrator.ts logs "<model>(fallback)" and "<executor>(error)".
const QUALIFIER_SUFFIX = /\(([a-z]+)\)$/

function splitQualifier(model: string): { base: string; qualifier: string | null } {
  const match = model.match(QUALIFIER_SUFFIX)
  return match ? { base: model.slice(0, match.index), qualifier: match[1] } : { base: model, qualifier: null }
}

export function classifyUsageModel(raw: string): UsageModelKind {
  const model = splitQualifier(raw).base
  if (OPENROUTER_ID.test(model)) return 'openrouter'
  if (AUDIO_ID.test(model)) return 'audio'
  if (OPENAI_BARE_ID.test(model)) return 'openai'
  return 'executor'
}

/** "Anthropic: Claude Sonnet 4.6" → "Claude Sonnet 4.6" (the provider is already in the id). */
function withoutProviderPrefix(catalogName: string): string {
  const separator = catalogName.indexOf(': ')
  return separator > 0 ? catalogName.slice(separator + 2) : catalogName
}

/** Official names from the OpenRouter catalog (cached 24h); raw id when the catalog or the id
 *  is unavailable. */
export async function resolveDisplayNames(models: string[]): Promise<Record<string, ModelDisplay>> {
  const needsCatalog = models.some(model => classifyUsageModel(model) === 'openrouter')
  const catalog = needsCatalog ? await getOpenRouterCatalog() : null

  const result: Record<string, ModelDisplay> = {}
  for (const raw of models) {
    const { base: model, qualifier } = splitQualifier(raw)
    const kind = classifyUsageModel(model)
    let name: string
    if (kind === 'openrouter') {
      const entry = catalog ? findCatalogModel(catalog, model) : undefined
      name = entry ? withoutProviderPrefix(entry.name) : model
    } else if (kind === 'openai') {
      name = OPENAI_DISPLAY_NAMES[model] ?? model
    } else if (kind === 'audio') {
      name = `${model.startsWith('whisper-') ? 'STT' : 'TTS'} (${model})`
    } else {
      name = model
    }
    result[raw] = { kind, name: qualifier ? `${name} (${qualifier})` : name }
  }
  return result
}
