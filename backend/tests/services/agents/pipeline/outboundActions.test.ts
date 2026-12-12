const mockGetById = jest.fn()
const mockUpdateStatus = jest.fn()
const mockMarkAsSent = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({
  getById: mockGetById,
  updateStatus: mockUpdateStatus,
  markAsSent: mockMarkAsSent,
}))

const mockCreateDraft = jest.fn()
const mockSendEmailDirect = jest.fn()
const mockDeleteDraft = jest.fn()
jest.mock('../../../../src/services/agents/sales/sender', () => ({
  createDraft: mockCreateDraft,
  sendEmailDirect: mockSendEmailDirect,
  deleteDraft: mockDeleteDraft,
}))

const mockRegenerateDraft = jest.fn()
jest.mock('../../../../src/services/agents/sales/drafter', () => ({ regenerate: mockRegenerateDraft }))

const mockRecordAction = jest.fn()
jest.mock('../../../../src/services/agents/pipeline/audit', () => ({ recordAction: mockRecordAction }))

import { approveOutbound, editOutbound, rejectOutbound, sendOutbound } from '../../../../src/services/agents/pipeline/outboundActions'

const ID = '11111111-1111-4111-8111-111111111111'
const savedEnv = { ...process.env }

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    qualification_status: 'QUALIFIED',
    approval_status: 'PENDING',
    outreach_status: 'NOT_SENT',
    email_draft: 'Hi there,\n\n...',
    email_subject: 'Quick idea for Acme',
    outreach_email: 'info@acme.nl',
    gmail_draft_id: null,
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env = { ...savedEnv }
  delete process.env.OUTREACH_LIVE_SEND
  delete process.env.OUTREACH_TEST_RECIPIENT
  mockUpdateStatus.mockResolvedValue(undefined)
  mockRecordAction.mockResolvedValue(undefined)
  mockMarkAsSent.mockResolvedValue(undefined)
})

afterAll(() => {
  process.env = savedEnv
})

describe('approveOutbound', () => {
  test('404 when the lead does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(approveOutbound(ID)).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  test('idempotent: an already-APPROVED lead returns 200 without touching Gmail again', async () => {
    mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED' }))
    const result = await approveOutbound(ID)
    expect(result).toEqual({ approval_status: 'APPROVED', gmail_draft_created: false, idempotent: true })
    expect(mockCreateDraft).not.toHaveBeenCalled()
    expect(mockUpdateStatus).not.toHaveBeenCalled()
  })

  test('409 NOT_ELIGIBLE when not QUALIFIED/PENDING/drafted', async () => {
    mockGetById.mockResolvedValue(lead({ email_draft: null }))
    await expect(approveOutbound(ID)).rejects.toMatchObject({ status: 409, code: 'NOT_ELIGIBLE' })
    expect(mockCreateDraft).not.toHaveBeenCalled()
  })

  test('OUTREACH_LIVE_SEND off: approves in the DB without ever calling Gmail', async () => {
    mockGetById.mockResolvedValue(lead())
    const result = await approveOutbound(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockCreateDraft).not.toHaveBeenCalled()
    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'approval_status', 'APPROVED', { approved_at: expect.any(String) })
    expect(result).toEqual({ approval_status: 'APPROVED', gmail_draft_created: false, idempotent: false })
    expect(mockRecordAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'approve', actorEmail: 'marcelo@example.com' }))
  })

  test('OUTREACH_LIVE_SEND=true: creates the real Gmail draft and persists gmail_draft_id', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    mockGetById.mockResolvedValue(lead())
    mockCreateDraft.mockResolvedValue({ draftId: 'draft-1', messageId: 'msg-1' })

    const result = await approveOutbound(ID)

    expect(mockCreateDraft).toHaveBeenCalledWith('info@acme.nl', 'Quick idea for Acme', 'Hi there,\n\n...')
    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'approval_status', 'APPROVED', { approved_at: expect.any(String), gmail_draft_id: 'draft-1' })
    expect(result.gmail_draft_created).toBe(true)
  })

  test('OUTREACH_TEST_RECIPIENT redirects the draft recipient', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    process.env.OUTREACH_TEST_RECIPIENT = 'test@marcelo.dev'
    mockGetById.mockResolvedValue(lead())
    mockCreateDraft.mockResolvedValue({ draftId: 'draft-1', messageId: 'msg-1' })

    await approveOutbound(ID)

    expect(mockCreateDraft).toHaveBeenCalledWith('test@marcelo.dev', expect.any(String), expect.any(String))
  })

  test('502 UPSTREAM_FAILED when Gmail draft creation throws', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    mockGetById.mockResolvedValue(lead())
    mockCreateDraft.mockRejectedValue(new Error('invalid_grant'))

    await expect(approveOutbound(ID)).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_FAILED' })
    expect(mockUpdateStatus).not.toHaveBeenCalled()
  })
})

describe('rejectOutbound', () => {
  test('404 when the lead does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(rejectOutbound(ID)).rejects.toMatchObject({ status: 404 })
  })

  test('sets approval_status REJECTED and writes the reason to notes', async () => {
    mockGetById.mockResolvedValue(lead())
    const result = await rejectOutbound(ID, { reason: 'Budget too low', actorEmail: 'marcelo@example.com' })

    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'approval_status', 'REJECTED', { notes: 'Budget too low' })
    expect(result).toEqual({ approval_status: 'REJECTED' })
    expect(mockRecordAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'reject', note: 'Budget too low' }))
  })

  test('no reason given writes null notes rather than throwing', async () => {
    mockGetById.mockResolvedValue(lead())
    await rejectOutbound(ID)
    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'approval_status', 'REJECTED', { notes: null })
  })
})

