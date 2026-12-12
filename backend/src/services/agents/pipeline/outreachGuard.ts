// Safety switches for the only two places /pipeline ever touches Gmail for real: outbound
// approve (creates a draft) and send (sends a message). Deliberately separate from
// sender.ts/sales's /sales/* routes — those keep sending for real unconditionally
// (compatibility, decision 6); this new layer defaults to safe.

/** Real Gmail calls (draft creation, sending) only happen when this is exactly "true". */
export function liveSendEnabled(): boolean {
  return process.env.OUTREACH_LIVE_SEND === 'true'
}

/**
 * When set, every Gmail call this layer makes (draft creation and send) goes to this address
 * instead of the lead's real one — for end-to-end testing without emailing real companies.
 * This function only honors the env var; per the user's own instruction, it must not be set
 * without their explicit confirmation first.
 */
export function resolveRecipient(actualEmail: string): string {
  return process.env.OUTREACH_TEST_RECIPIENT || actualEmail
}
