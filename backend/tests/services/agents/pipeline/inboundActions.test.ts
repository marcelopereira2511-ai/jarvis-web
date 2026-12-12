const mockGetById = jest.fn()
const mockUpdateStatus = jest.fn()
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({
  getById: mockGetById,
  updateStatus: mockUpdateStatus,
}))

const mockApproverApprove = jest.fn()
const mockApproverReject = jest.fn()
const mockApproverRegenerate = jest.fn()
jest.mock('../../../../src/services/agents/marketing/approver', () => ({
  approve: mockApproverApprove,
  reject: mockApproverReject,
  regenerate: mockApproverRegenerate,
}))

const mockRecordAction = jest.fn()
jest.mock('../../../../src/services/agents/pipeline/audit', () => ({ recordAction: mockRecordAction }))

// Bloco 2 — "double approval, always dry-run" guarantee: inbound's approve/mark-submitted
// never touch Gmail, regardless of OUTREACH_LIVE_SEND. inboundActions.ts doesn't even import
// sales/sender.ts (unlike outboundActions.ts, which does) — mocking it here and asserting zero
// calls catches a regression if that ever changes, not just today's source shape.
const mockCreateDraft = jest.fn()
const mockSendEmailDirect = jest.fn()
const mockDeleteDraft = jest.fn()
jest.mock('../../../../src/services/agents/sales/sender', () => ({
  createDraft: mockCreateDraft,
  sendEmailDirect: mockSendEmailDirect,
  deleteDraft: mockDeleteDraft,
}))

import { approveInbound, editInbound, markSubmitted, rejectInbound } from '../../../../src/services/agents/pipeline/inboundActions'

const ID = '11111111-1111-4111-8111-111111111111'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    match_status: 'MATCH',
    approval_status: 'PENDING',
    submission_status: 'NOT_SUBMITTED',
    submitted_at: null,
    opportunity_type: 'inbound_freelance',
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockUpdateStatus.mockResolvedValue(undefined)
  mockRecordAction.mockResolvedValue(undefined)
})

describe('approveInbound', () => {
  test('404 when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(approveInbound(ID)).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  test('idempotent: an already-APPROVED opportunity returns 200 without calling approver.approve again', async () => {
    mockGetById.mockResolvedValue(row({ approval_status: 'APPROVED' }))
    const result = await approveInbound(ID)
    expect(result).toEqual({ approval_status: 'APPROVED', idempotent: true })
    expect(mockApproverApprove).not.toHaveBeenCalled()
  })

  test('delegates to approver.approve and records the action', async () => {
    mockGetById.mockResolvedValue(row())
    mockApproverApprove.mockResolvedValue(undefined)

    const result = await approveInbound(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockApproverApprove).toHaveBeenCalledWith(ID)
    expect(result).toEqual({ approval_status: 'APPROVED', idempotent: false })
    expect(mockRecordAction).toHaveBeenCalledWith(expect.objectContaining({ kind: 'inbound', action: 'approve', actorEmail: 'marcelo@example.com' }))
  })

  test('409 NOT_ELIGIBLE when approver.approve refuses (e.g. no draft yet)', async () => {
    mockGetById.mockResolvedValue(row())
    mockApproverApprove.mockRejectedValue(new Error('not eligible for approval'))
    await expect(approveInbound(ID)).rejects.toMatchObject({ status: 409, code: 'NOT_ELIGIBLE' })
  })
})

describe('rejectInbound', () => {
  test('404 when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(rejectInbound(ID)).rejects.toMatchObject({ status: 404 })
  })

  test('delegates to approver.reject (which already writes the reason to notes)', async () => {
    mockGetById.mockResolvedValue(row())
    const result = await rejectInbound(ID, { reason: 'Not a fit', actorEmail: 'marcelo@example.com' })

    expect(mockApproverReject).toHaveBeenCalledWith(ID, 'Not a fit')
    expect(result).toEqual({ approval_status: 'REJECTED' })
    expect(mockRecordAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'reject', note: 'Not a fit' }))
  })

  test('no reason given passes an empty string through', async () => {
    mockGetById.mockResolvedValue(row())
    await rejectInbound(ID)
    expect(mockApproverReject).toHaveBeenCalledWith(ID, '')
  })
})

