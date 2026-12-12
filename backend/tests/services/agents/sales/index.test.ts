// Sessão A6 — runSalesPipeline() and the approve/reject/edit/findPendingByCompany
// decision surface. Every stage module is mocked; this file only exercises the
// orchestration index.ts itself (sequencing, persistence calls, HUD events,
// error containment) — each stage's own logic is covered by its own test file.

const mockFetchCompaniesBySbi = jest.fn()
jest.mock('../../../../src/services/agents/sales/seeder', () => ({
  fetchCompaniesBySbi: mockFetchCompaniesBySbi,
}))

const mockScrapeWebsite = jest.fn()
const mockFindEmailViaTavily = jest.fn()
jest.mock('../../../../src/services/agents/sales/scraper', () => ({
  scrapeWebsite: mockScrapeWebsite,
  findEmailViaTavily: mockFindEmailViaTavily,
}))

const mockEnrichCompany = jest.fn()
jest.mock('../../../../src/services/agents/sales/enricher', () => ({
  enrichCompany: mockEnrichCompany,
}))

const mockQualifyLead = jest.fn()
jest.mock('../../../../src/services/agents/sales/qualifier', () => ({
  qualifyLead: mockQualifyLead,
}))

const mockDraftEmail = jest.fn()
jest.mock('../../../../src/services/agents/sales/drafter', () => ({
  draftEmail: mockDraftEmail,
}))

const mockIsEligibleForApproval = jest.fn()
const mockDecideApproval = jest.fn()
jest.mock('../../../../src/services/agents/sales/approver', () => ({
  isEligibleForApproval: mockIsEligibleForApproval,
  decideApproval: mockDecideApproval,
}))

const mockSaveLeads = jest.fn()
const mockUpdateStatus = jest.fn()
const mockCheckOptout = jest.fn()
const mockGetById = jest.fn()
const mockListPending = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({
  saveLeads: mockSaveLeads,
  updateStatus: mockUpdateStatus,
  checkOptout: mockCheckOptout,
  getById: mockGetById,
  listPending: mockListPending,
}))

const mockEmit = jest.fn()
jest.mock('../../../../src/socket', () => ({
  getIo: () => ({ emit: mockEmit }),
}))

// inferSectorFromSbi is pure (no I/O) — kept real via requireActual so seed
// construction from a mocked getConfig() still maps SBI codes correctly.
const mockGetConfig = jest.fn()
jest.mock('../../../../src/services/agents/sales/config', () => {
  const actual = jest.requireActual('../../../../src/services/agents/sales/config')
  return { ...actual, getConfig: mockGetConfig }
})

import {
  runSalesPipeline,
  findPendingByCompany,
  approve,
  reject,
  edit,
} from '../../../../src/services/agents/sales/index'
import type { LeadRow } from '../../../../src/services/agents/sales/tracker'

