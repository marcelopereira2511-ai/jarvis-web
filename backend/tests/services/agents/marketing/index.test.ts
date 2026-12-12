// M3-A5 — fetchAndMatch/generateProposal/approveProposal orchestration.
// Every stage module is mocked; this file only exercises index.ts's own
// sequencing, persistence calls, and error containment — each stage's own
// logic is covered by its own test file (remotive.test.ts, matcher.test.ts,
// drafter.test.ts, approver.test.ts).

const mockFetchOpportunities = jest.fn()
const mockFetchOpportunitiesFiltered = jest.fn()
const mockGetQuotaStatus = jest.fn()
jest.mock('../../../../src/services/agents/marketing/adapters/remotive', () => ({
  fetchOpportunities: mockFetchOpportunities,
  fetchOpportunitiesFiltered: mockFetchOpportunitiesFiltered,
  getQuotaStatus: mockGetQuotaStatus,
}))

const mockEmit = jest.fn()
jest.mock('../../../../src/socket', () => ({
  getIo: () => ({ emit: mockEmit }),
}))

const mockFilterNew = jest.fn()
jest.mock('../../../../src/services/agents/marketing/deduplicator', () => ({
  filterNew: mockFilterNew,
}))

const mockScoreOpportunity = jest.fn()
jest.mock('../../../../src/services/agents/marketing/matcher', () => ({
  scoreOpportunity: mockScoreOpportunity,
}))

const mockDraftGenerateProposal = jest.fn()
jest.mock('../../../../src/services/agents/marketing/drafter', () => ({
  generateProposal: mockDraftGenerateProposal,
}))

const mockDraftGenerateApplicationPackage = jest.fn()
jest.mock('../../../../src/services/agents/marketing/employmentDrafter', () => ({
  generateApplicationPackage: mockDraftGenerateApplicationPackage,
}))

const mockApproverApprove = jest.fn()
const mockRowToOpportunityRaw = jest.fn()
jest.mock('../../../../src/services/agents/marketing/approver', () => ({
  approve: mockApproverApprove,
  rowToOpportunityRaw: mockRowToOpportunityRaw,
}))

const mockGetById = jest.fn()
const mockSaveOpportunities = jest.fn()
const mockUpdateStatus = jest.fn()
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({
  getById: mockGetById,
  saveOpportunities: mockSaveOpportunities,
  updateStatus: mockUpdateStatus,
}))

import { fetchAndMatch, generateProposal, generateApplicationPackage, approveProposal } from '../../../../src/services/agents/marketing/index'
import type { OpportunityRaw, OpportunityRow, MatchStatus } from '../../../../src/services/agents/marketing/tracker'

function rawJob(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-1',
    original_url: 'https://remotive.com/remote-jobs/rm-1',
    title: 'Freelance n8n Automation Engineer',
    description_raw: 'Build automation workflows using n8n and Supabase.',
    posted_at: new Date(),
    budget: { type: 'fixed', amount: 5000, currency: 'EUR', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
    ...overrides,
  }
}

function matchResult(overrides: Record<string, unknown> = {}) {
  return {
    status: 'MATCH',
    score: 78,
    priority: 'HIGH',
    hard_filter_triggered: null,
    score_breakdown: { technical_fit: 34, commercial_fit: 20, operational_fit: 16, strategic_fit: 8 },
    match_summary: 'Strong fit.',
    fit_rationale: 'Core stack overlap.',
    red_flags: [],
    keyword_bump: { keywords_matched: ['n8n'], points_added: 2 },
    opportunity_type: 'inbound_freelance',
    ...overrides,
  }
}

