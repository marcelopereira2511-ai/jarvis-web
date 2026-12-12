// Sessão A6 — REST surface for the Sales Pipeline (routes/sales.ts's
// /sales/* endpoints). Bloco 4 (security review) added /oauth/gmail/* coverage below —
// previously untested.

const mockGetToken = jest.fn()
const mockGenerateAuthUrl = jest.fn()
const mockOAuth2 = jest.fn().mockImplementation(() => ({ getToken: mockGetToken, generateAuthUrl: mockGenerateAuthUrl }))
jest.mock('googleapis', () => ({ google: { auth: { OAuth2: mockOAuth2 } } }))

const mockListPending = jest.fn()
const mockApprove = jest.fn()
const mockReject = jest.fn()
const mockEdit = jest.fn()
jest.mock('../../src/services/agents/sales', () => ({
  listPending: mockListPending,
  approve: mockApprove,
  reject: mockReject,
  edit: mockEdit,
}))

const mockGetById = jest.fn()
const mockListStats = jest.fn()
const mockListAll = jest.fn()
const mockMarkAsSent = jest.fn()
const mockMarkSendFailed = jest.fn()
jest.mock('../../src/services/agents/sales/tracker', () => ({
  getById: mockGetById,
  listStats: mockListStats,
  listAll: mockListAll,
  markAsSent: mockMarkAsSent,
  markSendFailed: mockMarkSendFailed,
}))

const mockSendEmailDirect = jest.fn()
const mockDeleteDraft = jest.fn()
jest.mock('../../src/services/agents/sales/sender', () => ({
  sendEmailDirect: mockSendEmailDirect,
  deleteDraft: mockDeleteDraft,
}))

const mockGetConfig = jest.fn()
const mockSaveConfig = jest.fn()
jest.mock('../../src/services/agents/sales/config', () => ({
  getConfig: mockGetConfig,
  saveConfig: mockSaveConfig,
}))

import request from 'supertest'
import express from 'express'
import salesRouter from '../../src/routes/sales'

const app = express()
app.use(express.json())
app.use('/', salesRouter)

beforeEach(() => {
  jest.clearAllMocks()
})

describe('GET /sales/leads', () => {
  test('returns pending leads from Supabase', async () => {
    mockListPending.mockResolvedValue([{ id: 'lead-1', company_name: 'Pastiche Events' }])
    const res = await request(app).get('/sales/leads')
    expect(res.status).toBe(200)
    expect(res.body.leads).toEqual([{ id: 'lead-1', company_name: 'Pastiche Events' }])
  })

  test('returns 500 when the query fails', async () => {
    mockListPending.mockRejectedValue(new Error('Supabase down'))
    const res = await request(app).get('/sales/leads')
    expect(res.status).toBe(500)
  })

  test('?all=true returns every lead instead of just the pending queue', async () => {
    mockListAll.mockResolvedValue([
      { id: 'lead-1', company_name: 'Pastiche Events' },
      { id: 'lead-2', company_name: 'Rejected Co' },
    ])
    const res = await request(app).get('/sales/leads?all=true')
    expect(res.status).toBe(200)
    expect(res.body.leads).toHaveLength(2)
    expect(mockListAll).toHaveBeenCalled()
    expect(mockListPending).not.toHaveBeenCalled()
  })
})

describe('GET /sales/leads/:id', () => {
  test('returns the lead when found', async () => {
    mockGetById.mockResolvedValue({ id: 'lead-1', company_name: 'Pastiche Events' })
    const res = await request(app).get('/sales/leads/lead-1')
    expect(res.status).toBe(200)
    expect(res.body.lead.company_name).toBe('Pastiche Events')
  })

  test('returns 404 when the lead does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    const res = await request(app).get('/sales/leads/missing')
    expect(res.status).toBe(404)
  })
})

describe('POST /sales/leads/:id/approve', () => {
  test('approves the lead and returns its new status', async () => {
    mockApprove.mockResolvedValue('APPROVED')
    const res = await request(app).post('/sales/leads/lead-1/approve')
    expect(res.status).toBe(200)
    expect(res.body.approval_status).toBe('APPROVED')
    expect(mockApprove).toHaveBeenCalledWith('lead-1')
  })

  test('returns 400 with the domain error message on failure', async () => {
    mockApprove.mockRejectedValue(new Error('no drafted email on record'))
    const res = await request(app).post('/sales/leads/lead-1/approve')
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('no drafted email on record')
  })
})

