const mockOutboundGetById = jest.fn()
const mockOutboundUpdateStatus = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({
  getById: mockOutboundGetById,
  updateStatus: mockOutboundUpdateStatus,
}))

const mockInboundGetById = jest.fn()
const mockInboundUpdateStatus = jest.fn()
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({
  getById: mockInboundGetById,
  updateStatus: mockInboundUpdateStatus,
}))

const mockRowToOpportunityRaw = jest.fn()
jest.mock('../../../../src/services/agents/marketing/approver', () => ({ rowToOpportunityRaw: mockRowToOpportunityRaw }))

const mockPersistMatchResult = jest.fn()
const mockScoreOpportunityAsType = jest.fn()
const mockMatchPriorityFor = jest.fn()
jest.mock('../../../../src/services/agents/marketing/index', () => ({
  persistMatchResult: mockPersistMatchResult,
  matcher: {
    scoreOpportunityAsType: (...args: unknown[]) => mockScoreOpportunityAsType(...args),
    matchPriorityFor: (...args: unknown[]) => mockMatchPriorityFor(...args),
  },
}))

const mockRecordAction = jest.fn()
jest.mock('../../../../src/services/agents/pipeline/audit', () => ({ recordAction: mockRecordAction }))

import { promoteInbound, promoteOutbound } from '../../../../src/services/agents/pipeline/promote'
import { PipelineError } from '../../../../src/services/agents/pipeline/errors'

const ID = '11111111-1111-4111-8111-111111111111'

function outboundLead(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    qualification_status: 'REVIEW',
    qualification_score: 55,
    outreach_email: 'info@acme.nl',
    red_flags: ['SCORE_IN_REVIEW_BAND'],
    ...overrides,
  }
}

function inboundRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    match_status: 'REVIEW',
    match_score: 62,
    opportunity_type: 'inbound_freelance',
    red_flags: ['TYPE_UNCERTAIN'],
    match_summary: 'x [TYPE_UNCERTAIN: close call]',
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockOutboundUpdateStatus.mockResolvedValue(undefined)
  mockInboundUpdateStatus.mockResolvedValue(undefined)
  mockPersistMatchResult.mockResolvedValue(undefined)
  mockRecordAction.mockResolvedValue(undefined)
  mockMatchPriorityFor.mockImplementation((score: number) => (score >= 85 ? 'URGENT' : score >= 70 ? 'HIGH' : 'LOW'))
})

