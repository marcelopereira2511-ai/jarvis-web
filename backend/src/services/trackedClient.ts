import OpenAI from 'openai'
import { logUsage, estimateCost } from './memory'

// The one place an OpenRouter client is built. Every chat.completions.create call made through it
// is recorded in `jarvis_usage` with the REAL cost OpenRouter charged, taken from (in order):
//   1. `usage.cost` in the response itself — OpenRouter reports what it charged, no extra request;
//   2. its /generation endpoint, when the response did not carry a cost;
//   3. the price-table estimate, when neither is available.

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
// Measured: /generation answers 404 for ~8s after a call ends, so the lookup waits before each
// attempt (cumulative 1s, 3s, 6s, 10s, 15s). It runs in the background, never blocking the caller.
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 3000, 4000, 5000]

type ChatCompletion = OpenAI.Chat.ChatCompletion
type ChatCompletionChunk = OpenAI.Chat.ChatCompletionChunk
type NonStreamingParams = OpenAI.Chat.ChatCompletionCreateParamsNonStreaming
type StreamingParams = OpenAI.Chat.ChatCompletionCreateParamsStreaming

export interface TrackedClientOptions {
  /** false: this client does not record its calls. Only for calls whose usage the caller already
   *  reports upward (chat/voice log the whole request themselves) — recording it here as well
   *  would count the same call twice. Default true. */
  track?: boolean
  /** Session the usage belongs to; jarvis_usage.session_id is null when omitted. */
  sessionId?: string | null
  /** Waits (ms) before each attempt to read the real cost; one attempt per entry. */
  retryDelaysMs?: readonly number[]
}

export interface TrackedClient {
  chat: {
    completions: {
      create(params: NonStreamingParams): Promise<ChatCompletion>
      create(params: StreamingParams): Promise<AsyncIterable<ChatCompletionChunk>>
    }
  }
}

interface CallContext {
  apiKey: string
  taskType: string
  model: string
  sessionId: string | null
  retryDelaysMs: readonly number[]
  startedAt: number
}

interface CallOutcome {
  generationId: string | undefined
  inputTokens: number
  outputTokens: number
  /** The cost OpenRouter reported in the response's own usage block, when it did. */
  reportedCostUsd: number | null
  /** How long the call itself took (measured when it ended, not after the cost lookup). */
  durationMs: number
}

interface ReportedUsage {
  prompt_tokens?: number
  completion_tokens?: number
  cost?: unknown
}

function reportedCost(usage: ReportedUsage | null | undefined): number | null {
  const cost = usage?.cost
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : null
}

const pendingLogs = new Set<Promise<void>>()

/** Resolves once every usage record scheduled so far has been written (or has failed). For
 *  tests and one-off scripts that exit right after their last call. */