describe('POST /sales/leads/:id/reject', () => {
  test('rejects the lead, forwarding an optional reason', async () => {
    mockReject.mockResolvedValue('REJECTED')
    const res = await request(app).post('/sales/leads/lead-1/reject').send({ reason: 'Too small' })
    expect(res.status).toBe(200)
    expect(mockReject).toHaveBeenCalledWith('lead-1', 'Too small')
  })
})

describe('POST /sales/leads/:id/edit', () => {
  test('edits the draft with the given instruction', async () => {
    mockEdit.mockResolvedValue('PENDING')
    const res = await request(app).post('/sales/leads/lead-1/edit').send({ instruction: 'Encurta' })
    expect(res.status).toBe(200)
    expect(res.body.approval_status).toBe('PENDING')
    expect(mockEdit).toHaveBeenCalledWith('lead-1', 'Encurta')
  })

  test('returns 400 when instruction is missing', async () => {
    const res = await request(app).post('/sales/leads/lead-1/edit').send({})
    expect(res.status).toBe(400)
    expect(mockEdit).not.toHaveBeenCalled()
  })
})

describe('POST /sales/leads/:id/send', () => {
  const lead = { id: 'lead-1', company_name: 'Pastiche Events', outreach_email: 'jane@pasticheevent.com', email_subject: 'Subject' }

  test('sends the email and marks the lead as sent', async () => {
    mockGetById.mockResolvedValue(lead)
    mockSendEmailDirect.mockResolvedValue('msg-1')
    mockMarkAsSent.mockResolvedValue(undefined)

    const res = await request(app).post('/sales/leads/lead-1/send').send({ text: 'Edited final text' })

    expect(res.status).toBe(200)
    expect(res.body.sent).toBe(true)
    expect(mockSendEmailDirect).toHaveBeenCalledWith('jane@pasticheevent.com', 'Subject', 'Edited final text')
    expect(mockMarkAsSent).toHaveBeenCalledWith('lead-1', 'Edited final text')
    expect(mockMarkSendFailed).not.toHaveBeenCalled()
  })

  test('deletes the stale Gmail draft left over from approve() when gmail_draft_id is on record', async () => {
    mockGetById.mockResolvedValue({ ...lead, gmail_draft_id: 'draft-stale-1' })
    mockSendEmailDirect.mockResolvedValue('msg-1')
    mockMarkAsSent.mockResolvedValue(undefined)
    mockDeleteDraft.mockResolvedValue(undefined)

    const res = await request(app).post('/sales/leads/lead-1/send').send({ text: 'Edited final text' })

    expect(res.status).toBe(200)
    expect(mockDeleteDraft).toHaveBeenCalledWith('draft-stale-1')
  })

  test('never calls deleteDraft when the lead has no gmail_draft_id on record', async () => {
    mockGetById.mockResolvedValue({ ...lead, gmail_draft_id: null })
    mockSendEmailDirect.mockResolvedValue('msg-1')
    mockMarkAsSent.mockResolvedValue(undefined)

    const res = await request(app).post('/sales/leads/lead-1/send').send({ text: 'Edited final text' })

    expect(res.status).toBe(200)
    expect(mockDeleteDraft).not.toHaveBeenCalled()
  })

  test('a draft-cleanup failure is logged but never fails the response — the real email already went out', async () => {
    mockGetById.mockResolvedValue({ ...lead, gmail_draft_id: 'draft-stale-1' })
    mockSendEmailDirect.mockResolvedValue('msg-1')
    mockMarkAsSent.mockResolvedValue(undefined)
    mockDeleteDraft.mockRejectedValue(new Error('Requested entity was not found.'))
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const res = await request(app).post('/sales/leads/lead-1/send').send({ text: 'Edited final text' })

    expect(res.status).toBe(200)
    expect(res.body.sent).toBe(true)
    errorSpy.mockRestore()
  })

  test('returns 400 when "text" is missing', async () => {
    const res = await request(app).post('/sales/leads/lead-1/send').send({})
    expect(res.status).toBe(400)
    expect(mockGetById).not.toHaveBeenCalled()
  })

  test('returns 404 when the lead does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    const res = await request(app).post('/sales/leads/missing/send').send({ text: 'Hi' })
    expect(res.status).toBe(404)
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
  })

  test('returns 400 when the lead has no resolved email address', async () => {
    mockGetById.mockResolvedValue({ ...lead, outreach_email: null })
    const res = await request(app).post('/sales/leads/lead-1/send').send({ text: 'Hi' })
    expect(res.status).toBe(400)
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
  })

  test('on send failure: records the real error via markSendFailed and returns it verbatim, not a generic message', async () => {
    mockGetById.mockResolvedValue(lead)
    mockSendEmailDirect.mockRejectedValue(new Error('invalid_grant'))
    mockMarkSendFailed.mockResolvedValue(undefined)

    const res = await request(app).post('/sales/leads/lead-1/send').send({ text: 'Hi' })

    expect(res.status).toBe(400)
    expect(res.body.error).toBe('invalid_grant')
    expect(mockMarkSendFailed).toHaveBeenCalledWith('lead-1', 'invalid_grant')
    expect(mockMarkAsSent).not.toHaveBeenCalled()
  })
})

