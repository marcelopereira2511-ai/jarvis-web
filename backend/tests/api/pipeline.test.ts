// Portão 1, etapa 1a — read surface of the unified /pipeline API (routes/pipeline/*). Services
// are mocked; this file covers routing, input validation and the error envelope.

const mockListLeads = jest.fn()
const mockGetLeadDetail = jest.fn()
jest.mock('../../src/services/agents/pipeline/leadsQuery', () => ({
  listLeads: mockListLeads,
  getLeadDetail: mockGetLeadDetail,
}))

const mockGetStats = jest.fn()
jest.mock('../../src/services/agents/pipeline/stats', () => ({ getStats: mockGetStats }))

const mockPromoteOutbound = jest.fn()
const mockPromoteInbound = jest.fn()
jest.mock('../../src/services/agents/pipeline/promote', () => ({
  promoteOutbound: mockPromoteOutbound,
  promoteInbound: mockPromoteInbound,
}))

const mockApproveOutbound = jest.fn()
const mockEditOutbound = jest.fn()
const mockRejectOutbound = jest.fn()
const mockSendOutbound = jest.fn()
jest.mock('../../src/services/agents/pipeline/outboundActions', () => ({
  approveOutbound: mockApproveOutbound,
  editOutbound: mockEditOutbound,
  rejectOutbound: mockRejectOutbound,
  sendOutbound: mockSendOutbound,
}))

const mockApproveInbound = jest.fn()
const mockEditInbound = jest.fn()
const mockMarkSubmitted = jest.fn()
const mockRejectInbound = jest.fn()
jest.mock('../../src/services/agents/pipeline/inboundActions', () => ({
  approveInbound: mockApproveInbound,
  editInbound: mockEditInbound,
  markSubmitted: mockMarkSubmitted,
  rejectInbound: mockRejectInbound,
}))

const mockGenerateOutbound = jest.fn()
const mockGenerateInbound = jest.fn()
jest.mock('../../src/services/agents/pipeline/generate', () => ({
  generateOutbound: mockGenerateOutbound,
  generateInbound: mockGenerateInbound,
}))

const mockStartRun = jest.fn()
const mockListRuns = jest.fn()
const mockGetRun = jest.fn()
const mockRequestCancel = jest.fn()
jest.mock('../../src/services/agents/pipeline/runs', () => ({
  startRun: mockStartRun,
  listRuns: mockListRuns,
  getRun: mockGetRun,
  requestCancel: mockRequestCancel,
}))

// Bloco 3 — routes/pipeline/runs.ts merges computeRunCost's result into summary.cost. Mocked
// here (never real) so these route tests never attempt a real jarvis_usage query — tests/setup.ts's
// SUPABASE_URL is a fake host, and without this mock every GET /pipeline/runs[/:id] test would
// otherwise make a real (failing, slow) network attempt via the unmocked cost.ts.
const mockComputeRunCost = jest.fn()
jest.mock('../../src/services/agents/pipeline/cost', () => ({ computeRunCost: mockComputeRunCost }))

const mockListDocuments = jest.fn()
const mockListVersions = jest.fn()
const mockSaveDocument = jest.fn()
jest.mock('../../src/services/agents/profileDocuments', () => ({
  PROFILE_DOCUMENT_TYPES: ['cv', 'profile_md', 'target_roles', 'pivot_narrative', 'offer_preferences', 'icp'],
  listDocuments: mockListDocuments,
  listVersions: mockListVersions,
  saveDocument: mockSaveDocument,
}))

import request from 'supertest'
import express from 'express'
import pipelineRouter from '../../src/routes/pipeline'
import { PipelineError } from '../../src/services/agents/pipeline/errors'

const app = express()
app.use(express.json())
app.use('/pipeline', pipelineRouter)

const ID = '11111111-1111-4111-8111-111111111111'

beforeEach(() => {
  jest.clearAllMocks()
})

