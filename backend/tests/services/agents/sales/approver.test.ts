const mockCreateDraft = jest.fn()
const mockSendDraft = jest.fn()
const mockUpdateDraft = jest.fn()
jest.mock('../../../../src/services/agents/sales/sender', () => ({
  createDraft: mockCreateDraft,
  sendDraft: mockSendDraft,
  updateDraft: mockUpdateDraft,
}))

const mockRegenerate = jest.fn()
jest.mock('../../../../src/services/agents/sales/drafter', () => ({
  regenerate: mockRegenerate,
}))

const mockGetById = jest.fn()
const mockUpdateStatus = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({
  getById: mockGetById,
  updateStatus: mockUpdateStatus,
}))

import { isEligibleForApproval, decideApproval } from '../../../../src/services/agents/sales/approver'
import type { DraftedEmail } from '../../../../src/services/agents/sales/drafter'
import type { LeadRow } from '../../../../src/services/agents/sales/tracker'

function lead(overrides: Partial<LeadRow> = {}): LeadRow {
  return {
    id: 'lead-1',
    created_at: 'x',
    updated_at: 'x',
    source: 'openkvk',
    company_name: 'Pastiche Events',
    company_website: null,
    company_linkedin: null,
    company_location: null,
    company_country: 'NL',
    headcount_estimate: null,
    sector: null,
    sector_fit_category: 'events',
    kvk_number: null,
    sbi_code: null,
    qualification_status: 'QUALIFIED',
    qualification_score: 75,
    qualification_priority: 'HIGH',
    hard_filter_triggered: null,
    score_operational: null,
    score_financial: null,
    score_access: null,
    score_sector: null,
    manual_process_indicators: null,
    tech_stack_detected: null,
    budget_confidence: null,
    decision_maker_name: null,
    decision_maker_title: null,
    decision_maker_linkedin: null,
    qualification_summary: null,
    pain_hypothesis: null,
    suggested_angle: null,
    red_flags: null,
    outreach_email: 'jane@example.nl',
    email_draft: 'Existing body',
    email_subject: 'Existing subject',
    gmail_draft_id: 'draft-1',
    approval_status: 'PENDING',
    approved_at: null,
    sent_at: null,
    outreach_status: 'NOT_SENT',
    replied_at: null,
    follow_up_sent_at: null,
    notes: null,
    final_email_text: null,
    last_send_error: null,
    ...overrides,
  }
}

const draft: DraftedEmail = { subject: 'Subject', body: 'Body', email_address: 'jane@example.nl' }

beforeEach(() => {
  mockCreateDraft.mockReset()
  mockSendDraft.mockReset()
  mockUpdateDraft.mockReset()
  mockRegenerate.mockReset()
  mockGetById.mockReset()
  mockUpdateStatus.mockReset().mockResolvedValue(undefined)
})

describe('isEligibleForApproval', () => {
  test('true for a QUALIFIED lead with a resolved email', () => {
    expect(isEligibleForApproval(lead())).toBe(true)
  })

  test('false for a QUALIFIED lead with no email', () => {
    expect(isEligibleForApproval(lead({ outreach_email: null }))).toBe(false)
  })

  test('false for a REJECTED lead, even with an email', () => {
    expect(isEligibleForApproval(lead({ qualification_status: 'REJECTED' }))).toBe(false)
  })
})

describe('decideApproval — approve', () => {
  test('creates the Gmail draft and records APPROVED with the new draft id', async () => {
    mockCreateDraft.mockResolvedValue({ draftId: 'gmail-draft-9', messageId: 'm1' })

    const status = await decideApproval('lead-1', { type: 'approve', draft })

    expect(status).toBe('APPROVED')
    expect(mockCreateDraft).toHaveBeenCalledWith('jane@example.nl', 'Subject', 'Body')
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'lead-1',
      'approval_status',
      'APPROVED',
      expect.objectContaining({ gmail_draft_id: 'gmail-draft-9', email_draft: 'Body', approved_at: expect.any(String) })
    )
  })

  test('never calls sendDraft — approval only creates a draft, nothing is auto-sent', async () => {
    mockCreateDraft.mockResolvedValue({ draftId: 'd1', messageId: 'm1' })
    await decideApproval('lead-1', { type: 'approve', draft })
    expect(mockSendDraft).not.toHaveBeenCalled()
  })
})

describe('decideApproval — reject', () => {
  test('records REJECTED and never touches Gmail', async () => {
    const status = await decideApproval('lead-1', { type: 'reject', reason: 'Too small' })

    expect(status).toBe('REJECTED')
    expect(mockCreateDraft).not.toHaveBeenCalled()
    expect(mockUpdateDraft).not.toHaveBeenCalled()
    expect(mockUpdateStatus).toHaveBeenCalledWith('lead-1', 'approval_status', 'REJECTED')
  })
})

describe('decideApproval — edit', () => {
  test('regenerates the body, updates the existing Gmail draft, and goes back to PENDING', async () => {
    mockGetById.mockResolvedValue(lead())
    mockRegenerate.mockResolvedValue({ body: 'New body', email_address: 'jane@example.nl' })

    const status = await decideApproval('lead-1', { type: 'edit', instruction: 'Make it shorter' })

    expect(status).toBe('PENDING')
    expect(mockRegenerate).toHaveBeenCalledWith('lead-1', 'Make it shorter')
    expect(mockUpdateDraft).toHaveBeenCalledWith('draft-1', 'New body')
    expect(mockUpdateStatus).toHaveBeenCalledWith('lead-1', 'approval_status', 'PENDING', { email_draft: 'New body' })
    expect(mockCreateDraft).not.toHaveBeenCalled()
  })

  test('throws when the lead has no existing Gmail draft to edit', async () => {
    mockGetById.mockResolvedValue(lead({ gmail_draft_id: null }))

    await expect(decideApproval('lead-1', { type: 'edit', instruction: 'Shorter' })).rejects.toThrow(
      'approve it first'
    )
    expect(mockRegenerate).not.toHaveBeenCalled()
    expect(mockUpdateDraft).not.toHaveBeenCalled()
  })

  test('throws when the lead does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(decideApproval('missing', { type: 'edit', instruction: 'Shorter' })).rejects.toThrow(
      'no lead found'
    )
  })
})
