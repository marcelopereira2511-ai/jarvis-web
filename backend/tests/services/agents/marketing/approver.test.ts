const mockEmit = jest.fn()
jest.mock('../../../../src/socket', () => ({
  getIo: () => ({ emit: mockEmit }),
}))

const mockGetById = jest.fn()
const mockUpdateStatus = jest.fn()
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({
  getById: mockGetById,
  updateStatus: mockUpdateStatus,
}))

const mockGenerateProposal = jest.fn()
jest.mock('../../../../src/services/agents/marketing/drafter', () => ({
  generateProposal: mockGenerateProposal,
}))

import { isEligibleForApproval, approve, reject, regenerate, rowToOpportunityRaw } from '../../../../src/services/agents/marketing/approver'
import type { OpportunityRow } from '../../../../src/services/agents/marketing/tracker'

function opportunityRow(overrides: Partial<OpportunityRow> = {}): OpportunityRow {
  return {
    id: 'opp-1',
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    platform: 'remotive',
    platform_job_id: 'rm-123',
    original_url: 'https://remotive.com/remote-jobs/rm-123',
    title: 'Freelance n8n Automation Engineer',
    description_raw: 'Build automation workflows using n8n and Supabase.',
    posted_at: '2026-09-01T00:00:00.000Z',
    fetched_at: '2026-09-01T00:00:00.000Z',
    budget_type: 'fixed',
    budget_amount: 5000,
    budget_currency: 'EUR',
    rate_min: null,
    rate_max: null,
    remote: true,
    location: 'Worldwide',
    client_name: 'Acme BV',
    client_country: 'NL',
    client_rating: null,
    client_reviews_count: null,
    opportunity_type: 'inbound_freelance',
    match_status: 'MATCH',
    match_score: 78,
    match_priority: 'HIGH',
    hard_filter_triggered: null,
    score_technical: 34,
    score_commercial: 20,
    score_operational: 16,
    score_strategic: 8,
    score_breakdown: { technical_fit: 34, commercial_fit: 20, operational_fit: 16, strategic_fit: 8 },
    keyword_bump_matched: ['n8n'],
    keyword_bump_points: 2,
    match_summary: 'Strong technical fit.',
    fit_rationale: 'Core stack overlap.',
    red_flags: [],
    proposal_draft: 'Hi there,\n\n...\n\nMarcelo Pereira\nmarcelopereira.space',
    application_package: null,
    rate_suggested: null,
    approval_status: 'PENDING',
    approved_at: null,
    submitted_at: null,
    submission_status: 'NOT_SUBMITTED',
    follow_up_sent: false,
    follow_up_sent_at: null,
    won_at: null,
    revenue_amount: null,
    notes: null,
    ...overrides,
  }
}

beforeEach(() => {
  mockEmit.mockReset()
  mockGetById.mockReset()
  mockUpdateStatus.mockReset().mockResolvedValue(undefined)
  mockGenerateProposal.mockReset()
})

describe('isEligibleForApproval', () => {
  test('true when MATCH + PENDING + a drafted proposal exists', () => {
    expect(isEligibleForApproval(opportunityRow())).toBe(true)
  })

  test('false when match_status is not MATCH', () => {
    expect(isEligibleForApproval(opportunityRow({ match_status: 'REJECTED' }))).toBe(false)
  })

  test('false when approval_status is not PENDING', () => {
    expect(isEligibleForApproval(opportunityRow({ approval_status: 'APPROVED' }))).toBe(false)
  })

  test('false when there is no drafted proposal yet', () => {
    expect(isEligibleForApproval(opportunityRow({ proposal_draft: null }))).toBe(false)
  })

  test('inbound_employment: true when MATCH + PENDING + an application_package exists, regardless of proposal_draft', () => {
    const pkg = { cv_summary: 'x', cover_letter: 'y', typical_answers: [] }
    expect(
      isEligibleForApproval(
        opportunityRow({ opportunity_type: 'inbound_employment', proposal_draft: null, application_package: pkg })
      )
    ).toBe(true)
  })

  test('inbound_employment: false when application_package is still null, even if proposal_draft is set', () => {
    expect(
      isEligibleForApproval(opportunityRow({ opportunity_type: 'inbound_employment', application_package: null }))
    ).toBe(false)
  })
})