describe('GET /pipeline/leads', () => {
  test('applies defaults: page 1, 50 per page, newest first', async () => {
    mockListLeads.mockResolvedValue({ leads: [], page: 1, page_size: 50, total: 0 })

    const res = await request(app).get('/pipeline/leads')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ leads: [], page: 1, page_size: 50, total: 0 })
    expect(mockListLeads).toHaveBeenCalledWith({ page: 1, page_size: 50, sort: 'created_at', order: 'desc' })
  })

  test('parses and passes every filter', async () => {
    mockListLeads.mockResolvedValue({ leads: [], page: 2, page_size: 10, total: 0 })

    await request(app).get('/pipeline/leads').query({
      kind: 'inbound',
      source_type: 'inbound_remotive',
      opportunity_type: 'inbound_employment',
      normalized_status: 'PENDING',
      match_status: 'REVIEW',
      approval_status: 'PENDING',
      decision: 'REVIEW',
      queue: 'review',
      page: '2',
      page_size: '10',
      sort: 'match_score',
      order: 'asc',
    })

    expect(mockListLeads).toHaveBeenCalledWith({
      kind: 'inbound',
      source_type: 'inbound_remotive',
      opportunity_type: 'inbound_employment',
      normalized_status: 'PENDING',
      match_status: 'REVIEW',
      approval_status: 'PENDING',
      decision: 'REVIEW',
      queue: 'review',
      page: 2,
      page_size: 10,
      sort: 'match_score',
      order: 'asc',
    })
  })

  test.each([
    ['an unknown parameter', { stauts: 'PENDING' }],
    ['an unknown kind', { kind: 'sideways' }],
    ['an unknown queue', { queue: 'later' }],
    ['page_size over 100', { page_size: '101' }],
    ['page 0', { page: '0' }],
    ['a malformed source_type', { source_type: 'drop table' }],
  ])('400 INVALID_INPUT for %s, without calling the service', async (_label, query) => {
    const res = await request(app).get('/pipeline/leads').query(query)
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('INVALID_INPUT')
    expect(res.body.details.issues.length).toBeGreaterThan(0)
    expect(mockListLeads).not.toHaveBeenCalled()
  })

  test('an unexpected failure is 500 INTERNAL, logged by message only', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockListLeads.mockRejectedValue(new Error('relation does not exist'))

    const res = await request(app).get('/pipeline/leads')

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'GET /pipeline/leads failed', code: 'INTERNAL' })
    expect(errorSpy).toHaveBeenCalledWith('[Pipeline] GET /pipeline/leads failed:', 'relation does not exist')
    errorSpy.mockRestore()
  })
})

describe('GET /pipeline/leads/:kind/:id', () => {
  test('returns the detail', async () => {
    mockGetLeadDetail.mockResolvedValue({ ref: { kind: 'outbound', id: ID }, allowed_actions: ['approve'] })

    const res = await request(app).get(`/pipeline/leads/outbound/${ID}`)

    expect(res.status).toBe(200)
    expect(res.body.lead.allowed_actions).toEqual(['approve'])
    expect(mockGetLeadDetail).toHaveBeenCalledWith('outbound', ID)
  })

  test('maps a PipelineError to its status and code', async () => {
    mockGetLeadDetail.mockRejectedValue(new PipelineError(404, 'NOT_FOUND', `No inbound opportunity found with id "${ID}"`))

    const res = await request(app).get(`/pipeline/leads/inbound/${ID}`)

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: `No inbound opportunity found with id "${ID}"`, code: 'NOT_FOUND' })
  })

  test.each([
    ['an unknown kind', `/pipeline/leads/sales/${ID}`],
    ['a non-uuid id', '/pipeline/leads/outbound/lead-1'],
  ])('400 for %s', async (_label, path) => {
    const res = await request(app).get(path)
    expect(res.status).toBe(400)
    expect(mockGetLeadDetail).not.toHaveBeenCalled()
  })
})