function row(overrides: Partial<OpportunityRow> = {}): OpportunityRow {
  return {
    id: 'opp-1',
    created_at: 'x',
    updated_at: 'x',
    platform: 'remotive',
    platform_job_id: 'rm-1',
    original_url: 'https://remotive.com/remote-jobs/rm-1',
    title: 'Freelance n8n Automation Engineer',
    description_raw: 'Build automation workflows using n8n and Supabase.',
    posted_at: 'x',
    fetched_at: 'x',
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
    match_status: 'MATCH' as MatchStatus,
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
    match_summary: 'Strong fit.',
    fit_rationale: 'Core stack overlap.',
    red_flags: [],
    proposal_draft: null,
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
  mockFetchOpportunities.mockReset()
  mockFetchOpportunitiesFiltered.mockReset()
  mockGetQuotaStatus.mockReset().mockResolvedValue({ used: 1, limit: 4, resets_at: null })
  mockEmit.mockReset()
  mockFilterNew.mockReset()
  mockScoreOpportunity.mockReset()
  mockDraftGenerateProposal.mockReset()
  mockDraftGenerateApplicationPackage.mockReset()
  mockApproverApprove.mockReset()
  mockRowToOpportunityRaw.mockReset()
  mockGetById.mockReset()
  mockSaveOpportunities.mockReset()
  mockUpdateStatus.mockReset().mockResolvedValue(undefined)
})

