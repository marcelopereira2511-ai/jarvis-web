import { findCatalogModel, getOpenRouterCatalog } from './modelCatalog'

// Single point of configuration for which Claude model each backend task uses (all via
// OpenRouter). Reverting is changing an env var:
//   PIPELINE_MODEL        — the 5 Lead Pipeline tasks (default below)
//   MATCHER_MODEL, QUALIFIER_MODEL, DRAFTER_SALES_MODEL, DRAFTER_MARKETING_MODEL,
//   EMPLOYMENT_DRAFTER_MODEL — optional per-task overrides
//   CHAT_SONNET_MODEL     — chat (claude_sonnet_self), review, Obsidian, summarizer
// Independent of the chat's model dropdown. The router's classifier (gpt-4o-mini) is not here.

export const PIPELINE_TASKS = ['matcher', 'qualifier', 'drafter_sales', 'drafter_marketing', 'employment_drafter'] as const
export type PipelineTask = (typeof PIPELINE_TASKS)[number]

/** Switched from anthropic/claude-sonnet-4-6 on 30 Sep 2026 (decision 2). */
export const DEFAULT_PIPELINE_MODEL = 'anthropic/claude-sonnet-5.5'
/** Used when a configured pipeline model is not in the OpenRouter catalog. */
export const PREVIOUS_PIPELINE_MODEL = 'anthropic/claude-sonnet-4-6'
export const DEFAULT_CHAT_SONNET_MODEL = 'anthropic/claude-sonnet-5.5'

const TASK_OVERRIDE_ENV: Record<PipelineTask, string> = {
  matcher: 'MATCHER_MODEL',
  qualifier: 'QUALIFIER_MODEL',
  drafter_sales: 'DRAFTER_SALES_MODEL',
  drafter_marketing: 'DRAFTER_MARKETING_MODEL',
  employment_drafter: 'EMPLOYMENT_DRAFTER_MODEL',
}

function envValue(name: string): string | undefined {
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

function configuredPipelineModel(task: PipelineTask): string {
  return envValue(TASK_OVERRIDE_ENV[task]) ?? envValue('PIPELINE_MODEL') ?? DEFAULT_PIPELINE_MODEL
}

/** Set by validateModelConfig() when a configured id is not in the catalog. */
const pipelineFallbacks = new Map<PipelineTask, string>()
let chatFallback: string | null = null

export function pipelineModel(task: PipelineTask): string {
  return pipelineFallbacks.get(task) ?? configuredPipelineModel(task)
}

function configuredChatModel(): string {
  return envValue('CHAT_SONNET_MODEL') ?? DEFAULT_CHAT_SONNET_MODEL
}

export function chatSonnetModel(): string {
  return chatFallback ?? configuredChatModel()
}

export interface ModelCheck {
  task: PipelineTask | 'chat'
  configured: string
  effective: string
  status: 'ok' | 'invalid_fallback' | 'unverified'
}

/**
 * Startup check: logs (no secrets) the effective model id per task and validates each against
 * the cached OpenRouter catalog. An id the catalog doesn't know makes that pipeline task fall
 * back to PREVIOUS_PIPELINE_MODEL with a clear error. When the catalog can't be read nothing
 * is changed — the ids are only reported as unverified.
 */
export async function validateModelConfig(): Promise<ModelCheck[]> {
  pipelineFallbacks.clear()
  chatFallback = null
  const catalog = await getOpenRouterCatalog()
  const checks: ModelCheck[] = []

  for (const task of PIPELINE_TASKS) {
    const configured = configuredPipelineModel(task)
    if (!catalog) {
      checks.push({ task, configured, effective: configured, status: 'unverified' })
    } else if (findCatalogModel(catalog, configured)) {
      checks.push({ task, configured, effective: configured, status: 'ok' })
    } else {
      pipelineFallbacks.set(task, PREVIOUS_PIPELINE_MODEL)
      checks.push({ task, configured, effective: PREVIOUS_PIPELINE_MODEL, status: 'invalid_fallback' })
    }
  }

  const chat = configuredChatModel()
  if (!catalog) {
    checks.push({ task: 'chat', configured: chat, effective: chat, status: 'unverified' })
  } else if (findCatalogModel(catalog, chat)) {
    checks.push({ task: 'chat', configured: chat, effective: chat, status: 'ok' })
  } else {
    chatFallback = DEFAULT_CHAT_SONNET_MODEL
    checks.push({ task: 'chat', configured: chat, effective: DEFAULT_CHAT_SONNET_MODEL, status: 'invalid_fallback' })
  }

  for (const check of checks) {
    if (check.status === 'invalid_fallback') {
      console.error(`[Models] ${check.task}: "${check.configured}" is not in the OpenRouter catalog — falling back to ${check.effective}`)
    } else {
      console.log(`[Models] ${check.task}: ${check.effective}${check.status === 'unverified' ? ' (catalog unavailable, not verified)' : ''}`)
    }
  }
  return checks
}

export function resetModelConfig(): void {
  pipelineFallbacks.clear()
  chatFallback = null
}