describe('POST /pipeline/leads/:kind/:id/promote', () => {
  test('outbound: calls promoteOutbound with the actor email from res.locals', async () => {
    mockPromoteOutbound.mockResolvedValue({ qualification_status: 'QUALIFIED', qualification_priority: 'MEDIUM', approval_status: 'PENDING', low_score_warning: false })

    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/promote`).send({})

    expect(res.status).toBe(200)
    expect(res.body.qualification_status).toBe('QUALIFIED')
    expect(mockPromoteOutbound).toHaveBeenCalledWith(ID, { actorEmail: null })
    expect(mockPromoteInbound).not.toHaveBeenCalled()
  })

  test('inbound: forwards opportunity_type', async () => {
    mockPromoteInbound.mockResolvedValue({ rescored: false, match_status: 'MATCH', match_priority: 'HIGH' })

    const res = await request(app).post(`/pipeline/leads/inbound/${ID}/promote`).send({ opportunity_type: 'inbound_employment' })

    expect(res.status).toBe(200)
    expect(mockPromoteInbound).toHaveBeenCalledWith(ID, { opportunityType: 'inbound_employment', actorEmail: null })
  })

  test('a re-score landing REJECTED is still 200', async () => {
    mockPromoteInbound.mockResolvedValue({ rescored: true, outcome: 'REJECTED' })
    const res = await request(app).post(`/pipeline/leads/inbound/${ID}/promote`).send({ opportunity_type: 'inbound_freelance' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ rescored: true, outcome: 'REJECTED' })
  })

  test('maps PipelineError statuses (409 NOT_IN_REVIEW, 409 REQUIRES_REPROCESS, 400 OPPORTUNITY_TYPE_REQUIRED)', async () => {
    mockPromoteOutbound.mockRejectedValue(new PipelineError(409, 'REQUIRES_REPROCESS', 'has an unconfirmed website'))
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/promote`).send({})
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('REQUIRES_REPROCESS')
  })

  test('400 for an unknown opportunity_type value, without calling the service', async () => {
    const res = await request(app).post(`/pipeline/leads/inbound/${ID}/promote`).send({ opportunity_type: 'outbound_pitch' })
    expect(res.status).toBe(400)
    expect(mockPromoteInbound).not.toHaveBeenCalled()
  })
})

describe('POST /pipeline/leads/:kind/:id/approve', () => {
  test('dispatches by kind and returns the service result', async () => {
    mockApproveOutbound.mockResolvedValue({ approval_status: 'APPROVED', gmail_draft_created: false, idempotent: false })
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/approve`)
    expect(res.status).toBe(200)
    expect(mockApproveOutbound).toHaveBeenCalledWith(ID, { actorEmail: null })
    expect(mockApproveInbound).not.toHaveBeenCalled()
  })

  test('maps a PipelineError (e.g. 409 NOT_ELIGIBLE)', async () => {
    mockApproveInbound.mockRejectedValue(new PipelineError(409, 'NOT_ELIGIBLE', 'not eligible'))
    const res = await request(app).post(`/pipeline/leads/inbound/${ID}/approve`)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('NOT_ELIGIBLE')
  })
})

describe('POST /pipeline/leads/:kind/:id/reject', () => {
  test('forwards an optional reason', async () => {
    mockRejectOutbound.mockResolvedValue({ approval_status: 'REJECTED' })
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/reject`).send({ reason: 'Budget too low' })
    expect(res.status).toBe(200)
    expect(mockRejectOutbound).toHaveBeenCalledWith(ID, { reason: 'Budget too low', actorEmail: null })
  })

  test('reason is optional', async () => {
    mockRejectInbound.mockResolvedValue({ approval_status: 'REJECTED' })
    await request(app).post(`/pipeline/leads/inbound/${ID}/reject`).send({})
    expect(mockRejectInbound).toHaveBeenCalledWith(ID, { reason: undefined, actorEmail: null })
  })
})

