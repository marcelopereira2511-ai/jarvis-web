import { logUsage } from './memory'
import { isUsageTrackingDisabled } from './trackedClient'
import { getIo } from '../socket'

// Speech is billed per unit of audio, not per token: Whisper per minute of input audio, TTS per
// input character. Rows go to jarvis_usage with usage_unit / usage_quantity and tokens = 0.

export type AudioUnit = 'seconds' | 'characters'

export const AUDIO_PRICING_SOURCE = 'OpenAI official price table, 30 Sep 2026'

/** USD per unit. A model missing here is logged with its unit and cost null (n/a). */
export const AUDIO_PRICING: Record<string, { unit: AudioUnit; usdPerUnit: number }> = {
  'whisper-1': { unit: 'seconds', usdPerUnit: 0.006 / 60 }, // $0.006 per minute
  'tts-1': { unit: 'characters', usdPerUnit: 15 / 1_000_000 }, // $15.00 per 1M characters
}

export function audioCost(model: string, quantity: number | null): number | null {
  const pricing = AUDIO_PRICING[model]
  if (!pricing || quantity === null) return null
  return quantity * pricing.usdPerUnit
}

export interface AudioUsage {
  model: string
  taskType: string
  unit: AudioUnit
  /** null when the provider didn't report it (cost is then n/a too). */
  quantity: number | null
  durationMs: number
  sessionId?: string | null
}

/** Fire-and-forget: speech never fails because of bookkeeping. */
export function recordAudioUsage(usage: AudioUsage): void {
  if (isUsageTrackingDisabled()) return
  const costUsd = audioCost(usage.model, usage.quantity)

  logUsage({
    sessionId: usage.sessionId ?? null,
    model: usage.model,
    taskType: usage.taskType,
    inputTokens: 0,
    outputTokens: 0,
    durationMs: usage.durationMs,
    costUsd,
    usageUnit: usage.unit,
    usageQuantity: usage.quantity,
  }).catch(err => console.warn('[Usage] Failed to record audio usage:', err instanceof Error ? err.message : err))

  try {
    getIo().emit('usage_update', { model: usage.model, tokens: 0, cost_usd: costUsd })
  } catch {
    // socket not initialised (scripts, tests) — the row is still recorded
  }
}