describe('fetchAndMatch', () => {
  test('skips an unsupported platform with a log, not a crash, and still processes remotive', async () => {
    mockFetchOpportunities.mockResolvedValue([rawJob()])
    mockFilterNew.mockResolvedValue([rawJob()])
    mockScoreOpportunity.mockResolvedValue(matchResult())
    mockSaveOpportunities.mockResolvedValue([row()])
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})

    const summary = await fetchAndMatch({ platforms: ['remotive', 'linkedin'], keywords: ['n8n'] })

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('linkedin'))
    expect(mockFetchOpportunities).toHaveBeenCalledTimes(1) // only for 'remotive'
    expect(summary.total_fetched).toBe(1)
    logSpy.mockRestore()
  })

  test('fetches, dedupes, scores, and saves — computing the correct summary counts', async () => {
    const jobs = [rawJob({ platform_job_id: 'rm-1' }), rawJob({ platform_job_id: 'rm-2' }), rawJob({ platform_job_id: 'rm-3' })]
    mockFetchOpportunities.mockResolvedValue(jobs)
    mockFilterNew.mockResolvedValue(jobs) // none deduped away
    mockScoreOpportunity
      .mockResolvedValueOnce(matchResult({ status: 'MATCH', priority: 'URGENT', score: 90 }))
      .mockResolvedValueOnce(matchResult({ status: 'MATCH', priority: 'LOW', score: 55 }))
      .mockResolvedValueOnce(matchResult({ status: 'REJECTED', priority: null, score: 20 }))
    mockSaveOpportunities.mockResolvedValue([row({ id: 'opp-1' }), row({ id: 'opp-2' }), row({ id: 'opp-3' })])

    const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(summary).toEqual({ total_fetched: 3, total_matched: 2, urgent: 1, high: 0, low: 1 })
  })

  test('passes keyword_bump fields on the raw opportunity into saveOpportunities (set at insert, not via updateStatus)', async () => {
    mockFetchOpportunities.mockResolvedValue([rawJob()])
    mockFilterNew.mockResolvedValue([rawJob()])
    mockScoreOpportunity.mockResolvedValue(matchResult({ keyword_bump: { keywords_matched: ['n8n', 'claude'], points_added: 4 } }))
    mockSaveOpportunities.mockResolvedValue([row()])

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(mockSaveOpportunities).toHaveBeenCalledWith([
      expect.objectContaining({ keyword_bump_matched: ['n8n', 'claude'], keyword_bump_points: 4 }),
    ])
    // Not set via updateStatus — already in the insert payload above.
    expect(mockUpdateStatus).not.toHaveBeenCalledWith(expect.anything(), 'keyword_bump_matched', expect.anything())
  })

  test('persists every MatchResult field onto the correct row by id (index-correlated)', async () => {
    mockFetchOpportunities.mockResolvedValue([rawJob()])
    mockFilterNew.mockResolvedValue([rawJob()])
    mockScoreOpportunity.mockResolvedValue(matchResult())
    mockSaveOpportunities.mockResolvedValue([row({ id: 'opp-42' })])

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'match_status', 'MATCH')
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'match_score', 78)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'match_priority', 'HIGH')
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'hard_filter_triggered', null)
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'opp-42',
      'score_breakdown',
      { technical_fit: 34, commercial_fit: 20, operational_fit: 16, strategic_fit: 8 }
    )
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_technical', 34)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_commercial', 20)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_operational', 16)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_strategic', 8)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'match_summary', 'Strong fit.')
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'fit_rationale', 'Core stack overlap.')
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'red_flags', [])
  })

  test('attaches opportunity_type to the pre-insert row (set at insert, not via updateStatus)', async () => {
    mockFetchOpportunities.mockResolvedValue([rawJob()])
    mockFilterNew.mockResolvedValue([rawJob()])
    mockScoreOpportunity.mockResolvedValue(matchResult({ opportunity_type: 'inbound_employment' }))
    mockSaveOpportunities.mockResolvedValue([row()])

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(mockSaveOpportunities).toHaveBeenCalledWith([expect.objectContaining({ opportunity_type: 'inbound_employment' })])
    expect(mockUpdateStatus).not.toHaveBeenCalledWith(expect.anything(), 'opportunity_type', expect.anything())
  })

  test('inbound_employment results skip the 4 legacy score_* columns (score_breakdown keys do not map onto them)', async () => {
    mockFetchOpportunities.mockResolvedValue([rawJob()])
    mockFilterNew.mockResolvedValue([rawJob()])
    mockScoreOpportunity.mockResolvedValue(
      matchResult({
        opportunity_type: 'inbound_employment',
        score_breakdown: { role_fit: 25, skills_fit: 20, seniority_fit: 12, eligibility_language_fit: 10, strategic_fit: 10 },
      })
    )
    mockSaveOpportunities.mockResolvedValue([row({ id: 'opp-42' })])

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'opp-42',
      'score_breakdown',
      { role_fit: 25, skills_fit: 20, seniority_fit: 12, eligibility_language_fit: 10, strategic_fit: 10 }
    )
    expect(mockUpdateStatus).not.toHaveBeenCalledWith(expect.anything(), 'score_technical', expect.anything())
    expect(mockUpdateStatus).not.toHaveBeenCalledWith(expect.anything(), 'score_commercial', expect.anything())
    expect(mockUpdateStatus).not.toHaveBeenCalledWith(expect.anything(), 'score_operational', expect.anything())
    expect(mockUpdateStatus).not.toHaveBeenCalledWith(expect.anything(), 'score_strategic', expect.anything())
  })

  test('a hard-filtered result (null score_breakdown) persists null for every score_* field', async () => {
    mockFetchOpportunities.mockResolvedValue([rawJob()])
    mockFilterNew.mockResolvedValue([rawJob()])
    mockScoreOpportunity.mockResolvedValue(
      matchResult({ status: 'REJECTED', priority: null, score: null, hard_filter_triggered: 'H6', score_breakdown: null })
    )
    mockSaveOpportunities.mockResolvedValue([row({ id: 'opp-42' })])

    await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_technical', null)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_commercial', null)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_operational', null)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-42', 'score_strategic', null)
  })

  test('a scoring failure on one opportunity is logged and excluded, not thrown', async () => {
    const jobs = [rawJob({ platform_job_id: 'rm-1' }), rawJob({ platform_job_id: 'rm-2' })]
    mockFetchOpportunities.mockResolvedValue(jobs)
    mockFilterNew.mockResolvedValue(jobs)
    mockScoreOpportunity
      .mockRejectedValueOnce(new Error('Sonnet timeout'))
      .mockResolvedValueOnce(matchResult())
    mockSaveOpportunities.mockResolvedValue([row({ id: 'opp-2' })])
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(summary.total_matched).toBe(1)
    // Only the surviving opportunity was ever saved.
    expect(mockSaveOpportunities).toHaveBeenCalledWith([expect.objectContaining({ platform_job_id: 'rm-2' })])
    errorSpy.mockRestore()
  })

  test('empty fetch/dedupe result produces an all-zero summary without crashing', async () => {
    mockFetchOpportunities.mockResolvedValue([])
    mockFilterNew.mockResolvedValue([])
    mockSaveOpportunities.mockResolvedValue([])

    const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

    expect(summary).toEqual({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0 })
    expect(mockScoreOpportunity).not.toHaveBeenCalled()
  })

  describe('MAX_SCORED_PER_RUN (etapa 1c) — per-run scoring cap', () => {
    function jobsWithPostedAt(count: number): OpportunityRaw[] {
      return Array.from({ length: count }, (_, i) =>
        rawJob({ platform_job_id: `rm-${i}`, posted_at: new Date(2026, 0, i + 1) }) // rm-0 is oldest, last index is most recent
      )
    }

    test('19 new opportunities: under the cap, none deferred', async () => {
      const jobs = jobsWithPostedAt(19)
      mockFetchOpportunities.mockResolvedValue(jobs)
      mockFilterNew.mockResolvedValue(jobs)
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue(jobs.map((_, i) => row({ id: `opp-${i}` })))

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockScoreOpportunity).toHaveBeenCalledTimes(19)
      expect(mockSaveOpportunities.mock.calls[0][0]).toHaveLength(19)
      expect(summary).not.toHaveProperty('capped')
      expect(summary).not.toHaveProperty('deferred_count')
    })

    test('20 new opportunities: exactly at the cap, none deferred', async () => {
      const jobs = jobsWithPostedAt(20)
      mockFetchOpportunities.mockResolvedValue(jobs)
      mockFilterNew.mockResolvedValue(jobs)
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue(jobs.map((_, i) => row({ id: `opp-${i}` })))

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockScoreOpportunity).toHaveBeenCalledTimes(20)
      expect(mockSaveOpportunities.mock.calls[0][0]).toHaveLength(20)
      expect(summary).not.toHaveProperty('capped')
      expect(summary).not.toHaveProperty('deferred_count')
    })

    test('21 new opportunities: the oldest (by posted_at) is deferred — never scored, never saved', async () => {
      const jobs = jobsWithPostedAt(21) // rm-0 is the oldest, so it's the one that must be deferred
      mockFetchOpportunities.mockResolvedValue(jobs)
      mockFilterNew.mockResolvedValue(jobs)
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue(Array.from({ length: 20 }, (_, i) => row({ id: `opp-${i}` })))

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockScoreOpportunity).toHaveBeenCalledTimes(20)
      expect(mockSaveOpportunities.mock.calls[0][0]).toHaveLength(20)
      expect(summary.capped).toBe(true)
      expect(summary.deferred_count).toBe(1)

      const scoredJobIds = mockScoreOpportunity.mock.calls.map(([opportunity]) => opportunity.platform_job_id)
      expect(scoredJobIds).not.toContain('rm-0')
      const savedJobIds = (mockSaveOpportunities.mock.calls[0][0] as OpportunityRaw[]).map(o => o.platform_job_id)
      expect(savedJobIds).not.toContain('rm-0')
    })

    test('over the cap: a null posted_at sorts last, so it is the one deferred', async () => {
      const dated = jobsWithPostedAt(20) // rm-0..rm-19, all with a real posted_at
      const undated = rawJob({ platform_job_id: 'rm-undated', posted_at: null })
      const jobs = [...dated, undated]
      mockFetchOpportunities.mockResolvedValue(jobs)
      mockFilterNew.mockResolvedValue(jobs)
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue(Array.from({ length: 20 }, (_, i) => row({ id: `opp-${i}` })))

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      const scoredJobIds = mockScoreOpportunity.mock.calls.map(([opportunity]) => opportunity.platform_job_id)
      expect(scoredJobIds).not.toContain('rm-undated')
      expect(scoredJobIds).toContain('rm-0') // every dated one still made it in over the single undated one
    })
  })

  describe('categories (etapa 1c) — additive, keywords-only calls unaffected', () => {
    test('categories given: uses fetchOpportunitiesFiltered instead of fetchOpportunities', async () => {
      mockFetchOpportunitiesFiltered.mockResolvedValue([rawJob()])
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])

      await fetchAndMatch({ platforms: ['remotive'], categories: ['Artificial Intelligence'] })

      expect(mockFetchOpportunitiesFiltered).toHaveBeenCalledWith(['Artificial Intelligence'], {}, undefined, expect.any(Function))
      expect(mockFetchOpportunities).not.toHaveBeenCalled()
    })

    test('keywords-only calls (no categories field at all) are byte-for-byte unchanged', async () => {
      mockFetchOpportunities.mockResolvedValue([rawJob()])
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockFetchOpportunities).toHaveBeenCalledWith(['n8n'], {}, undefined, expect.any(Function))
      expect(mockFetchOpportunitiesFiltered).not.toHaveBeenCalled()
      expect(summary).toEqual({ total_fetched: 1, total_matched: 1, urgent: 0, high: 1, low: 0 })
      expect(summary).not.toHaveProperty('cancelled')
    })
  })

  describe('WebSocket events (etapa 1c commit 8): marketing_pipeline_start/opportunity_processed/complete', () => {
    test('marketing_pipeline_start fires before anything is fetched, with seed info', async () => {
      mockFetchOpportunities.mockResolvedValue([])
      mockFilterNew.mockResolvedValue([])
      mockSaveOpportunities.mockResolvedValue([])

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n', 'automation'] })

      expect(mockEmit).toHaveBeenCalledWith(
        'marketing_pipeline_start',
        expect.objectContaining({ platforms: ['remotive'], seedTerms: 2, seedMode: 'keywords' })
      )
    })

    test('marketing_pipeline_start reports seedMode "categories" when categories are given', async () => {
      mockFetchOpportunitiesFiltered.mockResolvedValue([])
      mockFilterNew.mockResolvedValue([])
      mockSaveOpportunities.mockResolvedValue([])

      await fetchAndMatch({ platforms: ['remotive'], categories: ['software-dev'] })

      expect(mockEmit).toHaveBeenCalledWith('marketing_pipeline_start', expect.objectContaining({ seedTerms: 1, seedMode: 'categories' }))
    })

    test('marketing_opportunity_processed fires once per scored opportunity, with type/status/score', async () => {
      mockFetchOpportunities.mockResolvedValue([rawJob()])
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult({ opportunity_type: 'inbound_freelance', status: 'MATCH', score: 78, priority: 'HIGH' }))
      mockSaveOpportunities.mockResolvedValue([row()])

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockEmit).toHaveBeenCalledWith(
        'marketing_opportunity_processed',
        expect.objectContaining({ platform: 'remotive', opportunityType: 'inbound_freelance', status: 'MATCH', score: 78, priority: 'HIGH' })
      )
    })

    test('marketing_opportunity_processed does not fire for an opportunity whose scoring itself threw', async () => {
      const jobs = [rawJob({ platform_job_id: 'rm-1' }), rawJob({ platform_job_id: 'rm-2' })]
      mockFetchOpportunities.mockResolvedValue(jobs)
      mockFilterNew.mockResolvedValue(jobs)
      mockScoreOpportunity.mockRejectedValueOnce(new Error('Sonnet timeout')).mockResolvedValueOnce(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      const processedCalls = mockEmit.mock.calls.filter(call => call[0] === 'marketing_opportunity_processed')
      expect(processedCalls).toHaveLength(1)
      errorSpy.mockRestore()
    })

    test('marketing_pipeline_complete carries the counts and the Remotive quota_remaining', async () => {
      mockFetchOpportunities.mockResolvedValue([rawJob()])
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult({ status: 'MATCH', priority: 'HIGH' }))
      mockSaveOpportunities.mockResolvedValue([row()])
      mockGetQuotaStatus.mockResolvedValue({ used: 3, limit: 4, resets_at: null })

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockEmit).toHaveBeenCalledWith(
        'marketing_pipeline_complete',
        expect.objectContaining({ total_fetched: 1, total_matched: 1, high: 1, quota_remaining: 1 })
      )
    })

    test('marketing_pipeline_complete omits quota_remaining (not a crash) when the quota read fails', async () => {
      mockFetchOpportunities.mockResolvedValue([])
      mockFilterNew.mockResolvedValue([])
      mockSaveOpportunities.mockResolvedValue([])
      mockGetQuotaStatus.mockRejectedValue(new Error('permission denied'))
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(summary).toEqual({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0 })
      const completeCall = mockEmit.mock.calls.find(call => call[0] === 'marketing_pipeline_complete')
      expect(completeCall?.[1]).not.toHaveProperty('quota_remaining')
      errorSpy.mockRestore()
    })

    test('run_id, when given, is on all three events; omitted, none carry the key at all', async () => {
      mockFetchOpportunities.mockResolvedValue([rawJob()])
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], runId: 'run-42' })

      expect(mockEmit).toHaveBeenCalledWith('marketing_pipeline_start', expect.objectContaining({ run_id: 'run-42' }))
      expect(mockEmit).toHaveBeenCalledWith('marketing_opportunity_processed', expect.objectContaining({ run_id: 'run-42' }))
      expect(mockEmit).toHaveBeenCalledWith('marketing_pipeline_complete', expect.objectContaining({ run_id: 'run-42' }))

      mockEmit.mockClear()
      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })
      for (const call of mockEmit.mock.calls) expect(call[1] as Record<string, unknown>).not.toHaveProperty('run_id')
    })
  })

  describe('shouldCancel — cooperative cancellation (etapa 1c)', () => {
    test('omitted: every opportunity is fetched and scored exactly as before, no cancelled field', async () => {
      const jobs = [rawJob({ platform_job_id: 'rm-1' }), rawJob({ platform_job_id: 'rm-2' })]
      mockFetchOpportunities.mockResolvedValue(jobs)
      mockFilterNew.mockResolvedValue(jobs)
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row({ id: 'opp-1' }), row({ id: 'opp-2' })])

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockScoreOpportunity).toHaveBeenCalledTimes(2)
      expect(summary).not.toHaveProperty('cancelled')
    })

    test('true from the start: scores nothing, saves nothing, summary is all-zero plus cancelled:true', async () => {
      const jobs = [rawJob({ platform_job_id: 'rm-1' }), rawJob({ platform_job_id: 'rm-2' })]
      mockFetchOpportunities.mockResolvedValue([])
      mockFilterNew.mockResolvedValue(jobs)
      mockSaveOpportunities.mockResolvedValue([])

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], shouldCancel: () => true })

      expect(mockScoreOpportunity).not.toHaveBeenCalled()
      expect(summary).toEqual({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0, cancelled: true })
    })

    test('flips true mid-scoring: the opportunity already being scored finishes, the next one never starts', async () => {
      const jobs = [rawJob({ platform_job_id: 'rm-1' }), rawJob({ platform_job_id: 'rm-2' }), rawJob({ platform_job_id: 'rm-3' })]
      mockFetchOpportunities.mockResolvedValue(jobs)
      mockFilterNew.mockResolvedValue(jobs)
      let cancelled = false
      mockScoreOpportunity.mockImplementationOnce(async () => {
        cancelled = true
        return matchResult()
      })
      mockSaveOpportunities.mockResolvedValue([row({ id: 'opp-1' })])

      const summary = await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], shouldCancel: () => cancelled })

      expect(mockScoreOpportunity).toHaveBeenCalledTimes(1) // rm-1 finished; rm-2/rm-3 never scored
      expect(summary.cancelled).toBe(true)
      // Only the one already-scored opportunity was saved — persistence of already-paid-for
      // work is never interrupted mid-batch.
      expect(mockSaveOpportunities).toHaveBeenCalledWith([expect.objectContaining({ platform_job_id: 'rm-1' })])
    })

    test('is forwarded to fetchOpportunities so it can stop before the next platform request', async () => {
      mockFetchOpportunities.mockResolvedValue([])
      mockFilterNew.mockResolvedValue([])
      mockSaveOpportunities.mockResolvedValue([])
      const shouldCancel = () => false

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], shouldCancel })

      expect(mockFetchOpportunities).toHaveBeenCalledWith(['n8n'], {}, shouldCancel, expect.any(Function))
    })
  })

  describe('FunnelCounts (etapa 1c commit 3)', () => {
    test('onFunnel receives the fetch stage counts plus new_after_dedup and scored', async () => {
      mockFetchOpportunities.mockImplementation(async (..._args: unknown[]) => {
        const onFetchStages = _args[3] as (s: unknown) => void
        onFetchStages?.({ fetched: 5, after_job_type: 4, after_category: 4, after_title: 4 })
        return [rawJob()]
      })
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])
      const onFunnel = jest.fn()

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

      expect(onFunnel).toHaveBeenCalledWith({
        fetched: 5,
        after_job_type: 4,
        after_category: 4,
        after_title: 4,
        new_after_dedup: 1,
        scored: 1,
      }, expect.any(Object))
    })

    test('marketing_pipeline_complete carries the same funnel object unconditionally', async () => {
      mockFetchOpportunities.mockImplementation(async (..._args: unknown[]) => {
        const onFetchStages = _args[3] as (s: unknown) => void
        onFetchStages?.({ fetched: 2, after_job_type: 2, after_category: 2, after_title: 2 })
        return [rawJob()]
      })
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })

      expect(mockEmit).toHaveBeenCalledWith(
        'marketing_pipeline_complete',
        expect.objectContaining({
          funnel: { fetched: 2, after_job_type: 2, after_category: 2, after_title: 2, new_after_dedup: 1, scored: 1 },
        })
      )
    })

    test('category_mismatch: true when after_job_type > 0 and after_category === 0', async () => {
      mockFetchOpportunitiesFiltered.mockImplementation(async (..._args: unknown[]) => {
        const onFetchStages = _args[3] as (s: unknown) => void
        onFetchStages?.({ fetched: 4, after_job_type: 3, after_category: 0, after_title: 0 })
        return []
      })
      mockFilterNew.mockResolvedValue([])
      mockSaveOpportunities.mockResolvedValue([])
      const onFunnel = jest.fn()

      await fetchAndMatch({ platforms: ['remotive'], categories: ['Nonexistent Category'], onFunnel })

      expect(onFunnel).toHaveBeenCalledWith(expect.objectContaining({ category_mismatch: true }), expect.any(Object))
    })

    test('category_mismatch is omitted when after_category > 0', async () => {
      mockFetchOpportunitiesFiltered.mockImplementation(async (..._args: unknown[]) => {
        const onFetchStages = _args[3] as (s: unknown) => void
        onFetchStages?.({ fetched: 4, after_job_type: 3, after_category: 2, after_title: 1 })
        return [rawJob()]
      })
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])
      const onFunnel = jest.fn()

      await fetchAndMatch({ platforms: ['remotive'], categories: ['Software Development'], onFunnel })

      expect(onFunnel.mock.calls[0][0]).not.toHaveProperty('category_mismatch')
    })

    test('category_mismatch is never true for a keywords-only run (after_category always equals after_job_type)', async () => {
      mockFetchOpportunities.mockImplementation(async (..._args: unknown[]) => {
        const onFetchStages = _args[3] as (s: unknown) => void
        onFetchStages?.({ fetched: 0, after_job_type: 0, after_category: 0, after_title: 0 })
        return []
      })
      mockFilterNew.mockResolvedValue([])
      mockSaveOpportunities.mockResolvedValue([])
      const onFunnel = jest.fn()

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

      expect(onFunnel.mock.calls[0][0]).not.toHaveProperty('category_mismatch')
    })

    test('capped/deferred_count on the funnel mirror the summary\'s own fields', async () => {
      const jobs = Array.from({ length: 21 }, (_, i) => rawJob({ platform_job_id: `rm-${i}`, posted_at: new Date(2026, 0, i + 1) }))
      mockFetchOpportunities.mockImplementation(async (..._args: unknown[]) => {
        const onFetchStages = _args[3] as (s: unknown) => void
        onFetchStages?.({ fetched: 21, after_job_type: 21, after_category: 21, after_title: 21 })
        return jobs
      })
      mockFilterNew.mockResolvedValue(jobs)
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue(Array.from({ length: 20 }, (_, i) => row({ id: `opp-${i}` })))
      const onFunnel = jest.fn()

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

      const funnel = onFunnel.mock.calls[0][0]
      expect(funnel.capped).toBe(true)
      expect(funnel.deferred_count).toBe(1)
      expect(funnel.new_after_dedup).toBe(21)
      expect(funnel.scored).toBe(20)
    })

    test('omitted onFunnel does not throw — a true no-op', async () => {
      mockFetchOpportunities.mockResolvedValue([rawJob()])
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])

      await expect(fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'] })).resolves.toBeDefined()
    })

    test('quota_blocked: true on the funnel when the adapter reports a blocked fetch', async () => {
      mockFetchOpportunities.mockImplementation(async (..._args: unknown[]) => {
        const onFetchStages = _args[3] as (s: unknown) => void
        onFetchStages?.({ fetched: 0, after_job_type: 0, after_category: 0, after_title: 0, quota_blocked: true })
        return []
      })
      mockFilterNew.mockResolvedValue([])
      mockSaveOpportunities.mockResolvedValue([])
      const onFunnel = jest.fn()

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

      expect(onFunnel).toHaveBeenCalledWith(expect.objectContaining({ quota_blocked: true }), expect.any(Object))
    })

    test('quota_blocked is omitted from the funnel when nothing was blocked', async () => {
      mockFetchOpportunities.mockResolvedValue([rawJob()])
      mockFilterNew.mockResolvedValue([rawJob()])
      mockScoreOpportunity.mockResolvedValue(matchResult())
      mockSaveOpportunities.mockResolvedValue([row()])
      const onFunnel = jest.fn()

      await fetchAndMatch({ platforms: ['remotive'], keywords: ['n8n'], onFunnel })

      expect(onFunnel.mock.calls[0][0]).not.toHaveProperty('quota_blocked')
    })
  })
})