describe('editInbound', () => {
  test('404 when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(editInbound(ID, { instruction: 'shorten it' })).rejects.toMatchObject({ status: 404 })
  })

  test('delegates to approver.regenerate (freelance-only in practice)', async () => {
    mockGetById.mockResolvedValue(row())
    mockApproverRegenerate.mockResolvedValue('New draft text.')

    const result = await editInbound(ID, { instruction: 'shorten it', actorEmail: 'marcelo@example.com' })

    expect(mockApproverRegenerate).toHaveBeenCalledWith(ID, 'shorten it')
    expect(result).toEqual({ approval_status: 'PENDING', draft: 'New draft text.' })
  })

  test('409 ACTION_NOT_ALLOWED when approver.regenerate refuses (employment)', async () => {
    mockGetById.mockResolvedValue(row({ opportunity_type: 'inbound_employment' }))
    mockApproverRegenerate.mockRejectedValue(new Error('inbound_employment, which uses an application_package instead'))

    await expect(editInbound(ID, { instruction: 'shorten it' })).rejects.toMatchObject({ status: 409, code: 'ACTION_NOT_ALLOWED' })
  })
})

describe('markSubmitted', () => {
  test('404 when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(markSubmitted(ID)).rejects.toMatchObject({ status: 404 })
  })

  test('409 ACTION_NOT_ALLOWED when not APPROVED', async () => {
    mockGetById.mockResolvedValue(row({ approval_status: 'PENDING' }))
    await expect(markSubmitted(ID)).rejects.toMatchObject({ status: 409, code: 'ACTION_NOT_ALLOWED' })
    expect(mockUpdateStatus).not.toHaveBeenCalled()
  })

  test('marks SUBMITTED with a default timestamp when none is given', async () => {
    mockGetById.mockResolvedValue(row({ approval_status: 'APPROVED' }))

    const result = await markSubmitted(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'submission_status', 'SUBMITTED')
    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'submitted_at', expect.any(String))
    expect(result.submission_status).toBe('SUBMITTED')
    expect(result.idempotent).toBe(false)
  })

  test('honors an explicit submitted_at', async () => {
    mockGetById.mockResolvedValue(row({ approval_status: 'APPROVED' }))
    const result = await markSubmitted(ID, { submittedAt: '2026-09-01T10:00:00.000Z' })
    expect(result.submitted_at).toBe('2026-09-01T10:00:00.000Z')
    expect(mockUpdateStatus).toHaveBeenCalledWith(ID, 'submitted_at', '2026-09-01T10:00:00.000Z')
  })

  test('idempotent: an already-SUBMITTED opportunity returns 200 with its original submitted_at, unchanged', async () => {
    mockGetById.mockResolvedValue(row({ submission_status: 'SUBMITTED', submitted_at: '2026-09-01T10:00:00.000Z' }))

    const result = await markSubmitted(ID, { submittedAt: '2026-09-28T00:00:00.000Z' })

    expect(result).toEqual({ submission_status: 'SUBMITTED', submitted_at: '2026-09-01T10:00:00.000Z', idempotent: true })
    expect(mockUpdateStatus).not.toHaveBeenCalled()
  })
})

describe('double approval, always dry-run — inbound never touches Gmail', () => {
  const ORIGINAL_ENV = process.env.OUTREACH_LIVE_SEND

  afterEach(() => {
    if (ORIGINAL_ENV === undefined) delete process.env.OUTREACH_LIVE_SEND
    else process.env.OUTREACH_LIVE_SEND = ORIGINAL_ENV
  })

  test('approveInbound calls no Gmail function with OUTREACH_LIVE_SEND unset', async () => {
    delete process.env.OUTREACH_LIVE_SEND
    mockGetById.mockResolvedValue(row())
    mockApproverApprove.mockResolvedValue(undefined)

    await approveInbound(ID)

    expect(mockCreateDraft).not.toHaveBeenCalled()
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
    expect(mockDeleteDraft).not.toHaveBeenCalled()
  })

  test('approveInbound calls no Gmail function even with OUTREACH_LIVE_SEND=true — approve is a pure DB state change on this side, unlike outbound', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    mockGetById.mockResolvedValue(row())
    mockApproverApprove.mockResolvedValue(undefined)

    await approveInbound(ID)

    expect(mockCreateDraft).not.toHaveBeenCalled()
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
    expect(mockDeleteDraft).not.toHaveBeenCalled()
  })

  test('markSubmitted calls no Gmail function and no external service — a pure two-column DB update recording a submission the human already did by hand', async () => {
    process.env.OUTREACH_LIVE_SEND = 'true'
    mockGetById.mockResolvedValue(row({ approval_status: 'APPROVED' }))

    await markSubmitted(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockCreateDraft).not.toHaveBeenCalled()
    expect(mockSendEmailDirect).not.toHaveBeenCalled()
    expect(mockDeleteDraft).not.toHaveBeenCalled()
    expect(mockUpdateStatus).toHaveBeenCalledTimes(2) // submission_status, submitted_at — no gmail_draft_id or similar
  })
})
