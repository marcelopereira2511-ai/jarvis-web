import type { ModelOverrideRequest } from './modelOptions'

// Shape check for a UI-selected model coming from the client (chat body / voice query). This only
// rejects malformed input; whether the id is actually allowed is decided against the catalogs.
const PROVIDERS = new Set(['openai', 'openrouter'])
const MODEL_ID = /^[A-Za-z0-9._:/-]{1,100}$/

export function parseModelOverride(provider: unknown, modelId: unknown): ModelOverrideRequest | null {
  if (typeof provider !== 'string' || typeof modelId !== 'string') return null
  if (!PROVIDERS.has(provider) || !MODEL_ID.test(modelId)) return null
  return { provider: provider as ModelOverrideRequest['provider'], model_id: modelId }
}

/** MCP executors keep their fixed model: a UI-selected model never applies while one is active. */
export function pickForced(forcedExecutor: string | undefined, override: ModelOverrideRequest | null): string | ModelOverrideRequest | undefined {
  if (forcedExecutor?.startsWith('mcp_')) return forcedExecutor
  return override ?? forcedExecutor
}