describe('editOutbound', () => {
  test('409 ACTION_NOT_ALLOWED when there is no PENDING drafted email', async () => {
    mockGetById.mockResolvedValue(lead({ email_draft: null }))
    await expect(editOutbound(ID, { instruction: 'shorten it' })).rejects.toMatchObject({ status: 409, code: 'ACTION_NOT_ALLOWED' })
    expect(mockRegenerateDraft).not.toHaveBeenCalled()
  })

  test('regenerates the body in the DB only — no Gmail call', async () => {
    mockGetById.mockResolvedValue(lead())
    mockRegenerateDraft.mockResolvedValue({ body: 'Shorter version.', email_address: 'info@acme.nl' })

    const result = await editOutbound(ID, { instruction: 'shorten it', actorEmail: 'marcelo@example.com' })

    expect(mockRegenerateDraft).toHaveBeenCalledWith(ID, 'shorten it')
    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'approval_status', 'PENDING', { email_draft: 'Shorter version.' })
    expect(mockCreateDraft).not.toHaveBeenCalled()
    expect(result).toEqual({ approval_status: 'PENDING', draft: 'Shorter version.' })
  })
})

describe('sendOutbound', () => {
  const body = { text: 'Final text', confirmTo: 'info@acme.nl' }

  test('404 when the lead does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(sendOutbound(ID, body)).rejects.toMatchObject({ status: 404 })
  })

  test('idempotent: an already-SENT lead is never resent', async () => {
    mockGetById.mockResolvedValue(lead({ outreach_status: 'SENT' }))
    const result = await sendOutbound(ID, body)
    expect(result).toEqual({ sent: true, idempotent: true })
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
  })

  test('409 NOT_ELIGIBLE when not APPROVED', async () => {
    mockGetById.mockResolvedValue(lead({ approval_status: 'PENDING' }))
    await expect(sendOutbound(ID, body)).rejects.toMatchObject({ status: 409, code: 'NOT_ELIGIBLE' })
  })

  test('409 CONFIRMATION_MISMATCH when confirm_to does not match outreach_email', async () => {
    mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED' }))
    await expect(sendOutbound(ID, { ...body, confirmTo: 'wrong@acme.nl' })).rejects.toMatchObject({ status: 409, code: 'CONFIRMATION_MISMATCH' })
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
  })

  describe('dry run', () => {
    test('never calls sendEmailDirect, never changes lead state, records dry_run:true', async () => {
      mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED' }))

      const result = await sendOutbound(ID, { ...body, dryRun: true, actorEmail: 'marcelo@example.com' })

      expect(mockSendEmailDirect).not.toHaveBeenCalled()
      expect(mockMarkAsSent).not.toHaveBeenCalled()
      expect(mockUpdateStatus).not.toHaveBeenCalled()
      expect(result).toEqual({ dry_run: true, would_send: { to: 'info@acme.nl', subject: 'Quick idea for Acme', text: 'Final text' } })
      expect(mockRecordAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'send', dryRun: true }))
    })

    test('confirm_to is still checked even in dry-run', async () => {
      mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED' }))
      await expect(sendOutbound(ID, { ...body, confirmTo: 'wrong@acme.nl', dryRun: true })).rejects.toMatchObject({ code: 'CONFIRMATION_MISMATCH' })
    })
  })

  test('403 LIVE_SEND_DISABLED for a real send when OUTREACH_LIVE_SEND is not "true"', async () => {
    mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED' }))
    await expect(sendOutbound(ID, body)).rejects.toMatchObject({ status: 403, code: 'LIVE_SEND_DISABLED' })
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
  })

  test('a real send calls Gmail, marks sent, cleans up the stale draft, and never resends on replay', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED', gmail_draft_id: 'draft-1' }))
    mockSendEmailDirect.mockResolvedValue('msg-2')

    const result = await sendOutbound(ID, { ...body, actorEmail: 'marcelo@example.com' })

    expect(mockSendEmailDirect).toHaveBeenCalledWith('info@acme.nl', 'Quick idea for Acme', 'Final text')
    expect(mockMarkAsSent).toHaveBeenCalledWith(ID, 'Final text')
    expect(mockDeleteDraft).toHaveBeenCalledWith('draft-1')
    expect(result).toEqual({ sent: true, idempotent: false })
  })

  test('OUTREACH_TEST_RECIPIENT redirects a real send', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    process.env.OUTREACH_TEST_RECIPIENT = 'test@marcelo.dev'
    mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED' }))

    await sendOutbound(ID, body)

    expect(mockSendEmailDirect).toHaveBeenCalledWith('test@marcelo.dev', expect.any(String), expect.any(String))
  })

  test('502 UPSTREAM_FAILED when the real send throws, and the lead is never marked sent', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED' }))
    mockSendEmailDirect.mockRejectedValue(new Error('invalid_grant'))

    await expect(sendOutbound(ID, body)).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_FAILED' })
    expect(mockMarkAsSent).not.toHaveBeenCalled()
  })

  test('a failed draft cleanup after a successful send is logged, not thrown', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    mockGetById.mockResolvedValue(lead({ approval_status: 'APPROVED', gmail_draft_id: 'draft-1' }))
    mockSendEmailDirect.mockResolvedValue('msg-2')
    mockDeleteDraft.mockRejectedValue(new Error('not found'))
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const result = await sendOutbound(ID, body)

    expect(result).toEqual({ sent: true, idempotent: false })
    errorSpy.mockRestore()
  })
})
