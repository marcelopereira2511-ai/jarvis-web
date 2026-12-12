import { PipelineError } from './errors'

// Outbound is paused (decision of 3 Oct 2026): the code stays, but nothing starts an outbound run
// unless OUTBOUND_ENABLED is exactly "true". Same convention as OUTREACH_LIVE_SEND.

export const OUTBOUND_PAUSED_MESSAGE = 'Outbound is paused (OUTBOUND_ENABLED is off) — no outbound run started'

export function outboundEnabled(): boolean {
  return process.env.OUTBOUND_ENABLED === 'true'
}

/** Throws 409 OUTBOUND_PAUSED when `mode` involves outbound and the flag is off. Callers invoke
 *  it before anything is inserted or started, so a refused request leaves no run behind. */
export function assertOutboundAllowed(mode: 'outbound' | 'inbound' | 'both'): void {
  if (mode !== 'inbound' && !outboundEnabled()) throw new PipelineError(409, 'OUTBOUND_PAUSED', OUTBOUND_PAUSED_MESSAGE)
}
