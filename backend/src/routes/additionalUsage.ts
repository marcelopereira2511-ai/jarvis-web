import { logUsage, estimateCost } from '../services/memory'
import type { AdditionalUsage } from '../services/orchestrator'

/** Logs each extra model call of a request (e.g. Codex before its review) as its own row and
 *  tells the HUD about it. Fire-and-forget, like the request's main usage row. */
export function recordAdditionalUsage(
  extra: AdditionalUsage[] | undefined,
  sessionId: string | null,
  taskType: string,
  emit: (event: string, data: unknown) => void,
): void {
  for (const usage of extra ?? []) {
    const costUsd = estimateCost(usage.model, usage.inputTokens, usage.outputTokens)
    logUsage({
      sessionId,
      model: usage.model,
      taskType,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      durationMs: usage.durationMs,
      costUsd,
    }).catch(err => console.error('[Jarvis] Usage log error:', err))
    emit('usage_update', { model: usage.model, tokens: usage.inputTokens + usage.outputTokens, cost_usd: costUsd, extra: true })
  }
}