describe('generateProposal', () => {
  test('throws a clear error when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(generateProposal('missing')).rejects.toThrow('no opportunity found')
  })

  test('throws when match_status is not MATCH', async () => {
    mockGetById.mockResolvedValue(row({ match_status: 'PENDING' }))
    await expect(generateProposal('opp-1')).rejects.toThrow(/match_status is "PENDING"/)
    expect(mockDraftGenerateProposal).not.toHaveBeenCalled()
  })

  test('throws for inbound_employment even when MATCH — no automatic drafter for employment yet', async () => {
    mockGetById.mockResolvedValue(row({ opportunity_type: 'inbound_employment' }))
    await expect(generateProposal('opp-1')).rejects.toThrow(/inbound_employment/)
    expect(mockDraftGenerateProposal).not.toHaveBeenCalled()
  })

  test('drafts, persists proposal_draft, and returns the proposal', async () => {
    // One shared instance, not two separate rawJob() calls: rawJob() stamps
    // `posted_at` with `new Date()`, so two independent calls are not
    // guaranteed equal down to the millisecond (this was flaky under load).
    const raw = rawJob()
    mockGetById.mockResolvedValue(row())
    mockRowToOpportunityRaw.mockReturnValue(raw)
    mockDraftGenerateProposal.mockResolvedValue({ draft: 'Hi there,\n\n...' })

    const result = await generateProposal('opp-1')

    expect(mockDraftGenerateProposal).toHaveBeenCalledWith(raw)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'proposal_draft', 'Hi there,\n\n...')
    expect(result).toEqual({ draft: 'Hi there,\n\n...' })
  })
})