function row(overrides: Partial<LeadRow> = {}): LeadRow {
  return {
    id: 'lead-1',
    created_at: 'x',
    updated_at: 'x',
    source: 'openkvk',
    company_name: 'Pastiche Events',
    company_website: 'https://pasticheevent.com',
    company_linkedin: null,
    company_location: 'Amsterdam',
    company_country: 'NL',
    headcount_estimate: null,
    sector: null,
    sector_fit_category: 'events',
    kvk_number: 'kvk-1',
    sbi_code: '8230',
    qualification_status: 'PENDING',
    qualification_score: null,
    qualification_priority: null,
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
    outreach_email: null,
    email_draft: null,
    email_subject: null,
    gmail_draft_id: null,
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

const QUALIFIED_RESULT = {
  status: 'QUALIFIED' as const,
  score: 80,
  priority: 'HIGH' as const,
  hardFilterTriggered: null,
  scoreBreakdown: { operationalFit: 30, financialFit: 20, accessFit: 20, sectorFit: 10 },
  budgetConfidence: 'HIGH' as const,
  manualProcessIndicators: ['spreadsheet'],
  qualificationSummary: 'Great fit',
  painHypothesis: 'Manual coordination',
  suggestedAngle: 'Automate handoffs',
  redFlags: [],
}

const REJECTED_RESULT = {
  status: 'REJECTED' as const,
  score: 20,
  priority: null,
  hardFilterTriggered: null,
  scoreBreakdown: { operationalFit: 5, financialFit: 5, accessFit: 5, sectorFit: 5 },
  budgetConfidence: 'LOW' as const,
  manualProcessIndicators: [],
  qualificationSummary: 'Not a fit',
  painHypothesis: null,
  suggestedAngle: null,
  redFlags: [],
}

// The site-confirmation gate needs the page to mention the lead's own name, so
// this shared fixture names every company the tests below seed.
const SCRAPED = {
  rawText:
    'Pastiche Events, BigCorp NV, No Email BV, Form Only BV, Draft Fails BV, Crashes BV and Second Query BV: ' +
    'we manage events manually with spreadsheets',
  toolsMentioned: ['excel'],
  contactPageText: null,
  homepageReachable: true,
  emailAddress: 'jane@pasticheevent.com',
}

const ENRICHED = {
  headcountEstimate: '5-10',
  decisionMakerName: 'Jane Doe',
  decisionMakerTitle: 'Founder',
  decisionMakerLinkedin: 'https://linkedin.com/in/jane',
  companyLinkedinUrl: 'https://linkedin.com/company/pastiche',
  toolsMentioned: ['whatsapp'],
}

beforeEach(() => {
  jest.clearAllMocks()
  mockUpdateStatus.mockResolvedValue(undefined)
  mockScrapeWebsite.mockResolvedValue(SCRAPED)
  mockEnrichCompany.mockResolvedValue(ENRICHED)
  // Default: no email found via the fallback either — tests that want it
  // resolved override this explicitly. Most tests never hit this path at all
  // (SCRAPED already has an emailAddress, which short-circuits the fallback).
  mockFindEmailViaTavily.mockResolvedValue(null)
  // Default: config unreadable — every test that calls runSalesPipeline()
  // with explicit `seeds` never reaches loadSeedsFromConfig at all; the one
  // that calls it with no options at all (the "default seed" test) falls
  // back to DEFAULT_SEEDS exactly as before this config wiring existed.
  // Tests that want config-driven seeds override this explicitly.
  mockGetConfig.mockRejectedValue(new Error('sales_config table does not exist'))
})

describe('runSalesPipeline', () => {
  test('end-to-end: seeds, qualifies, drafts a QUALIFIED lead, and emits HUD events', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row()])
    mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)
    mockDraftEmail.mockResolvedValue({ subject: 'Hi Jane', body: 'Body text', email_address: 'jane@pasticheevent.com' })

    const result = await runSalesPipeline({
      seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events', limit: 5 }],
    })

    expect(mockFetchCompaniesBySbi).toHaveBeenCalledWith('8230', 'Amsterdam', 5)
    expect(mockSaveLeads).toHaveBeenCalledWith([
      expect.objectContaining({ companyName: 'Pastiche Events', sectorFitCategory: 'events' }),
    ])
    expect(mockQualifyLead).toHaveBeenCalledWith(expect.objectContaining({ name: 'Pastiche Events' }), mockCheckOptout)

    // Qualification persisted before drafting
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'lead-1', 'qualification_status', 'QUALIFIED',
      expect.objectContaining({ qualification_score: 80, decision_maker_name: 'Jane Doe' })
    )
    // Draft persisted (subject + body)
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'lead-1', 'approval_status', 'PENDING',
      { email_draft: 'Body text', email_subject: 'Hi Jane' }
    )

    expect(mockEmit).toHaveBeenCalledWith('sales_pipeline_start', expect.objectContaining({ seeds: 1 }))
    expect(mockEmit).toHaveBeenCalledWith('sales_lead_processed', expect.objectContaining({ companyName: 'Pastiche Events', status: 'QUALIFIED' }))
    expect(mockEmit).toHaveBeenCalledWith('sales_approval_pending', expect.objectContaining({ companyName: 'Pastiche Events' }))
    expect(mockEmit).toHaveBeenCalledWith('sales_pipeline_complete', expect.objectContaining({ seeded: 1, qualified: 1, rejected: 0, errors: 0 }))

    expect(result).toEqual({
      seeded: 1,
      processed: 1,
      qualified: 1,
      review: 0,
      rejected: 0,
      errors: 0,
      leads: [expect.objectContaining({ companyName: 'Pastiche Events', outcome: 'QUALIFIED', score: 80 })],
      configWarning: null,
    })
  })

  test('falls back to the built-in default seed (SBI 8230, Amsterdam) when config is unreadable', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([])

    await runSalesPipeline()

    expect(mockFetchCompaniesBySbi).toHaveBeenCalledWith('8230', 'Amsterdam', 10)
  })

  test('surfaces a visible configWarning (HUD events + result) when config is unreadable', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([])

    const result = await runSalesPipeline()

    expect(result.configWarning).toEqual(expect.stringContaining('sales_config table does not exist'))
    expect(mockEmit).toHaveBeenCalledWith(
      'sales_pipeline_start',
      expect.objectContaining({ configWarning: expect.stringContaining('sales_config table does not exist') })
    )
    expect(mockEmit).toHaveBeenCalledWith(
      'sales_pipeline_complete',
      expect.objectContaining({ configWarning: expect.stringContaining('sales_config table does not exist') })
    )
  })

  test('configWarning is null when an explicit seeds option is given, even with no config read at all', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([])

    const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(result.configWarning).toBeNull()
    expect(mockGetConfig).not.toHaveBeenCalled()
  })

  test('builds seeds from the persisted config when called with no explicit seeds', async () => {
    mockGetConfig.mockResolvedValue({
      sbiCodes: ['8230', '7820'],
      city: 'Rotterdam',
      limitPerRun: 25,
      cadencePerWeek: 10,
      updatedAt: '2026-09-01T00:00:00.000Z',
    })
    mockFetchCompaniesBySbi.mockResolvedValue([])

    await runSalesPipeline()

    expect(mockFetchCompaniesBySbi).toHaveBeenCalledWith('8230', 'Rotterdam', 25)
    expect(mockFetchCompaniesBySbi).toHaveBeenCalledWith('7820', 'Rotterdam', 25)
  })

  test('an explicit seeds option always wins over the persisted config', async () => {
    mockGetConfig.mockResolvedValue({ sbiCodes: ['9999'], city: 'Utrecht', limitPerRun: 3, cadencePerWeek: 5, updatedAt: 'x' })
    mockFetchCompaniesBySbi.mockResolvedValue([])

    await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events', limit: 10 }] })

    expect(mockFetchCompaniesBySbi).toHaveBeenCalledWith('8230', 'Amsterdam', 10)
    expect(mockGetConfig).not.toHaveBeenCalled()
  })

  test('a REJECTED lead is persisted but never drafted', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'BigCorp NV', kvk: 'kvk-2', website: 'https://bigcorp.example', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row({ id: 'lead-2', company_name: 'BigCorp NV' })])
    mockQualifyLead.mockResolvedValue(REJECTED_RESULT)

    const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(mockDraftEmail).not.toHaveBeenCalled()
    expect(result.qualified).toBe(0)
    expect(result.rejected).toBe(1)
    expect(result.leads[0]).toMatchObject({ outcome: 'REJECTED', companyName: 'BigCorp NV' })
  })

  test('a QUALIFIED lead with no resolved email is marked NEEDS_MANUAL_EMAIL, not left at the PENDING default', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'No Email BV', kvk: 'kvk-3', website: 'https://noemail.example', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row({ id: 'lead-3', company_name: 'No Email BV' })])
    mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, emailAddress: null })
    mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)

    const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(mockFindEmailViaTavily).toHaveBeenCalledWith('No Email BV', 'NL', 'https://pasticheevent.com')
    expect(mockDraftEmail).not.toHaveBeenCalled()
    expect(mockUpdateStatus).toHaveBeenCalledWith('lead-3', 'approval_status', 'NEEDS_MANUAL_EMAIL')
    expect(mockEmit).toHaveBeenCalledWith(
      'sales_approval_pending',
      expect.objectContaining({ leadId: 'lead-3', companyName: 'No Email BV', needsEmail: true })
    )
    expect(result.qualified).toBe(1)
    expect(result.errors).toBe(0)
    expect(result.leads[0]).toMatchObject({ outcome: 'QUALIFIED', error: expect.stringContaining('needs manual email') })
  })

  test('the Tavily email fallback is never called when the scraper already found an email', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row()])
    mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)
    mockDraftEmail.mockResolvedValue({ subject: 'Hi', body: 'Body', email_address: 'jane@pasticheevent.com' })

    await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(mockFindEmailViaTavily).not.toHaveBeenCalled()
  })

  test('the Tavily email fallback resolving an address lets a scrape-miss lead still get drafted', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'Form Only BV', kvk: 'kvk-3b', website: 'https://formonly.example', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row({ id: 'lead-3b', company_name: 'Form Only BV' })])
    mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, emailAddress: null })
    mockFindEmailViaTavily.mockResolvedValue('contact@formonly.example')
    mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)
    mockDraftEmail.mockResolvedValue({ subject: 'Hi', body: 'Body', email_address: 'contact@formonly.example' })

    const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(mockQualifyLead).toHaveBeenCalledWith(
      expect.objectContaining({ emailAddress: 'contact@formonly.example' }),
      mockCheckOptout
    )
    expect(mockDraftEmail).toHaveBeenCalled()
    expect(mockUpdateStatus).toHaveBeenCalledWith('lead-3b', 'approval_status', 'PENDING', { email_draft: 'Body', email_subject: 'Hi' })
    expect(result.leads[0]).toMatchObject({ outcome: 'QUALIFIED', error: undefined })
  })

  test('a drafting failure downgrades only that lead, keeping it QUALIFIED with the error recorded', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'Draft Fails BV', kvk: 'kvk-4', website: 'https://draftfails.example', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row({ id: 'lead-4', company_name: 'Draft Fails BV' })])
    mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)
    mockDraftEmail.mockRejectedValue(new Error('LLM returned invalid output'))

    const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(result.qualified).toBe(1)
    expect(result.errors).toBe(0)
    expect(result.leads[0]).toMatchObject({ outcome: 'QUALIFIED', error: expect.stringContaining('invalid output') })
  })

  test('a lead that throws mid-processing becomes outcome ERROR without aborting the batch', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'Crashes BV', kvk: 'kvk-5', website: 'https://crashes.example', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row({ id: 'lead-5', company_name: 'Crashes BV' })])
    mockQualifyLead.mockRejectedValue(new Error('Qualifier exploded'))

    const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(result.errors).toBe(1)
    expect(result.leads[0]).toMatchObject({ outcome: 'ERROR', error: 'Qualifier exploded' })
  })

  test('a seeding failure for one query is skipped, not thrown', async () => {
    mockFetchCompaniesBySbi
      .mockRejectedValueOnce(new Error('OpenKvK down'))
      .mockResolvedValueOnce([{ name: 'Second Query BV', kvk: 'kvk-6', website: 'https://second.example', location: 'Rotterdam', sbiCode: '7820' }])
    mockSaveLeads.mockResolvedValue([row({ id: 'lead-6', company_name: 'Second Query BV' })])
    mockQualifyLead.mockResolvedValue(REJECTED_RESULT)

    const result = await runSalesPipeline({
      seeds: [
        { sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' },
        { sbiCode: '7820', city: 'Rotterdam', sectorFitCategory: 'staffing' },
      ],
    })

    expect(result.processed).toBe(1)
    expect(result.leads[0].companyName).toBe('Second Query BV')
  })

  test('a query with zero seeded companies is skipped cleanly', async () => {
    mockFetchCompaniesBySbi.mockResolvedValue([])

    const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

    expect(mockSaveLeads).not.toHaveBeenCalled()
    expect(result).toEqual({ seeded: 0, processed: 0, qualified: 0, review: 0, rejected: 0, errors: 0, leads: [], configWarning: null })
  })

  describe('run_id on emitted events (etapa 1c commit 8)', () => {
    test('omitted: none of the emitted events carry a run_id key at all', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([
        { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValue([row()])
      mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)
      mockDraftEmail.mockResolvedValue({ subject: 'Hi Jane', body: 'Body text', email_address: 'jane@pasticheevent.com' })

      await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

      for (const call of mockEmit.mock.calls) {
        const payload = call[1] as Record<string, unknown>
        expect(payload).not.toHaveProperty('run_id')
      }
    })

    test('sales_pipeline_start and sales_pipeline_complete carry run_id when given', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([])

      await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }], runId: 'run-42' })

      expect(mockEmit).toHaveBeenCalledWith('sales_pipeline_start', expect.objectContaining({ run_id: 'run-42' }))
      expect(mockEmit).toHaveBeenCalledWith('sales_pipeline_complete', expect.objectContaining({ run_id: 'run-42' }))
    })

    test('sales_lead_processed carries run_id, for a normally-scored lead', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([
        { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValue([row()])
      mockQualifyLead.mockResolvedValue(REJECTED_RESULT)

      await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }], runId: 'run-42' })

      expect(mockEmit).toHaveBeenCalledWith('sales_lead_processed', expect.objectContaining({ status: 'REJECTED', run_id: 'run-42' }))
    })

    test('sales_lead_processed carries run_id from the SITE_NOT_CONFIRMED path too (markSiteUnconfirmed)', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([
        { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValue([row()])
      mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, rawText: 'The City of Mentor, Ohio — parks, permits and public works' })

      await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }], runId: 'run-42' })

      expect(mockEmit).toHaveBeenCalledWith('sales_lead_processed', expect.objectContaining({ status: 'REVIEW', run_id: 'run-42' }))
    })

    test('sales_approval_pending carries run_id, both for NEEDS_MANUAL_EMAIL and a normal draft', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([
        { name: 'No Email BV', kvk: 'kvk-3', website: 'https://noemail.example', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValue([row({ id: 'lead-3', company_name: 'No Email BV' })])
      mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, emailAddress: null })
      mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)

      await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }], runId: 'run-42' })

      expect(mockEmit).toHaveBeenCalledWith('sales_approval_pending', expect.objectContaining({ needsEmail: true, run_id: 'run-42' }))
    })

    test('sales_approval_pending carries run_id for a normal draft', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([
        { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValue([row()])
      mockQualifyLead.mockResolvedValue(QUALIFIED_RESULT)
      mockDraftEmail.mockResolvedValue({ subject: 'Hi Jane', body: 'Body text', email_address: 'jane@pasticheevent.com' })

      await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }], runId: 'run-42' })

      expect(mockEmit).toHaveBeenCalledWith(
        'sales_approval_pending',
        expect.objectContaining({ companyName: 'Pastiche Events', run_id: 'run-42' })
      )
    })
  })

  describe('shouldCancel — cooperative cancellation (etapa 1c)', () => {
    test('omitted: every seed and every lead runs exactly as before, no cancelled field', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([
        { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValue([row()])
      mockQualifyLead.mockResolvedValue(REJECTED_RESULT)

      const result = await runSalesPipeline({ seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }] })

      expect(result.processed).toBe(1)
      expect(result).not.toHaveProperty('cancelled')
    })

    test('true from the start: no seed is even fetched, all-zero result plus cancelled:true', async () => {
      const result = await runSalesPipeline({
        seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }],
        shouldCancel: () => true,
      })

      expect(mockFetchCompaniesBySbi).not.toHaveBeenCalled()
      expect(result).toEqual({ seeded: 0, processed: 0, qualified: 0, review: 0, rejected: 0, errors: 0, leads: [], configWarning: null, cancelled: true })
    })

    test('flips true between leads: the lead already being processed finishes, the next one in the same seed never starts', async () => {
      mockFetchCompaniesBySbi.mockResolvedValue([
        { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
        { name: 'BigCorp NV', kvk: 'kvk-2', website: 'https://bigcorp.example', location: 'Amsterdam', sbiCode: '8230' },
        { name: 'No Email BV', kvk: 'kvk-3', website: 'https://noemail.example', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValue([
        row({ id: 'lead-1', company_name: 'Pastiche Events' }),
        row({ id: 'lead-2', company_name: 'BigCorp NV' }),
        row({ id: 'lead-3', company_name: 'No Email BV' }),
      ])
      let cancelled = false
      mockQualifyLead.mockImplementationOnce(async () => {
        cancelled = true
        return REJECTED_RESULT
      })

      const result = await runSalesPipeline({
        seeds: [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' }],
        shouldCancel: () => cancelled,
      })

      expect(mockQualifyLead).toHaveBeenCalledTimes(1) // lead-1 finished; lead-2/lead-3 never started
      expect(result.processed).toBe(1)
      expect(result.leads[0].companyName).toBe('Pastiche Events')
      expect(result.cancelled).toBe(true)
    })

    test('checked before each seed: cancelling after the first seed skips fetching the second entirely', async () => {
      mockFetchCompaniesBySbi.mockResolvedValueOnce([
        { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
      ])
      mockSaveLeads.mockResolvedValueOnce([row({ id: 'lead-1', company_name: 'Pastiche Events' })])
      let cancelled = false
      mockQualifyLead.mockImplementationOnce(async () => {
        cancelled = true
        return REJECTED_RESULT
      })

      const result = await runSalesPipeline({
        seeds: [
          { sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' },
          { sbiCode: '7820', city: 'Rotterdam', sectorFitCategory: 'staffing' },
        ],
        shouldCancel: () => cancelled,
      })

      expect(mockFetchCompaniesBySbi).toHaveBeenCalledTimes(1) // 2nd seed's fetch never happened
      expect(mockFetchCompaniesBySbi).toHaveBeenCalledWith('8230', 'Amsterdam', 20)
      expect(result.seeded).toBe(1)
      expect(result.cancelled).toBe(true)
    })
  })
})

describe('findPendingByCompany', () => {
  test('returns the single pending lead when no name is given and exactly one is pending', async () => {
    mockListPending.mockResolvedValue([row({ company_name: 'Only One BV' })])
    const lead = await findPendingByCompany(null)
    expect(lead.company_name).toBe('Only One BV')
  })

  test('throws when no name is given and nothing is pending', async () => {
    mockListPending.mockResolvedValue([])
    await expect(findPendingByCompany(null)).rejects.toThrow('No leads are awaiting approval')
  })

  test('throws when no name is given and multiple leads are pending', async () => {
    mockListPending.mockResolvedValue([row({ id: 'a', company_name: 'A BV' }), row({ id: 'b', company_name: 'B BV' })])
    await expect(findPendingByCompany(null)).rejects.toThrow('are awaiting approval')
  })

  test('matches a company name case-insensitively by substring', async () => {
    mockListPending.mockResolvedValue([row({ company_name: 'Fixers Group B.V.' })])
    const lead = await findPendingByCompany('fixers group')
    expect(lead.company_name).toBe('Fixers Group B.V.')
  })

  test('throws when a named company matches no pending lead', async () => {
    mockListPending.mockResolvedValue([row({ company_name: 'Fixers Group B.V.' })])
    await expect(findPendingByCompany('Acme')).rejects.toThrow('No pending lead matches')
  })

  test('throws when a named company matches more than one pending lead', async () => {
    mockListPending.mockResolvedValue([row({ id: 'a', company_name: 'Events Group A' }), row({ id: 'b', company_name: 'Events Group B' })])
    await expect(findPendingByCompany('Events Group')).rejects.toThrow('matches 2 pending leads')
  })
})

describe('approve', () => {
  test('reconstructs the DraftedEmail from the row and creates the Gmail draft', async () => {
    const lead = row({ qualification_status: 'QUALIFIED', outreach_email: 'jane@x.com', email_draft: 'Body', email_subject: 'Subject' })
    mockGetById.mockResolvedValueOnce(lead).mockResolvedValueOnce({ ...lead, gmail_draft_id: 'gmail-9' })
    mockIsEligibleForApproval.mockReturnValue(true)
    mockDecideApproval.mockResolvedValue('APPROVED')

    const status = await approve('lead-1')

    expect(status).toBe('APPROVED')
    expect(mockDecideApproval).toHaveBeenCalledWith('lead-1', {
      type: 'approve',
      draft: { subject: 'Subject', body: 'Body', email_address: 'jane@x.com' },
    })
    expect(mockEmit).toHaveBeenCalledWith('sales_email_sent', expect.objectContaining({ leadId: 'lead-1', gmailDraftId: 'gmail-9' }))
  })

  test('throws when the lead does not exist', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(approve('missing')).rejects.toThrow('no lead found')
    expect(mockDecideApproval).not.toHaveBeenCalled()
  })

  // Regression: approve() used to have no idea whether a lead was already
  // approved, so calling it twice (double-click, the same lead visible in
  // both RightPanel and the Agent Dashboard, a retried request) silently
  // created a second Gmail draft and overwrote gmail_draft_id, orphaning the
  // first draft in Gmail forever.
  test('is idempotent: an already-APPROVED lead is a no-op, no second Gmail draft', async () => {
    mockGetById.mockResolvedValue(row({ approval_status: 'APPROVED', qualification_status: 'QUALIFIED', outreach_email: 'jane@x.com' }))

    const status = await approve('lead-1')

    expect(status).toBe('APPROVED')
    expect(mockDecideApproval).not.toHaveBeenCalled()
    expect(mockIsEligibleForApproval).not.toHaveBeenCalled()
    expect(mockEmit).not.toHaveBeenCalledWith('sales_email_sent', expect.anything())
  })

  test('throws when the lead is not eligible for approval', async () => {
    mockGetById.mockResolvedValue(row())
    mockIsEligibleForApproval.mockReturnValue(false)
    await expect(approve('lead-1')).rejects.toThrow('not eligible for approval')
  })

  test('throws when eligible but no draft was ever generated', async () => {
    mockGetById.mockResolvedValue(row({ qualification_status: 'QUALIFIED', outreach_email: 'jane@x.com', email_draft: null }))
    mockIsEligibleForApproval.mockReturnValue(true)
    await expect(approve('lead-1')).rejects.toThrow('no drafted email on record')
  })
})

describe('reject', () => {
  test('delegates straight to decideApproval', async () => {
    mockDecideApproval.mockResolvedValue('REJECTED')
    const status = await reject('lead-1', 'Too small')
    expect(status).toBe('REJECTED')
    expect(mockDecideApproval).toHaveBeenCalledWith('lead-1', { type: 'reject', reason: 'Too small' })
  })
})

describe('edit', () => {
  test('delegates to decideApproval and re-emits sales_approval_pending with the refreshed lead', async () => {
    mockDecideApproval.mockResolvedValue('PENDING')
    mockGetById.mockResolvedValue(row({ company_name: 'Pastiche Events', qualification_score: 75 }))

    const status = await edit('lead-1', 'Make it shorter')

    expect(status).toBe('PENDING')
    expect(mockDecideApproval).toHaveBeenCalledWith('lead-1', { type: 'edit', instruction: 'Make it shorter' })
    expect(mockEmit).toHaveBeenCalledWith('sales_approval_pending', expect.objectContaining({ leadId: 'lead-1', companyName: 'Pastiche Events' }))
  })
})

describe('runSalesPipeline — website confirmation gate', () => {
  const SEED = [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' as const, limit: 5 }]

  beforeEach(() => {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'Pastiche Events', kvk: 'kvk-1', website: 'https://pasticheevent.com', location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row()])
  })

  test('a page that never mentions the company is marked REVIEW (site not confirmed) and never scored or drafted', async () => {
    mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, rawText: 'The City of Mentor, Ohio — parks, permits and public works' })

    const result = await runSalesPipeline({ seeds: SEED })

    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'lead-1', 'qualification_status', 'REVIEW',
      expect.objectContaining({
        qualification_score: null,
        hard_filter_triggered: null,
        red_flags: ['SITE_NOT_CONFIRMED'],
        qualification_summary: expect.stringContaining('Site not confirmed'),
      })
    )
    expect(mockEnrichCompany).not.toHaveBeenCalled()
    expect(mockQualifyLead).not.toHaveBeenCalled()
    expect(mockDraftEmail).not.toHaveBeenCalled()
    expect(result.leads).toEqual([
      expect.objectContaining({ companyName: 'Pastiche Events', outcome: 'REVIEW', score: null, priority: null }),
    ])
    expect(mockEmit).toHaveBeenCalledWith('sales_lead_processed', expect.objectContaining({ status: 'REVIEW' }))
  })

  test('a page that mentions the company goes on to scoring as before', async () => {
    mockQualifyLead.mockResolvedValue(REJECTED_RESULT)

    await runSalesPipeline({ seeds: SEED })

    expect(mockQualifyLead).toHaveBeenCalledTimes(1)
    expect(mockUpdateStatus).not.toHaveBeenCalledWith('lead-1', 'qualification_status', 'REVIEW', expect.anything())
  })

  test('an empty scrape (site unreachable) is not "unconfirmed" — it still reaches the qualifier hard filters', async () => {
    mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, rawText: '', homepageReachable: false, emailAddress: null })
    mockQualifyLead.mockResolvedValue(REJECTED_RESULT)

    await runSalesPipeline({ seeds: SEED })

    expect(mockQualifyLead).toHaveBeenCalledTimes(1)
  })
})

