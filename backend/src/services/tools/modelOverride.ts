import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import type { ToolResult } from './gpt'
import { openAICost } from '../providers/openaiModels'
import { PROVIDER_ENV_KEYS } from '../providers/registry'
import type { ModelOption } from '../providers/modelOptions'

// The UI model selector's executor: runs one chat turn on the chosen model. Minimal request
// (model + messages only) — never temperature/top_p, never tools: function calling on some
// OpenAI models only works with reasoning off, so tools are simply not offered here. No retries
// with other parameters: a refusal comes back to the user as a clear message.

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

export interface ModelOverrideResult extends ToolResult {
  /** Real cost (OpenRouter's reported cost, or the OpenAI price table); null = n/a. */
  costUsd: number | null
}

const FRIENDLY_ERRORS: Record<number, string> = {
  400: 'The model rejected the request parameters.',
  402: 'Not enough credits on this account for this model.',
  403: 'Model not available on this account.',
  404: 'Model not available on this account.',
  429: 'Rate limited by the provider — try again in a moment or pick another model.',
}

function statusOf(err: unknown): number | null {
  const status = (err as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : null
}

function clientFor(option: ModelOption): OpenAI {
  const apiKey = process.env[PROVIDER_ENV_KEYS[option.provider]]
  if (!apiKey) throw new Error(`${PROVIDER_ENV_KEYS[option.provider]} not configured`)
  return option.provider === 'openai'
    ? new OpenAI({ apiKey, maxRetries: 0 })
    : new OpenAI({ apiKey, baseURL: OPENROUTER_BASE_URL, maxRetries: 0 })
}

type UsageWithExtras = {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
  /** OpenRouter: real cost in USD when usage accounting is requested. */
  cost?: number
}

export async function runModelOverride(option: ModelOption, messages: ChatCompletionMessageParam[]): Promise<ModelOverrideResult> {
  const start = Date.now()
  const client = clientFor(option)
  // OpenRouter: ask for usage accounting so the real cost comes back with the answer.
  const params = option.provider === 'openrouter'
    ? ({ model: option.model_id, messages, usage: { include: true } } as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming)
    : { model: option.model_id, messages }

  try {
    const response = await client.chat.completions.create(params)
    const usage = (response.usage ?? {}) as UsageWithExtras
    const inputTokens = usage.prompt_tokens ?? 0
    const outputTokens = usage.completion_tokens ?? 0
    const costUsd =
      option.provider === 'openai'
        ? openAICost(option.model_id, inputTokens, usage.prompt_tokens_details?.cached_tokens ?? 0, outputTokens)
        : typeof usage.cost === 'number' ? usage.cost : null
    return {
      text: response.choices[0]?.message.content ?? '',
      model: option.model_id,
      inputTokens,
      outputTokens,
      durationMs: Date.now() - start,
      costUsd,
    }
  } catch (err) {
    const status = statusOf(err)
    const friendly = status !== null ? FRIENDLY_ERRORS[status] : undefined
    if (!friendly) throw err
    console.warn(`[ModelOverride] ${option.provider} ${option.model_id} refused (HTTP ${status})`)
    return {
      text: `${friendly} (${option.name})`,
      model: `${option.model_id}(error)`,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: Date.now() - start,
      costUsd: 0,
    }
  }
}
