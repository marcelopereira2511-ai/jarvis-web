// Provider registry for the chat model selector (rule set by Marcelo, 30 Sep 2026):
//   1. OpenAI models are listed and called through OpenAI's own API (OPENAI_API_KEY), never
//      through OpenRouter.
//   2. Every other family (Anthropic, Gemini, DeepSeek, Qwen, Grok) goes through OpenRouter —
//      unless a direct key for that family is set AND the code has a client for it.
// Today only OpenAI has a direct client. Adding a direct provider later is one entry in
// DIRECT_FAMILY_PROVIDERS plus its client in services/tools/modelOverride.ts.

export type ProviderId = 'openai' | 'openrouter'

export type ModelFamily = 'anthropic' | 'gemini' | 'deepseek' | 'qwen' | 'grok'

/** OpenRouter catalog prefix per family (the id before the "/"). */
export const FAMILY_PREFIXES: Record<ModelFamily, string> = {
  anthropic: 'anthropic/',
  gemini: 'google/gemini',
  deepseek: 'deepseek/',
  qwen: 'qwen/',
  grok: 'x-ai/grok',
}

interface DirectProvider {
  provider: ProviderId
  envKey: string
}

/** Families with a direct client in this codebase — none yet (OpenAI is its own list). */
const DIRECT_FAMILY_PROVIDERS: Partial<Record<ModelFamily, DirectProvider>> = {}

export const PROVIDER_ENV_KEYS: Record<ProviderId, string> = {
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
}

/** The provider a family's models are called through: direct only with a key and a client. */
export function providerForFamily(family: ModelFamily): ProviderId {
  const direct = DIRECT_FAMILY_PROVIDERS[family]
  return direct && process.env[direct.envKey] ? direct.provider : 'openrouter'
}

/** Which provider keys are set — booleans only, never values. */
export function providerKeyStatus(): Record<string, boolean> {
  const status: Record<string, boolean> = {}
  for (const envKey of Object.values(PROVIDER_ENV_KEYS)) status[envKey] = Boolean(process.env[envKey])
  for (const direct of Object.values(DIRECT_FAMILY_PROVIDERS)) {
    if (direct) status[direct.envKey] = Boolean(process.env[direct.envKey])
  }
  return status
}