describe('runSalesPipeline — country derived from the confirmed website (H6 input)', () => {
  const SEED = [{ sbiCode: '8230', city: 'Amsterdam', sectorFitCategory: 'events' as const, limit: 5 }]

  function seedWithWebsite(website: string) {
    mockFetchCompaniesBySbi.mockResolvedValue([
      { name: 'Pastiche Events', kvk: 'kvk-1', website, location: 'Amsterdam', sbiCode: '8230' },
    ])
    mockSaveLeads.mockResolvedValue([row({ company_website: website })])
    mockQualifyLead.mockResolvedValue(REJECTED_RESULT)
  }

  test.each([
    ['https://pasticheevent.in', 'IN'],
    ['https://pasticheevent.co.za', 'ZA'],
    ['https://pasticheevent.nl', 'NL'],
    ['https://pasticheevent.be', 'BE'],
  ])('a confirmed site on %s is qualified with country %s and the country is persisted', async (website, country) => {
    seedWithWebsite(website)

    await runSalesPipeline({ seeds: SEED })

    expect(mockQualifyLead).toHaveBeenCalledWith(expect.objectContaining({ country }), mockCheckOptout)
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'lead-1', 'qualification_status', 'REJECTED',
      expect.objectContaining({ company_country: country })
    )
  })

  test.each(['https://pasticheevent.com', 'https://pasticheevent.eu', 'https://pasticheevent.jobs'])(
    'an ambiguous domain (%s) keeps the registry country NL — it never blocks on its own',
    async website => {
      seedWithWebsite(website)

      await runSalesPipeline({ seeds: SEED })

      expect(mockQualifyLead).toHaveBeenCalledWith(expect.objectContaining({ country: 'NL' }), mockCheckOptout)
    }
  )

  test('an empty scrape is not a confirmed site: the domain is ignored and the country stays NL', async () => {
    seedWithWebsite('https://pasticheevent.in')
    mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, rawText: '', homepageReachable: false, emailAddress: null })

    await runSalesPipeline({ seeds: SEED })

    expect(mockQualifyLead).toHaveBeenCalledWith(expect.objectContaining({ country: 'NL' }), mockCheckOptout)
  })

  test('an unconfirmed site stays REVIEW for that reason alone — no country is derived or persisted', async () => {
    seedWithWebsite('https://pasticheevent.in')
    mockScrapeWebsite.mockResolvedValue({ ...SCRAPED, rawText: 'Bengaluru staffing and outsourcing for Indian enterprises' })

    await runSalesPipeline({ seeds: SEED })

    expect(mockQualifyLead).not.toHaveBeenCalled()
    expect(mockUpdateStatus).toHaveBeenCalledWith(
      'lead-1', 'qualification_status', 'REVIEW',
      expect.not.objectContaining({ company_country: expect.anything() })
    )
  })
})
