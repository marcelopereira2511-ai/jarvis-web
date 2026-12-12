import { Router, Request, Response } from 'express'
import { google } from 'googleapis'
import * as sales from '../services/agents/sales'
import { getById, listAll, listStats, markAsSent, markSendFailed } from '../services/agents/sales/tracker'
import { sendEmailDirect, deleteDraft } from '../services/agents/sales/sender'
import { getConfig, saveConfig, type SalesConfigInput } from '../services/agents/sales/config'

const router = Router()

// gmail.compose covers create/read/update/delete of drafts and sending mail —
// kept in sync with sender.ts's GMAIL_SCOPES (duplicated here to avoid importing
// sender.ts, which throws at module scope if GMAIL_REFRESH_TOKEN isn't set yet —
// exactly the state this route exists to fix).
const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.compose']

function getOAuth2Client() {
  const clientId = process.env.GMAIL_CLIENT_ID
  const clientSecret = process.env.GMAIL_CLIENT_SECRET
  const redirectUri = process.env.GMAIL_REDIRECT_URI
  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error('Gmail OAuth not configured (GMAIL_CLIENT_ID/GMAIL_CLIENT_SECRET/GMAIL_REDIRECT_URI)')
  }
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri)
}

// Both routes below are one-time manual setup only. Bloco 4 (security review) flagged two
// issues, both fixed here: (1) the callback printed the refresh token to the server console —
// anyone with log access (log aggregation, screen share, `pm2 logs`, ...) could read it, not
// just the person who just completed the Google consent screen in their own browser; (2) the
// routes stayed reachable and unauthenticated forever, not just during initial setup ('/oauth/
// gmail/*' is deliberately unauthenticated — see index.ts — so this is the only gate they get).
// Fix: once GMAIL_REFRESH_TOKEN is already set, both routes refuse outright, and the token is
// only ever shown in the callback's own HTTP response — never logged.
function setupAlreadyDone(res: Response): boolean {
  if (!process.env.GMAIL_REFRESH_TOKEN) return false
  res
    .status(403)
    .send('Gmail OAuth is already configured (GMAIL_REFRESH_TOKEN is set). Unset it and restart the server to redo setup.')
  return true
}

// Visit this URL in a browser (with the backend running) to start the Gmail OAuth consent
// flow. prompt: 'consent' forces the consent screen every time — without it, Google only
// returns a refresh_token on a user's very first authorization, silently omitting it on any
// repeat.
router.get('/oauth/gmail/start', (req: Request, res: Response) => {
  if (setupAlreadyDone(res)) return
  try {
    const client = getOAuth2Client()
    const url = client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: GMAIL_SCOPES,
    })
    res.redirect(url)
  } catch (err) {
    res.status(503).send(err instanceof Error ? err.message : 'Gmail OAuth not configured')
  }
})

router.get('/oauth/gmail/callback', async (req: Request, res: Response) => {
  if (setupAlreadyDone(res)) return
  const code = req.query.code
  if (typeof code !== 'string') {
    res.status(400).send('Missing authorization code')
    return
  }

  try {
    const client = getOAuth2Client()
    const { tokens } = await client.getToken(code)

    if (!tokens.refresh_token) {
      res
        .status(500)
        .send(
          'No refresh_token returned. Google only issues one on first consent — remove app access at ' +
            'https://myaccount.google.com/permissions and visit /oauth/gmail/start again.'
        )
      return
    }

    // Shown only here, in the response to whoever just completed the consent screen — never
    // logged (see setupAlreadyDone's comment above for why that matters).
    res.send(
      `OAuth completo. Copia este valor para GMAIL_REFRESH_TOKEN no .env (não aparece em nenhum log):\n\n${tokens.refresh_token}`
    )
  } catch (err) {
    console.error('[Sales] Gmail OAuth callback error:', err)
    res.status(500).send('OAuth exchange failed — check server logs.')
  }
})

// ─── Sales Pipeline (Agent 2) — Sessão A6 ─────────────────────────────────
// Read/decision surface for the pipeline runSalesPipeline() populates.
// Protected by ipBlockGuard/jwtGuard/rateLimiter, registered on the '/sales'
// prefix in index.ts (unlike the OAuth setup routes above, which are
// deliberately unauthenticated one-time local setup).

// ?all=true → every lead (Agent Dashboard's Pipeline tab, filtered client-side);
// default → only the "needs a human decision now" queue (RightPanel's card).
router.get('/sales/leads', async (req: Request, res: Response) => {
  try {
    const leads = req.query.all === 'true' ? await listAll() : await sales.listPending()
    res.json({ leads })
  } catch (err) {
    console.error('[Sales] GET /sales/leads failed:', err)
    res.status(500).json({ error: 'Failed to list leads' })
  }
})

router.get('/sales/leads/:id', async (req: Request, res: Response) => {
  const id = req.params.id as string
  try {
    const lead = await getById(id)
    if (!lead) {
      res.status(404).json({ error: `No lead found with id "${id}"` })
      return
    }
    res.json({ lead })
  } catch (err) {
    console.error('[Sales] GET /sales/leads/:id failed:', err)
    res.status(500).json({ error: 'Failed to read lead' })
  }
})

router.post('/sales/leads/:id/approve', async (req: Request, res: Response) => {
  try {
    const status = await sales.approve(req.params.id as string)
    res.json({ approval_status: status })
  } catch (err) {
    console.error('[Sales] POST /sales/leads/:id/approve failed:', err)
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to approve lead' })
  }
})