describe('POST /pipeline/leads/:kind/:id/edit', () => {
  test('requires a non-empty instruction', async () => {
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/edit`).send({})
    expect(res.status).toBe(400)
    expect(mockEditOutbound).not.toHaveBeenCalled()
  })

  test('dispatches by kind', async () => {
    mockEditInbound.mockResolvedValue({ approval_status: 'PENDING', draft: 'New text' })
    const res = await request(app).post(`/pipeline/leads/inbound/${ID}/edit`).send({ instruction: 'shorten it' })
    expect(res.status).toBe(200)
    expect(mockEditInbound).toHaveBeenCalledWith(ID, { instruction: 'shorten it', actorEmail: null })
  })
})

describe('POST /pipeline/leads/:kind/:id/generate', () => {
  test('outbound: dispatches with no body required', async () => {
    mockGenerateOutbound.mockResolvedValue({ draft: { subject: 'x', body: 'y' }, cost_usd: null, cost_note: 'n/a' })
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/generate`).send({})
    expect(res.status).toBe(200)
    expect(mockGenerateOutbound).toHaveBeenCalledWith(ID, { actorEmail: null })
  })

  test('inbound: forwards regenerate and instruction', async () => {
    mockGenerateInbound.mockResolvedValue({ proposal_draft: 'x', cost_usd: null, cost_note: 'n/a' })
    const res = await request(app)
      .post(`/pipeline/leads/inbound/${ID}/generate`)
      .send({ regenerate: true, instruction: 'emphasize automation' })
    expect(res.status).toBe(200)
    expect(mockGenerateInbound).toHaveBeenCalledWith(ID, { regenerate: true, instruction: 'emphasize automation', actorEmail: null })
  })

  test('maps 409 DRAFT_EXISTS', async () => {
    mockGenerateOutbound.mockRejectedValue(new PipelineError(409, 'DRAFT_EXISTS', 'already has a drafted email'))
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/generate`).send({})
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('DRAFT_EXISTS')
  })
})

describe('POST /pipeline/leads/:kind/:id/mark-submitted', () => {
  test('409 ACTION_NOT_ALLOWED for an outbound lead, without calling the service', async () => {
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/mark-submitted`).send({})
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('ACTION_NOT_ALLOWED')
    expect(mockMarkSubmitted).not.toHaveBeenCalled()
  })

  test('inbound forwards submitted_at and note', async () => {
    mockMarkSubmitted.mockResolvedValue({ submission_status: 'SUBMITTED', submitted_at: '2026-09-01T10:00:00.000Z', idempotent: false })
    const res = await request(app)
      .post(`/pipeline/leads/inbound/${ID}/mark-submitted`)
      .send({ submitted_at: '2026-09-01T10:00:00.000Z', note: 'Applied via careers page' })
    expect(res.status).toBe(200)
    expect(mockMarkSubmitted).toHaveBeenCalledWith(ID, { submittedAt: '2026-09-01T10:00:00.000Z', note: 'Applied via careers page', actorEmail: null })
  })

  test('400 for a malformed submitted_at', async () => {
    const res = await request(app).post(`/pipeline/leads/inbound/${ID}/mark-submitted`).send({ submitted_at: 'not-a-date' })
    expect(res.status).toBe(400)
    expect(mockMarkSubmitted).not.toHaveBeenCalled()
  })
})