describe('promoteOutbound', () => {
  test('404 when the lead does not exist', async () => {
    mockOutboundGetById.mockResolvedValue(null)
    await expect(promoteOutbound(ID)).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  test('409 NOT_IN_REVIEW when qualification_status is not REVIEW', async () => {
    mockOutboundGetById.mockResolvedValue(outboundLead({ qualification_status: 'QUALIFIED' }))
    await expect(promoteOutbound(ID)).rejects.toMatchObject({ status: 409, code: 'NOT_IN_REVIEW' })
    expect(mockOutboundUpdateStatus).not.toHaveBeenCalled()
  })

  test('409 REQUIRES_REPROCESS for SITE_NOT_CONFIRMED, without changing anything', async () => {
    mockOutboundGetById.mockResolvedValue(outboundLead({ red_flags: ['SITE_NOT_CONFIRMED'], qualification_score: null }))
    await expect(promoteOutbound(ID)).rejects.toMatchObject({ status: 409, code: 'REQUIRES_REPROCESS' })
    expect(mockOutboundUpdateStatus).not.toHaveBeenCalled()
    expect(mockRecordAction).not.toHaveBeenCalled()
  })

  test('SCORE_IN_REVIEW_BAND promotes to QUALIFIED/MEDIUM with PENDING when an email is resolved', async () => {
    mockOutboundGetById.mockResolvedValue(outboundLead({ qualification_score: 55 }))

    const result = await promoteOutbound(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockOutboundUpdateStatus).toHaveBeenCalledWith(ID, 'qualification_status', 'QUALIFIED', {
      qualification_priority: 'MEDIUM',
      approval_status: 'PENDING',
    })
    expect(result).toEqual({ qualification_status: 'QUALIFIED', qualification_priority: 'MEDIUM', approval_status: 'PENDING', low_score_warning: false })
    expect(mockRecordAction).toHaveBeenCalledWith(expect.objectContaining({ kind: 'outbound', action: 'promote', actorEmail: 'marcelo@example.com' }))
  })

  test('score >= 75 promotes to HIGH priority', async () => {
    mockOutboundGetById.mockResolvedValue(outboundLead({ qualification_score: 80 }))
    const result = await promoteOutbound(ID)
    expect(result.qualification_priority).toBe('HIGH')
  })

  test('no resolved email -> NEEDS_MANUAL_EMAIL instead of PENDING', async () => {
    mockOutboundGetById.mockResolvedValue(outboundLead({ outreach_email: null }))
    const result = await promoteOutbound(ID)
    expect(result.approval_status).toBe('NEEDS_MANUAL_EMAIL')
  })

  test('NON_EU_OPERATING_COUNTRY below 50 is promotable, flagged with low_score_warning', async () => {
    mockOutboundGetById.mockResolvedValue(outboundLead({ qualification_score: 43, red_flags: ['NON_EU_OPERATING_COUNTRY:US'] }))
    const result = await promoteOutbound(ID)
    expect(result.low_score_warning).toBe(true)
    expect(result.qualification_priority).toBe('MEDIUM')
  })
})

describe('promoteInbound', () => {
  test('404 when the opportunity does not exist', async () => {
    mockInboundGetById.mockResolvedValue(null)
    await expect(promoteInbound(ID)).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  test('409 NOT_IN_REVIEW when match_status is not REVIEW', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ match_status: 'MATCH' }))
    await expect(promoteInbound(ID)).rejects.toMatchObject({ status: 409, code: 'NOT_IN_REVIEW' })
  })

  test('400 OPPORTUNITY_TYPE_REQUIRED when TYPE_UNCERTAIN and no type given', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow())
    await expect(promoteInbound(ID)).rejects.toMatchObject({ status: 400, code: 'OPPORTUNITY_TYPE_REQUIRED' })
    expect(mockScoreOpportunityAsType).not.toHaveBeenCalled()
  })

  test('not TYPE_UNCERTAIN and no type given: uses the stored type, no re-score', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ red_flags: [], match_summary: 'Strong fit.', match_score: 72 }))
    mockMatchPriorityFor.mockReturnValue('HIGH')

    const result = await promoteInbound(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockScoreOpportunityAsType).not.toHaveBeenCalled()
    expect(mockInboundUpdateStatus).toHaveBeenCalledWith(ID, 'match_status', 'MATCH')
    expect(mockInboundUpdateStatus).toHaveBeenCalledWith(ID, 'match_priority', 'HIGH')
    expect(result).toEqual({ rescored: false, match_status: 'MATCH', match_priority: 'HIGH' })
  })

  test('same type explicitly confirmed (TYPE_UNCERTAIN case): no re-score', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ opportunity_type: 'inbound_freelance' }))

    const result = await promoteInbound(ID, { opportunityType: 'inbound_freelance' })

    expect(mockScoreOpportunityAsType).not.toHaveBeenCalled()
    expect(result.rescored).toBe(false)
  })

  test('different type: re-scores, persists opportunity_type + match result, returns rescored:true', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ opportunity_type: 'inbound_freelance' }))
    const raw = { title: 'x' }
    mockRowToOpportunityRaw.mockReturnValue(raw)
    mockScoreOpportunityAsType.mockResolvedValue({ status: 'MATCH', score: 78, priority: 'HIGH' })

    const result = await promoteInbound(ID, { opportunityType: 'inbound_employment' })

    expect(mockScoreOpportunityAsType).toHaveBeenCalledWith(raw, 'inbound_employment')
    expect(mockInboundUpdateStatus).toHaveBeenCalledWith(ID, 'opportunity_type', 'inbound_employment')
    expect(mockPersistMatchResult).toHaveBeenCalledWith(ID, expect.objectContaining({ status: 'MATCH', score: 78 }))
    expect(result).toEqual({ rescored: true, outcome: 'MATCH', match_priority: 'HIGH' })
  })

  test('re-score lands REJECTED: 200-shaped result, not an error', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ opportunity_type: 'inbound_freelance' }))
    mockScoreOpportunityAsType.mockResolvedValue({ status: 'REJECTED', score: 20, priority: null })

    const result = await promoteInbound(ID, { opportunityType: 'inbound_employment' })

    expect(result).toEqual({ rescored: true, outcome: 'REJECTED' })
  })

  test('re-score lands back in the review band: rescored:true, outcome REVIEW', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ opportunity_type: 'inbound_freelance' }))
    mockScoreOpportunityAsType.mockResolvedValue({ status: 'REVIEW', score: 45, priority: null })

    const result = await promoteInbound(ID, { opportunityType: 'inbound_employment' })

    expect(result).toEqual({ rescored: true, outcome: 'REVIEW' })
  })
})