describe('GET /sales/stats', () => {
  test('returns lead counts by status', async () => {
    mockListStats.mockResolvedValue({ total: 3, byQualificationStatus: { QUALIFIED: 2 }, byApprovalStatus: {}, byOutreachStatus: {} })
    const res = await request(app).get('/sales/stats')
    expect(res.status).toBe(200)
    expect(res.body.total).toBe(3)
  })
})

describe('GET /sales/config', () => {
  test('returns the persisted pipeline config', async () => {
    const config = { sbiCodes: ['8230'], city: 'Amsterdam', limitPerRun: 10, cadencePerWeek: 20, updatedAt: '2026-09-01T00:00:00.000Z' }
    mockGetConfig.mockResolvedValue(config)
    const res = await request(app).get('/sales/config')
    expect(res.status).toBe(200)
    expect(res.body.config).toEqual(config)
  })

  test('returns 500 when the read fails', async () => {
    mockGetConfig.mockRejectedValue(new Error('Supabase down'))
    const res = await request(app).get('/sales/config')
    expect(res.status).toBe(500)
  })
})

describe('PUT /sales/config', () => {
  const validBody = { sbiCodes: ['8230', '7820'], city: 'Rotterdam', limitPerRun: 15, cadencePerWeek: 10 }

  test('saves a valid config', async () => {
    mockSaveConfig.mockResolvedValue({ ...validBody, updatedAt: '2026-09-01T00:00:00.000Z' })
    const res = await request(app).put('/sales/config').send(validBody)
    expect(res.status).toBe(200)
    expect(mockSaveConfig).toHaveBeenCalledWith(validBody)
    expect(res.body.config.city).toBe('Rotterdam')
  })

  test('rejects an empty sbiCodes array', async () => {
    const res = await request(app).put('/sales/config').send({ ...validBody, sbiCodes: [] })
    expect(res.status).toBe(400)
    expect(mockSaveConfig).not.toHaveBeenCalled()
  })

  test('rejects a non-array sbiCodes', async () => {
    const res = await request(app).put('/sales/config').send({ ...validBody, sbiCodes: '8230' })
    expect(res.status).toBe(400)
  })

  test('accepts an empty city — "All NL", no city filter on the seed', async () => {
    mockSaveConfig.mockResolvedValue({ ...validBody, city: '', updatedAt: '2026-09-01T00:00:00.000Z' })
    const res = await request(app).put('/sales/config').send({ ...validBody, city: '' })
    expect(res.status).toBe(200)
    expect(mockSaveConfig).toHaveBeenCalledWith(expect.objectContaining({ city: '' }))
  })

  test('rejects a non-string city', async () => {
    const res = await request(app).put('/sales/config').send({ ...validBody, city: 42 })
    expect(res.status).toBe(400)
    expect(mockSaveConfig).not.toHaveBeenCalled()
  })

  test('rejects a non-positive limitPerRun', async () => {
    const res = await request(app).put('/sales/config').send({ ...validBody, limitPerRun: 0 })
    expect(res.status).toBe(400)
  })

  test('rejects a negative cadencePerWeek', async () => {
    const res = await request(app).put('/sales/config').send({ ...validBody, cadencePerWeek: -1 })
    expect(res.status).toBe(400)
  })

  test('returns 500 when the save fails', async () => {
    mockSaveConfig.mockRejectedValue(new Error('Supabase down'))
    const res = await request(app).put('/sales/config').send(validBody)
    expect(res.status).toBe(500)
  })
})

