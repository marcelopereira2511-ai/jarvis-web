// Cost tracker arithmetic kept out of the components.

/**
 * Rows whose cost was never measured by the provider: historical `mcp_obsidian` rows (invented tokens)
 * and composite executors (`manus_api+claude_sonnet`). Mirrors isEstimatedModel in
 * backend/src/services/memory.ts (tested there) — used only for usage events that arrive live; the
 * ALL-TIME totals the backend sends already split them.
 */
export function isEstimatedModel(model: string): boolean {
  return model === 'mcp_obsidian' || model.includes('+')
}

export interface OpenRouterReconciliation {
  /** What OpenRouter says this key has spent in total. */
  keyTotal: number
  /** Measured cost Jarvis recorded for OpenRouter-billed models (estimates excluded). */
  tracked: number
  /** keyTotal - tracked: spend the usage log never saw (calls before tracking existed, failed calls, other clients). */
  untracked: number
}

/**
 * OpenRouter's KEY TOTAL against what jarvis_usage recorded for the same key. They are not forced to
 * match: the difference is shown as "untracked". null when the key total is not a lifetime figure
 * (a monthly or daily window cannot be compared with an all-time sum).
 */
export function reconcileOpenRouter(
  keyTotal: { used: number | null; period: string | null } | null,
  lifetimeByModel: Record<string, { cost: number; estimated?: true }>,
  isOpenRouterModel: (model: string) => boolean
): OpenRouterReconciliation | null {
  if (!keyTotal || keyTotal.used === null || keyTotal.period !== 'KEY TOTAL') return null
  let tracked = 0
  for (const [model, stats] of Object.entries(lifetimeByModel)) {
    if (stats.estimated || !isOpenRouterModel(model)) continue
    tracked += stats.cost
  }
  return { keyTotal: keyTotal.used, tracked, untracked: keyTotal.used - tracked }
}