describe('approveProposal', () => {
  test('is exactly approver.approve', () => {
    expect(approveProposal).toBe(mockApproverApprove)
  })
})

describe('generateApplicationPackage', () => {
  test('throws a clear error when the opportunity does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(generateApplicationPackage('missing')).rejects.toThrow('no opportunity found')
  })

  test('throws when match_status is not MATCH', async () => {
    mockGetById.mockResolvedValue(row({ opportunity_type: 'inbound_employment', match_status: 'PENDING' }))
    await expect(generateApplicationPackage('opp-1')).rejects.toThrow(/match_status is "PENDING"/)
    expect(mockDraftGenerateApplicationPackage).not.toHaveBeenCalled()
  })

  test('throws for inbound_freelance even when MATCH — application packages are employment-only', async () => {
    mockGetById.mockResolvedValue(row({ opportunity_type: 'inbound_freelance' }))
    await expect(generateApplicationPackage('opp-1')).rejects.toThrow(/not inbound_employment/)
    expect(mockDraftGenerateApplicationPackage).not.toHaveBeenCalled()
  })

  test('drafts, persists application_package, and returns the package', async () => {
    const raw = rawJob({ opportunity_type: 'inbound_employment' })
    const pkg = { cv_summary: 'Adapted summary.', cover_letter: 'Dear Hiring Team,...', typical_answers: [] }
    mockGetById.mockResolvedValue(row({ opportunity_type: 'inbound_employment' }))
    mockRowToOpportunityRaw.mockReturnValue(raw)
    mockDraftGenerateApplicationPackage.mockResolvedValue(pkg)

    const result = await generateApplicationPackage('opp-1')

    expect(mockDraftGenerateApplicationPackage).toHaveBeenCalledWith(raw)
    expect(mockUpdateStatus).toHaveBeenCalledWith('opp-1', 'application_package', pkg)
    expect(result).toEqual(pkg)
  })
})