export async function flushUsageLogs(): Promise<void> {
  await Promise.allSettled([...pendingLogs])
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function isUsageTrackingDisabled(): boolean {
  return process.env.JARVIS_USAGE_TRACKING === 'off'
}

/** The cost OpenRouter actually charged for one generation, or null when it cannot be read.
 *  Retries only while the generation is still "not found" — any other failure will not fix itself. */
async function fetchRealCost(generationId: string, ctx: CallContext): Promise<number | null> {
  const url = `${OPENROUTER_BASE_URL}/generation?id=${encodeURIComponent(generationId)}`
  for (const delayMs of ctx.retryDelaysMs) {
    await sleep(delayMs)
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${ctx.apiKey}` } })
      if (res.ok) {
        const body = (await res.json()) as { data?: { total_cost?: unknown } }
        const cost = body.data?.total_cost
        return typeof cost === 'number' && Number.isFinite(cost) ? cost : null
      }
      if (res.status !== 404) return null
    } catch {
      // network hiccup — try again
    }
  }
  return null
}

async function recordUsage(ctx: CallContext, outcome: CallOutcome): Promise<void> {
  const realCost =
    outcome.reportedCostUsd ?? (outcome.generationId ? await fetchRealCost(outcome.generationId, ctx) : null)
  const costUsd = realCost ?? estimateCost(ctx.model, outcome.inputTokens, outcome.outputTokens)
  if (realCost === null) {
    const fallback = costUsd === null ? 'no price for this model, logging cost n/a' : 'logging the price-table estimate'
    console.warn(`[Usage] Real cost unavailable for ${ctx.taskType} (${outcome.generationId ?? 'no generation id'}) — ${fallback}`)
  }
  await logUsage({
    sessionId: ctx.sessionId,
    model: ctx.model,
    taskType: ctx.taskType,
    inputTokens: outcome.inputTokens,
    outputTokens: outcome.outputTokens,
    durationMs: outcome.durationMs,
    costUsd,
  })
}

/** Records in the background: the pipeline never waits for, or fails because of, bookkeeping. */
function scheduleRecord(ctx: CallContext, outcome: CallOutcome): void {
  const work: Promise<void> = recordUsage(ctx, outcome)
    .catch(err => console.warn('[Usage] Failed to record usage:', err instanceof Error ? err.message : err))
    .finally(() => pendingLogs.delete(work))
  pendingLogs.add(work)
}

async function* trackStream(
  source: AsyncIterable<ChatCompletionChunk>,
  ctx: CallContext
): AsyncGenerator<ChatCompletionChunk> {
  const outcome = { generationId: undefined as string | undefined, inputTokens: 0, outputTokens: 0, reportedCostUsd: null as number | null }
  try {
    for await (const chunk of source) {
      outcome.generationId ??= chunk.id
      if (chunk.usage) {
        outcome.inputTokens = chunk.usage.prompt_tokens
        outcome.outputTokens = chunk.usage.completion_tokens
        outcome.reportedCostUsd = reportedCost(chunk.usage as ReportedUsage)
      }
      yield chunk
    }
  } finally {
    scheduleRecord(ctx, { ...outcome, durationMs: Date.now() - ctx.startedAt })
  }
}

/**
 * OPENROUTER_MAX_RETRIES caps the SDK's own automatic retries (it retries 429/5xx/network errors,
 * default 2). Unset = the SDK default, so production behaviour is unchanged; the offline harness
 * sets it to 0 so a paid call is never repeated behind its back.
 */
export function sdkMaxRetriesFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env.OPENROUTER_MAX_RETRIES
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

export function createTrackedClient(apiKey: string, taskType: string, options: TrackedClientOptions = {}): TrackedClient {
  const maxRetries = sdkMaxRetriesFromEnv()
  const inner = new OpenAI({ apiKey, baseURL: OPENROUTER_BASE_URL, ...(maxRetries !== undefined ? { maxRetries } : {}) })
  const { track = true, sessionId = null, retryDelaysMs = DEFAULT_RETRY_DELAYS_MS } = options

  async function create(params: NonStreamingParams | StreamingParams): Promise<ChatCompletion | AsyncIterable<ChatCompletionChunk>> {
    if (!track || isUsageTrackingDisabled()) return inner.chat.completions.create(params as NonStreamingParams)

    const ctx: CallContext = { apiKey, taskType, model: params.model, sessionId, retryDelaysMs, startedAt: Date.now() }

    if (params.stream) {
      const streamParams = { ...params, stream_options: { include_usage: true, ...params.stream_options } }
      return trackStream(await inner.chat.completions.create(streamParams), ctx)
    }

    const response = await inner.chat.completions.create(params)
    scheduleRecord(ctx, {
      generationId: response.id,
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0,
      reportedCostUsd: reportedCost(response.usage as ReportedUsage | undefined),
      durationMs: Date.now() - ctx.startedAt,
    })
    return response
  }

  return { chat: { completions: { create } as TrackedClient['chat']['completions'] } }
}