describe('rowToOpportunityRaw', () => {
  test('maps every field back to the pre-persist shape', () => {
    const row = opportunityRow()
    expect(rowToOpportunityRaw(row)).toEqual({
      platform: 'remotive',
      platform_job_id: 'rm-123',
      original_url: 'https://remotive.com/remote-jobs/rm-123',
      title: 'Freelance n8n Automation Engineer',
      description_raw: 'Build automation workflows using n8n and Supabase.',
      posted_at: new Date('2026-09-01T00:00:00.000Z'),
      budget: { type: 'fixed', amount: 5000, currency: 'EUR', rate_min: null, rate_max: null },
      remote: true,
      location: 'Worldwide',
      client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
      keyword_bump_matched: ['n8n'],
      keyword_bump_points: 2,
      opportunity_type: 'inbound_freelance',
    })
  })

  test('opportunity_type falls back to undefined when the row has none', () => {
    const raw = rowToOpportunityRaw(opportunityRow({ opportunity_type: null }))
    expect(raw.opportunity_type).toBeUndefined()
  })

  test('null posted_at stays null; missing description_raw becomes empty string', () => {
    const row = opportunityRow({ posted_at: null, description_raw: null })
    const raw = rowToOpportunityRaw(row)
    expect(raw.posted_at).toBeNull()
    expect(raw.description_raw).toBe('')
  })

  test('missing budget_type falls back to "unknown"', () => {
    const raw = rowToOpportunityRaw(opportunityRow({ budget_type: null }))
    expect(raw.budget.type).toBe('unknown')
  })
})

describe('approve', () => {
  test('throws when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(approve('missing')).rejects.toThrow('no opportunity found')
  })

  test('throws when not eligible (e.g. no drafted proposal)', async () => {
    mockGetById.mockResolvedValue(opportunityRow({ proposal_draft: null }))
    await expect(approve('opp-1')).rejects.toThrow('not eligible for approval')
    expect(mockUpdateStatus).not.toHaveBeenCalled()
  })

  test('sets approval_status APPROVED and approved_at, then emits marketing_proposal_approved', async () => {
    mockGetById.mockResolvedValue(opportunityRow())

    await approve('opp-1')

    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'approval_status', 'APPROVED')
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'approved_at', expect.any(String))
    expect(mockEmit).toHaveBeenCalledWith('marketing_proposal_approved', {
      opportunity_id: 'opp-1',
      title: 'Freelance n8n Automation Engineer',
      platform: 'remotive',
    })
  })
})

describe('reject', () => {
  test('throws when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(reject('missing', 'no longer relevant')).rejects.toThrow('no opportunity found')
  })

  test('sets approval_status REJECTED and stores the reason in notes', async () => {
    mockGetById.mockResolvedValue(opportunityRow())

    await reject('opp-1', 'Client budget too low')

    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'approval_status', 'REJECTED')
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'notes', 'Client budget too low')
  })
})

describe('regenerate', () => {
  test('throws when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(regenerate('missing', 'make it shorter')).rejects.toThrow('no opportunity found')
  })

  test('throws for inbound_employment — no proposal_draft to regenerate, and no employment regenerate entry point yet', async () => {
    mockGetById.mockResolvedValue(opportunityRow({ opportunity_type: 'inbound_employment' }))
    await expect(regenerate('opp-1', 'make it shorter')).rejects.toThrow(/inbound_employment/)
    expect(mockGenerateProposal).not.toHaveBeenCalled()
    expect(mockUpdateStatus).not.toHaveBeenCalled()
  })

  test('calls drafter.generateProposal with the instruction, persists the new draft, and keeps approval_status PENDING', async () => {
    mockGetById.mockResolvedValue(opportunityRow())
    mockGenerateProposal.mockResolvedValue({ draft: 'New draft text.' })

    const result = await regenerate('opp-1', 'Make the opening punchier.')

    expect(mockGenerateProposal).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'remotive', title: 'Freelance n8n Automation Engineer' }),
      { instruction: 'Make the opening punchier.' }
    )
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'proposal_draft', 'New draft text.')
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'approval_status', 'PENDING')
    expect(result).toBe('New draft text.')
  })
})
