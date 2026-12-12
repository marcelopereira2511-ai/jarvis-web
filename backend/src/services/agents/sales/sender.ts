import { google } from 'googleapis'
// tracker.ts owns sales_leads AND sales_optouts persistence (Arquitectura.md's
// "Persistência leads + opt-outs" is a single row assigned to tracker.ts) — the
// opt-out check itself lives there now, this just re-uses it under the name
// this file's callers already use, so createDraft/sendDraft below are unchanged.
import { checkOptout as isOptedOut } from './tracker'

export interface DraftResult {
  draftId: string
  messageId: string
}

export { isOptedOut }

// gmail.compose covers create/read/update/delete of drafts and sending mail —
// the narrowest scope that covers everything sender.ts needs.
const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.compose']

function getOAuth2Client() {
  const clientId = process.env.GMAIL_CLIENT_ID
  const clientSecret = process.env.GMAIL_CLIENT_SECRET
  const redirectUri = process.env.GMAIL_REDIRECT_URI
  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error('Gmail OAuth not configured (GMAIL_CLIENT_ID/GMAIL_CLIENT_SECRET/GMAIL_REDIRECT_URI)')
  }

  const client = new google.auth.OAuth2(clientId, clientSecret, redirectUri)

  const refreshToken = process.env.GMAIL_REFRESH_TOKEN
  if (!refreshToken) throw new Error('GMAIL_REFRESH_TOKEN not configured — run the Gmail OAuth setup first')
  client.setCredentials({ refresh_token: refreshToken })

  return client
}

function getGmailClient() {
  return google.gmail({ version: 'v1', auth: getOAuth2Client() })
}

function buildRawMessage(to: string, subject: string, body: string): string {
  const message = [`To: ${to}`, `Subject: ${subject}`, 'Content-Type: text/plain; charset="UTF-8"', '', body].join(
    '\r\n'
  )
  return Buffer.from(message).toString('base64url')
}

/** Creates a Gmail draft. Refuses (throws) if the recipient is on the opt-out list. */
export async function createDraft(to: string, subject: string, body: string): Promise<DraftResult> {
  if (await isOptedOut(to)) {
    throw new Error(`Cannot create draft: "${to}" is on the opt-out list`)
  }

  const gmail = getGmailClient()
  const res = await gmail.users.drafts.create({
    userId: 'me',
    requestBody: { message: { raw: buildRawMessage(to, subject, body) } },
  })

  const draftId = res.data.id
  const messageId = res.data.message?.id
  if (!draftId || !messageId) throw new Error('Gmail draft creation returned no id')

  return { draftId, messageId }
}

type Header = { name?: string | null; value?: string | null }

function extractHeader(headers: Header[] | undefined, name: string): string | null {
  return headers?.find(h => h.name === name)?.value ?? null
}

/**
 * Sends a previously-created draft. Re-checks the opt-out list against the
 * draft's actual recipient (not just at creation time) — a lead can opt out
 * (reply STOP) in the days between a draft being created and approved for
 * sending. If the recipient can't even be determined, this refuses to send
 * rather than risk skipping the opt-out check entirely.
 */
export async function sendDraft(draftId: string): Promise<string> {
  const gmail = getGmailClient()

  const draft = await gmail.users.drafts.get({ userId: 'me', id: draftId })
  const to = extractHeader(draft.data.message?.payload?.headers ?? undefined, 'To')

  if (!to) {
    throw new Error(`Cannot send draft ${draftId}: could not determine recipient to verify opt-out status`)
  }
  if (await isOptedOut(to)) {
    throw new Error(`Cannot send draft ${draftId}: recipient "${to}" is on the opt-out list`)
  }

  const res = await gmail.users.drafts.send({ userId: 'me', requestBody: { id: draftId } })
  const messageId = res.data.id
  if (!messageId) throw new Error('Gmail send returned no message id')

  return messageId
}

/**
 * Replaces an existing draft's body, keeping its original recipient and
 * subject (fetched from the draft itself — callers only supply the new body).
 * Used by approver.ts's edit path: a human's "edita: [instrução]" regenerates
 * the copy without creating a second, orphaned draft. Re-checks the opt-out
 * list for the same reason sendDraft does — time has passed since the draft
 * was first created, and the recipient could have opted out since.
 */
export async function updateDraft(draftId: string, newBody: string): Promise<void> {
  const gmail = getGmailClient()

  const draft = await gmail.users.drafts.get({ userId: 'me', id: draftId })
  const headers = draft.data.message?.payload?.headers ?? undefined
  const to = extractHeader(headers, 'To')
  const subject = extractHeader(headers, 'Subject') ?? ''

  if (!to) {
    throw new Error(`Cannot update draft ${draftId}: could not determine recipient to verify opt-out status`)
  }
  if (await isOptedOut(to)) {
    throw new Error(`Cannot update draft ${draftId}: recipient "${to}" is on the opt-out list`)
  }

  await gmail.users.drafts.update({
    userId: 'me',
    id: draftId,
    requestBody: { message: { raw: buildRawMessage(to, subject, newBody) } },
  })
}

/**
 * Deletes a Gmail draft. Used after a successful direct send (routes/sales.ts's
 * POST /sales/leads/:id/send) to clean up the draft approve() created earlier
 * (sender.createDraft) for the same lead — left alone, that draft keeps
 * sitting in Gmail with whatever text was drafted at approval time, which can
 * read as "the wrong text was sent" to anyone who opens the stale draft
 * instead of the actual Sent message. Throws like the other Gmail calls above
 * (no internal try/catch) — by the time this runs the real email has already
 * gone out, so the caller must catch and log rather than fail the response
 * over a cleanup step, not treat this as safe to ignore.
 */
export async function deleteDraft(draftId: string): Promise<void> {
  const gmail = getGmailClient()
  await gmail.users.drafts.delete({ userId: 'me', id: draftId })
}

/**
 * Sends an email directly via Gmail's messages.send — no draft involved at
 * all, unlike createDraft/sendDraft/updateDraft above. Used by the HUD's
 * Emails tab "Send" button (routes/sales.ts's POST /sales/leads/:id/send):
 * the body sent is whatever the caller passes — the HUD's textarea content
 * at click time — not necessarily anything currently in email_draft or in
 * any existing Gmail draft for this lead. Re-checks the opt-out list at send
 * time, same reason sendDraft/updateDraft do: time may have passed since the
 * lead was approved.
 */
export async function sendEmailDirect(to: string, subject: string, body: string): Promise<string> {
  if (await isOptedOut(to)) {
    throw new Error(`Cannot send email: "${to}" is on the opt-out list`)
  }

  const gmail = getGmailClient()
  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: buildRawMessage(to, subject, body) },
  })

  const messageId = res.data.id
  if (!messageId) throw new Error('Gmail send returned no message id')

  return messageId
}

export { GMAIL_SCOPES }