describe('POST /pipeline/leads/:kind/:id/send', () => {
  test('409 ACTION_NOT_ALLOWED for an inbound opportunity, without calling the service', async () => {
    const res = await request(app).post(`/pipeline/leads/inbound/${ID}/send`).send({ text: 'x', confirm_to: 'a@b.nl' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('ACTION_NOT_ALLOWED')
    expect(mockSendOutbound).not.toHaveBeenCalled()
  })

  test('requires text and confirm_to', async () => {
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/send`).send({ text: 'x' })
    expect(res.status).toBe(400)
    expect(mockSendOutbound).not.toHaveBeenCalled()
  })

  test('forwards dry_run and returns the preview', async () => {
    mockSendOutbound.mockResolvedValue({ dry_run: true, would_send: { to: 'info@acme.nl', subject: 'x', text: 'Final text' } })

    const res = await request(app)
      .post(`/pipeline/leads/outbound/${ID}/send`)
      .send({ text: 'Final text', confirm_to: 'info@acme.nl', dry_run: true })

    expect(res.status).toBe(200)
    expect(res.body.dry_run).toBe(true)
    expect(mockSendOutbound).toHaveBeenCalledWith(ID, { text: 'Final text', confirmTo: 'info@acme.nl', dryRun: true, actorEmail: null })
  })

  test('maps 403 LIVE_SEND_DISABLED', async () => {
    mockSendOutbound.mockRejectedValue(new PipelineError(403, 'LIVE_SEND_DISABLED', 'OUTREACH_LIVE_SEND is not enabled'))
    const res = await request(app).post(`/pipeline/leads/outbound/${ID}/send`).send({ text: 'x', confirm_to: 'a@b.nl' })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('LIVE_SEND_DISABLED')
  })
})

describe('GET /pipeline/stats', () => {
  test('returns the stats for the optional date range', async () => {
    mockGetStats.mockResolvedValue({ by_type: {}, work_queue: { total: 0 }, remotive_quota: null })

    const res = await request(app).get('/pipeline/stats').query({ since: '2026-09-01' })

    expect(res.status).toBe(200)
    expect(mockGetStats).toHaveBeenCalledWith({ since: '2026-09-01' })
  })

  test('400 for an invalid date', async () => {
    const res = await request(app).get('/pipeline/stats').query({ since: 'yesterday-ish' })
    expect(res.status).toBe(400)
    expect(mockGetStats).not.toHaveBeenCalled()
  })
})

describe('/pipeline/profile-documents', () => {
  test('GET lists the documents', async () => {
    mockListDocuments.mockResolvedValue({ cv: null })
    const res = await request(app).get('/pipeline/profile-documents')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ documents: { cv: null } })
  })

  test('GET :type/versions lists versions; unknown type is 400', async () => {
    mockListVersions.mockResolvedValue([{ id: 'v1', updated_at: 'x', length: 10 }])

    const ok = await request(app).get('/pipeline/profile-documents/cv/versions')
    expect(ok.status).toBe(200)
    expect(mockListVersions).toHaveBeenCalledWith('cv')

    const bad = await request(app).get('/pipeline/profile-documents/passport/versions')
    expect(bad.status).toBe(400)
  })

  test('PUT saves content, or restores a version', async () => {
    mockSaveDocument.mockResolvedValue({ type: 'cv', version_id: 'v2', updated_at: 'x', length: 5, unchanged: false })

    const saved = await request(app).put('/pipeline/profile-documents/cv').send({ content: 'My CV', confirm_shrink: true })
    expect(saved.status).toBe(200)
    expect(saved.body.document.version_id).toBe('v2')
    expect(mockSaveDocument).toHaveBeenCalledWith('cv', { content: 'My CV', confirm_shrink: true })

    await request(app).put('/pipeline/profile-documents/icp').send({ restore_from: ID })
    expect(mockSaveDocument).toHaveBeenLastCalledWith('icp', { restore_from: ID })
  })

  test.each([
    ['an unknown type', '/pipeline/profile-documents/passport', { content: 'x' }],
    ['neither content nor restore_from', '/pipeline/profile-documents/cv', {}],
    ['both content and restore_from', '/pipeline/profile-documents/cv', { content: 'x', restore_from: ID }],
    ['a non-string content', '/pipeline/profile-documents/cv', { content: 42 }],
    ['a non-uuid restore_from', '/pipeline/profile-documents/cv', { restore_from: 'v1' }],
    ['an extra field', '/pipeline/profile-documents/cv', { content: 'x', document_type: 'icp' }],
  ])('PUT 400 for %s', async (_label, path, body) => {
    const res = await request(app).put(path).send(body)
    expect(res.status).toBe(400)
    expect(mockSaveDocument).not.toHaveBeenCalled()
  })

  test('PUT maps the service limits (413 TOO_LARGE) with details', async () => {
    mockSaveDocument.mockRejectedValue(
      new PipelineError(413, 'TOO_LARGE', 'The cv document is 15001 characters (max 15000)', { length: 15001, max_length: 15000 })
    )

    const res = await request(app).put('/pipeline/profile-documents/cv').send({ content: 'x' })

    expect(res.status).toBe(413)
    expect(res.body).toEqual({
      error: 'The cv document is 15001 characters (max 15000)',
      code: 'TOO_LARGE',
      details: { length: 15001, max_length: 15000 },
    })
  })

  test('PUT never logs the document on an unexpected failure', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockSaveDocument.mockRejectedValue(new Error('[Profile] Failed to insert into profile_documents (type=cv, code=42501)'))

    const res = await request(app).put('/pipeline/profile-documents/cv').send({ content: 'CV-PRIVATE-MARKER-19a7' })

    expect(res.status).toBe(500)
    for (const call of errorSpy.mock.calls) expect(JSON.stringify(call)).not.toContain('CV-PRIVATE-MARKER-19a7')
    errorSpy.mockRestore()
  })
})

describe('POST /pipeline/run', () => {
  test('single mode: returns 202 with one run', async () => {
    mockStartRun.mockResolvedValue({ run_id: ID, mode: 'outbound', status: 'running' })

    const res = await request(app).post('/pipeline/run').send({ mode: 'outbound' })

    expect(res.status).toBe(202)
    expect(res.body).toEqual({ runs: [{ run_id: ID, mode: 'outbound', status: 'running' }] })
    expect(mockStartRun).toHaveBeenCalledWith({ mode: 'outbound', keywords: undefined, categories: undefined, triggeredBy: null })
  })

  test('mode "both" starts outbound and inbound independently, one call each', async () => {
    mockStartRun
      .mockResolvedValueOnce({ run_id: 'run-out', mode: 'outbound', status: 'running' })
      .mockResolvedValueOnce({ run_id: 'run-in', mode: 'inbound', status: 'running' })

    const res = await request(app).post('/pipeline/run').send({ mode: 'both', categories: ['software-dev'] })

    expect(res.status).toBe(202)
    expect(res.body.runs).toHaveLength(2)
    expect(mockStartRun).toHaveBeenNthCalledWith(1, expect.objectContaining({ mode: 'outbound' }))
    expect(mockStartRun).toHaveBeenNthCalledWith(2, expect.objectContaining({ mode: 'inbound' }))
  })

  test('a lock conflict on the only requested mode is 409 RUN_IN_PROGRESS, nothing started', async () => {
    mockStartRun.mockRejectedValue(new PipelineError(409, 'RUN_IN_PROGRESS', 'A outbound run is already in progress', { run_id: 'existing' }))

    const res = await request(app).post('/pipeline/run').send({ mode: 'outbound' })

    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: 'A outbound run is already in progress', code: 'RUN_IN_PROGRESS', details: { run_id: 'existing' } })
  })

  test('mode "both" with one side already running: the other still starts, reported as 202 with errors', async () => {
    mockStartRun
      .mockResolvedValueOnce({ run_id: 'run-out', mode: 'outbound', status: 'running' })
      .mockRejectedValueOnce(new PipelineError(409, 'RUN_IN_PROGRESS', 'A inbound run is already in progress'))

    const res = await request(app).post('/pipeline/run').send({ mode: 'both', keywords: ['n8n'] })

    expect(res.status).toBe(202)
    expect(res.body.runs).toEqual([{ run_id: 'run-out', mode: 'outbound', status: 'running' }])
    expect(res.body.errors).toEqual([{ mode: 'inbound', code: 'RUN_IN_PROGRESS', error: 'A inbound run is already in progress' }])
  })

  test('400 for an unknown mode', async () => {
    const res = await request(app).post('/pipeline/run').send({ mode: 'sideways' })
    expect(res.status).toBe(400)
    expect(mockStartRun).not.toHaveBeenCalled()
  })

  describe('categories/keywords validation (etapa 1c commit 6)', () => {
    test('outbound: neither keywords nor categories required', async () => {
      mockStartRun.mockResolvedValue({ run_id: ID, mode: 'outbound', status: 'running' })
      const res = await request(app).post('/pipeline/run').send({ mode: 'outbound' })
      expect(res.status).toBe(202)
    })

    test('outbound: keywords given is 400 — outbound never takes seed terms', async () => {
      const res = await request(app).post('/pipeline/run').send({ mode: 'outbound', keywords: ['n8n'] })
      expect(res.status).toBe(400)
      expect(mockStartRun).not.toHaveBeenCalled()
    })

    test('outbound: categories given is 400', async () => {
      const res = await request(app).post('/pipeline/run').send({ mode: 'outbound', categories: ['software-dev'] })
      expect(res.status).toBe(400)
      expect(mockStartRun).not.toHaveBeenCalled()
    })

    test.each(['inbound', 'both'] as const)('%s: neither keywords nor categories is 400 — no invented default', async mode => {
      const res = await request(app).post('/pipeline/run').send({ mode })
      expect(res.status).toBe(400)
      expect(mockStartRun).not.toHaveBeenCalled()
    })

    test.each(['inbound', 'both'] as const)('%s: both keywords and categories given is 400 — exactly one, not both', async mode => {
      const res = await request(app).post('/pipeline/run').send({ mode, keywords: ['n8n'], categories: ['software-dev'] })
      expect(res.status).toBe(400)
      expect(mockStartRun).not.toHaveBeenCalled()
    })

    test.each([
      ['keywords', []],
      ['keywords', ['a', 'b', 'c', 'd', 'e']],
      ['categories', []],
      ['categories', ['a', 'b', 'c', 'd', 'e']],
    ])('inbound: %s with %j (outside 1-4) is 400', async (field, value) => {
      const res = await request(app).post('/pipeline/run').send({ mode: 'inbound', [field]: value })
      expect(res.status).toBe(400)
      expect(mockStartRun).not.toHaveBeenCalled()
    })

    test.each([1, 2, 3, 4])('inbound: exactly %i keywords is accepted', async count => {
      mockStartRun.mockResolvedValue({ run_id: ID, mode: 'inbound', status: 'running' })
      const res = await request(app)
        .post('/pipeline/run')
        .send({ mode: 'inbound', keywords: Array.from({ length: count }, (_, i) => `kw-${i}`) })
      expect(res.status).toBe(202)
    })

    test('inbound: an empty-string term is rejected (each term must be non-empty)', async () => {
      const res = await request(app).post('/pipeline/run').send({ mode: 'inbound', keywords: [''] })
      expect(res.status).toBe(400)
      expect(mockStartRun).not.toHaveBeenCalled()
    })
  })
})

describe('GET /pipeline/runs', () => {
  test('lists every run', async () => {
    mockListRuns.mockResolvedValue([{ id: ID, mode: 'outbound', status: 'completed' }])
    mockComputeRunCost.mockResolvedValue(null)
    const res = await request(app).get('/pipeline/runs')
    expect(res.status).toBe(200)
    expect(res.body.runs).toHaveLength(1)
  })

  test('merges cost.usd/calls into each run\'s summary when computeRunCost resolves', async () => {
    mockListRuns.mockResolvedValue([{ id: ID, mode: 'outbound', status: 'completed', summary: { seeded: 5 } }])
    mockComputeRunCost.mockResolvedValue({ usd: 0.0123, calls: 4 })
    const res = await request(app).get('/pipeline/runs')
    expect(res.body.runs[0].summary).toEqual({ seeded: 5, cost: { usd: 0.0123, calls: 4 } })
  })

  test('a run keeps its plain summary (no cost key) when computeRunCost returns null', async () => {
    mockListRuns.mockResolvedValue([{ id: ID, mode: 'outbound', status: 'running', summary: null }])
    mockComputeRunCost.mockResolvedValue(null)
    const res = await request(app).get('/pipeline/runs')
    expect(res.body.runs[0].summary).toBeNull()
  })
})

describe('GET /pipeline/runs/:id', () => {
  test('returns the run', async () => {
    mockGetRun.mockResolvedValue({ id: ID, mode: 'outbound', status: 'running' })
    mockComputeRunCost.mockResolvedValue(null)
    const res = await request(app).get(`/pipeline/runs/${ID}`)
    expect(res.status).toBe(200)
    expect(res.body.run.id).toBe(ID)
  })

  test('merges cost into summary, preserving existing keys (e.g. funnel)', async () => {
    mockGetRun.mockResolvedValue({ id: ID, mode: 'inbound', status: 'completed', summary: { total_fetched: 16, funnel: { fetched: 16 } } })
    mockComputeRunCost.mockResolvedValue({ usd: 0.045, calls: 3, note: 'Cost may still be incomplete' })
    const res = await request(app).get(`/pipeline/runs/${ID}`)
    expect(res.body.run.summary).toEqual({
      total_fetched: 16,
      funnel: { fetched: 16 },
      cost: { usd: 0.045, calls: 3, note: 'Cost may still be incomplete' },
    })
  })

  test('a computeRunCost failure never breaks the response — run comes back with its plain summary', async () => {
    mockGetRun.mockResolvedValue({ id: ID, mode: 'outbound', status: 'completed', summary: { seeded: 2 } })
    mockComputeRunCost.mockResolvedValue(null) // cost.ts itself already catches its own errors and resolves null
    const res = await request(app).get(`/pipeline/runs/${ID}`)
    expect(res.status).toBe(200)
    expect(res.body.run.summary).toEqual({ seeded: 2 })
  })

  test('404 when the run does not exist', async () => {
    mockGetRun.mockResolvedValue(null)
    const res = await request(app).get(`/pipeline/runs/${ID}`)
    expect(res.status).toBe(404)
    expect(mockComputeRunCost).not.toHaveBeenCalled()
  })

  test('400 for a non-uuid id', async () => {
    const res = await request(app).get('/pipeline/runs/not-a-uuid')
    expect(res.status).toBe(400)
    expect(mockGetRun).not.toHaveBeenCalled()
  })
})

describe('POST /pipeline/runs/:id/cancel', () => {
  test('returns 202 cancelling', async () => {
    mockRequestCancel.mockResolvedValue(undefined)
    const res = await request(app).post(`/pipeline/runs/${ID}/cancel`)
    expect(res.status).toBe(202)
    expect(res.body).toEqual({ status: 'cancelling' })
    expect(mockRequestCancel).toHaveBeenCalledWith(ID)
  })

  test('maps 409 NOT_RUNNING', async () => {
    mockRequestCancel.mockRejectedValue(new PipelineError(409, 'NOT_RUNNING', 'Run is not running (status is "completed")'))
    const res = await request(app).post(`/pipeline/runs/${ID}/cancel`)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('NOT_RUNNING')
  })

  test('maps 404 NOT_FOUND', async () => {
    mockRequestCancel.mockRejectedValue(new PipelineError(404, 'NOT_FOUND', `No run found with id "${ID}"`))
    const res = await request(app).post(`/pipeline/runs/${ID}/cancel`)
    expect(res.status).toBe(404)
  })
})

describe('GET /pipeline/leads — work-list filters (queues, undecided, since)', () => {
  test('parses queues as a list, undecided as a boolean and passes since through', async () => {
    mockListLeads.mockResolvedValue({ leads: [], page: 1, page_size: 50, total: 0 })

    await request(app).get('/pipeline/leads').query({
      queues: 'review,approve, submit',
      undecided: 'true',
      since: '2026-09-30T10:00:00.000Z',
    })

    expect(mockListLeads).toHaveBeenCalledWith({
      queues: ['review', 'approve', 'submit'],
      undecided: true,
      since: '2026-09-30T10:00:00.000Z',
      page: 1,
      page_size: 50,
      sort: 'created_at',
      order: 'desc',
    })
  })

  test.each([
    ['an unknown queue in the list', { queues: 'review,later' }],
    ['an empty queue list', { queues: ' , ' }],
    ['a non-boolean undecided', { undecided: 'yes' }],
    ['a malformed since', { since: 'yesterday-ish' }],
  ])('400 INVALID_INPUT for %s, without calling the service', async (_label, query) => {
    const res = await request(app).get('/pipeline/leads').query(query)
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('INVALID_INPUT')
    expect(mockListLeads).not.toHaveBeenCalled()
  })
})

describe('POST /pipeline/run — migrations missing', () => {
  test('503 MIGRATION_MISSING reaches the client with the clear English message', async () => {
    mockStartRun.mockRejectedValue(new PipelineError(503, 'MIGRATION_MISSING', 'pipeline_runs table is missing: apply migrations 20260930000001 and 20260930000002'))

    const res = await request(app).post('/pipeline/run').send({ mode: 'inbound', categories: ['Software Development'] })

    expect(res.status).toBe(503)
    expect(res.body).toEqual({
      code: 'MIGRATION_MISSING',
      error: 'pipeline_runs table is missing: apply migrations 20260930000001 and 20260930000002',
    })
  })
})

describe('POST /pipeline/run — outbound paused (OUTBOUND_ENABLED off)', () => {
  const ORIGINAL = process.env.OUTBOUND_ENABLED
  beforeEach(() => { delete process.env.OUTBOUND_ENABLED })
  afterEach(() => { process.env.OUTBOUND_ENABLED = ORIGINAL })

  test('mode "outbound" is 409 OUTBOUND_PAUSED and no run is started', async () => {
    const res = await request(app).post('/pipeline/run').send({ mode: 'outbound' })

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'OUTBOUND_PAUSED' })
    expect(mockStartRun).not.toHaveBeenCalled()
  })

  test('mode "both" is refused as a whole — the inbound half does not start either', async () => {
    const res = await request(app).post('/pipeline/run').send({ mode: 'both', categories: ['software-dev'] })

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ code: 'OUTBOUND_PAUSED' })
    expect(mockStartRun).not.toHaveBeenCalled()
  })

  test('mode "inbound" is unaffected', async () => {
    mockStartRun.mockResolvedValue({ run_id: ID, mode: 'inbound', status: 'running' })

    const res = await request(app).post('/pipeline/run').send({ mode: 'inbound', categories: ['software-dev'] })

    expect(res.status).toBe(202)
    expect(mockStartRun).toHaveBeenCalledTimes(1)
  })
})