router.post('/sales/leads/:id/reject', async (req: Request, res: Response) => {
  const { reason } = req.body as { reason?: string }
  try {
    const status = await sales.reject(req.params.id as string, reason)
    res.json({ approval_status: status })
  } catch (err) {
    console.error('[Sales] POST /sales/leads/:id/reject failed:', err)
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reject lead' })
  }
})

router.post('/sales/leads/:id/edit', async (req: Request, res: Response) => {
  const { instruction } = req.body as { instruction?: string }
  if (!instruction?.trim()) {
    res.status(400).json({ error: 'Missing "instruction" in request body' })
    return
  }
  try {
    const status = await sales.edit(req.params.id as string, instruction)
    res.json({ approval_status: status })
  } catch (err) {
    console.error('[Sales] POST /sales/leads/:id/edit failed:', err)
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to edit lead' })
  }
})

// Emails tab (Agent Dashboard) "Send"/"Retry" — direct Gmail send, no draft
// involved. Text comes from the request body (the HUD's textarea at click
// time), not from email_draft or any Gmail draft — see sender.sendEmailDirect.
router.post('/sales/leads/:id/send', async (req: Request, res: Response) => {
  const { text } = req.body as { text?: string }
  if (!text?.trim()) {
    res.status(400).json({ error: 'Missing "text" in request body' })
    return
  }

  const id = req.params.id as string
  let lead
  try {
    lead = await getById(id)
  } catch (err) {
    console.error('[Sales] POST /sales/leads/:id/send failed to read lead:', err)
    res.status(500).json({ error: 'Failed to read lead' })
    return
  }
  if (!lead) {
    res.status(404).json({ error: `No lead found with id "${id}"` })
    return
  }
  if (!lead.outreach_email) {
    res.status(400).json({ error: `Lead "${lead.company_name}" has no resolved email address` })
    return
  }

  try {
    await sendEmailDirect(lead.outreach_email, lead.email_subject ?? '', text)
    await markAsSent(id, text)
    // Clean up the stale Gmail draft approve() created earlier for this lead
    // (still holding whatever text was drafted at approval time) — left in
    // place, it sits alongside the real Sent message and can read as "the
    // wrong text was sent" to anyone who opens the draft by mistake. The real
    // email has already gone out at this point, so a cleanup failure here is
    // logged, never returned as an error to the caller.
    if (lead.gmail_draft_id) {
      try {
        await deleteDraft(lead.gmail_draft_id)
      } catch (draftErr) {
        console.error(`[Sales] Failed to delete stale Gmail draft for lead "${id}" after direct send:`, draftErr)
      }
    }
    res.json({ sent: true })
  } catch (err) {
    // The real error (e.g. "invalid_grant", a network timeout message) — not
    // a generic "Send failed" — so the HUD can show the Marcelo the actual
    // cause without him needing to check server logs.
    const message = err instanceof Error ? err.message : 'Failed to send email'
    try {
      await markSendFailed(id, message)
    } catch (markErr) {
      console.error(`[Sales] Failed to record send failure for lead "${id}":`, markErr)
    }
    console.error(`[Sales] POST /sales/leads/:id/send failed for "${lead.company_name}":`, message)
    res.status(400).json({ error: message })
  }
})

router.get('/sales/stats', async (_req: Request, res: Response) => {
  try {
    const stats = await listStats()
    res.json(stats)
  } catch (err) {
    console.error('[Sales] GET /sales/stats failed:', err)
    res.status(500).json({ error: 'Failed to compute lead stats' })
  }
})

// Agent Dashboard's Tab 4 (Configurações) — pipeline seed parameters, read by
// runSalesPipeline() itself when called with no explicit seeds (see
// agents/sales/index.ts's loadSeedsFromConfig).
router.get('/sales/config', async (_req: Request, res: Response) => {
  try {
    const config = await getConfig()
    res.json({ config })
  } catch (err) {
    console.error('[Sales] GET /sales/config failed:', err)
    res.status(500).json({ error: 'Failed to read pipeline config' })
  }
})

router.put('/sales/config', async (req: Request, res: Response) => {
  const { sbiCodes, city, limitPerRun, cadencePerWeek } = req.body as Partial<SalesConfigInput>

  if (!Array.isArray(sbiCodes) || sbiCodes.length === 0 || sbiCodes.some(c => typeof c !== 'string')) {
    res.status(400).json({ error: '"sbiCodes" must be a non-empty array of strings' })
    return
  }
  // Empty is valid — "All NL" (no city filter, see seeder.ts's
  // buildRequestUrl) — only a non-string value is rejected.
  if (typeof city !== 'string') {
    res.status(400).json({ error: '"city" must be a string' })
    return
  }
  if (typeof limitPerRun !== 'number' || limitPerRun <= 0) {
    res.status(400).json({ error: '"limitPerRun" must be a positive number' })
    return
  }
  if (typeof cadencePerWeek !== 'number' || cadencePerWeek < 0) {
    res.status(400).json({ error: '"cadencePerWeek" must be a non-negative number' })
    return
  }

  try {
    const config = await saveConfig({ sbiCodes, city, limitPerRun, cadencePerWeek })
    res.json({ config })
  } catch (err) {
    console.error('[Sales] PUT /sales/config failed:', err)
    res.status(500).json({ error: 'Failed to save pipeline config' })
  }
})

export default router