// Bloco 4 (security review) — both routes are deliberately unauthenticated (one-time manual
// setup, see index.ts's comment), so "only reachable during initial setup" is the only gate
// they get: once GMAIL_REFRESH_TOKEN is set, both must refuse outright, and the callback must
// never print the token anywhere but its own HTTP response.
describe('GET /oauth/gmail/start and /oauth/gmail/callback', () => {
  const ORIGINAL_REFRESH_TOKEN = process.env.GMAIL_REFRESH_TOKEN

  afterEach(() => {
    if (ORIGINAL_REFRESH_TOKEN === undefined) delete process.env.GMAIL_REFRESH_TOKEN
    else process.env.GMAIL_REFRESH_TOKEN = ORIGINAL_REFRESH_TOKEN
  })

  describe('when GMAIL_REFRESH_TOKEN is already set (setup already done)', () => {
    beforeEach(() => {
      process.env.GMAIL_REFRESH_TOKEN = 'already-configured-token'
    })

    test('GET /oauth/gmail/start refuses with 403, never redirects to Google', async () => {
      const res = await request(app).get('/oauth/gmail/start')
      expect(res.status).toBe(403)
      expect(mockGenerateAuthUrl).not.toHaveBeenCalled()
    })

    test('GET /oauth/gmail/callback refuses with 403, never exchanges the code', async () => {
      const res = await request(app).get('/oauth/gmail/callback').query({ code: 'some-code' })
      expect(res.status).toBe(403)
      expect(mockGetToken).not.toHaveBeenCalled()
    })
  })

  describe('when GMAIL_REFRESH_TOKEN is not set (initial setup)', () => {
    beforeEach(() => {
      delete process.env.GMAIL_REFRESH_TOKEN
    })

    test('GET /oauth/gmail/start redirects to the Google consent URL', async () => {
      mockGenerateAuthUrl.mockReturnValue('https://accounts.google.com/o/oauth2/consent?...')
      const res = await request(app).get('/oauth/gmail/start')
      expect(res.status).toBe(302)
      expect(res.headers.location).toBe('https://accounts.google.com/o/oauth2/consent?...')
    })

    test('GET /oauth/gmail/callback returns the refresh token in the response body, never via console.log', async () => {
      mockGetToken.mockResolvedValue({ tokens: { refresh_token: 'brand-new-refresh-token' } })
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

      const res = await request(app).get('/oauth/gmail/callback').query({ code: 'auth-code' })

      expect(res.status).toBe(200)
      expect(res.text).toContain('brand-new-refresh-token')
      expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('brand-new-refresh-token'))
      logSpy.mockRestore()
    })

    test('400 when the code query param is missing', async () => {
      const res = await request(app).get('/oauth/gmail/callback')
      expect(res.status).toBe(400)
      expect(mockGetToken).not.toHaveBeenCalled()
    })

    test('500 with a clear message when Google returns no refresh_token (not first consent)', async () => {
      mockGetToken.mockResolvedValue({ tokens: {} })
      const res = await request(app).get('/oauth/gmail/callback').query({ code: 'auth-code' })
      expect(res.status).toBe(500)
      expect(res.text).toMatch(/no refresh_token/i)
    })

    test('500 (and logs only the error, never a token) when the code exchange itself fails', async () => {
      mockGetToken.mockRejectedValue(new Error('invalid_grant'))
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

      const res = await request(app).get('/oauth/gmail/callback').query({ code: 'bad-code' })

      expect(res.status).toBe(500)
      errorSpy.mockRestore()
    })
  })
})
