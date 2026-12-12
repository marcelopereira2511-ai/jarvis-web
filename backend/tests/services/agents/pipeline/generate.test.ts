const mockOutboundGetById = jest.fn()
const mockOutboundUpdateStatus = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({
  getById: mockOutboundGetById,
  updateStatus: mockOutboundUpdateStatus,
}))

const mockScrapeHomepage = jest.fn()
jest.mock('../../../../src/services/agents/sales/scraper', () => ({ scrapeHomepage: mockScrapeHomepage }))

const mockDraftEmail = jest.fn()
jest.mock('../../../../src/services/agents/sales/drafter', () => ({ draftEmail: mockDraftEmail }))

const mockInboundGetById = jest.fn()
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({ getById: mockInboundGetById }))

const mockGenerateProposal = jest.fn()
const mockGenerateApplicationPackage = jest.fn()
jest.mock('../../../../src/services/agents/marketing/index', () => ({
  generateProposal: (...args: unknown[]) => mockGenerateProposal(...args),
  generateApplicationPackage: (...args: unknown[]) => mockGenerateApplicationPackage(...args),
}))

const mockRecordAction = jest.fn()
jest.mock('../../../../src/services/agents/pipeline/audit', () => ({ recordAction: mockRecordAction }))

import { generateInbound, generateOutbound } from '../../../../src/services/agents/pipeline/generate'

const ID = '11111111-1111-4111-8111-111111111111'

function lead(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    qualification_status: 'QUALIFIED',
    approval_status: 'PENDING',
    email_draft: null,
    company_website: 'https://acme.nl',
    company_name: 'Acme BV',
    company_country: 'NL',
    sector_fit_category: 'events',
    ...overrides,
  }
}

function inboundRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    match_status: 'MATCH',
    opportunity_type: 'inbound_freelance',
    proposal_draft: null,
    application_package: null,
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockOutboundUpdateStatus.mockResolvedValue(undefined)
  mockRecordAction.mockResolvedValue(undefined)
})

describe('generateOutbound', () => {
  test('404 when the lead does not exist', async () => {
    mockOutboundGetById.mockResolvedValue(null)
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 404 })
  })

  test('409 NOT_ELIGIBLE when not QUALIFIED/PENDING', async () => {
    mockOutboundGetById.mockResolvedValue(lead({ qualification_status: 'REVIEW' }))
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 409, code: 'NOT_ELIGIBLE' })
    expect(mockScrapeHomepage).not.toHaveBeenCalled()
  })

  test('409 DRAFT_EXISTS when a draft already exists', async () => {
    mockOutboundGetById.mockResolvedValue(lead({ email_draft: 'already there' }))
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 409, code: 'DRAFT_EXISTS' })
    expect(mockScrapeHomepage).not.toHaveBeenCalled()
  })

  test('400 NO_WEBSITE when there is nothing to scrape', async () => {
    mockOutboundGetById.mockResolvedValue(lead({ company_website: null }))
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 400, code: 'NO_WEBSITE' })
  })

  test('502 UPSTREAM_FAILED when Firecrawl throws, and the lead is never drafted', async () => {
    mockOutboundGetById.mockResolvedValue(lead())
    mockScrapeHomepage.mockRejectedValue(new Error('FIRECRAWL_API_KEY not configured'))
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_FAILED' })
    expect(mockDraftEmail).not.toHaveBeenCalled()
    expect(mockOutboundUpdateStatus).not.toHaveBeenCalled()
  })

  test('502 UPSTREAM_FAILED when the homepage is unreachable — never drafts without an excerpt', async () => {
    mockOutboundGetById.mockResolvedValue(lead())
    mockScrapeHomepage.mockResolvedValue({ rawText: '', homepageReachable: false })
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_FAILED' })
    expect(mockDraftEmail).not.toHaveBeenCalled()
  })

  test('502 UPSTREAM_FAILED when the homepage scrape returns only blank text', async () => {
    mockOutboundGetById.mockResolvedValue(lead())
    mockScrapeHomepage.mockResolvedValue({ rawText: '   ', homepageReachable: true })
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_FAILED' })
    expect(mockDraftEmail).not.toHaveBeenCalled()
  })

  test('502 UPSTREAM_FAILED when drafting itself throws', async () => {
    mockOutboundGetById.mockResolvedValue(lead())
    mockScrapeHomepage.mockResolvedValue({ rawText: 'We build things.', homepageReachable: true })
    mockDraftEmail.mockRejectedValue(new Error('Drafter LLM returned invalid output after 2 attempts'))
    await expect(generateOutbound(ID)).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_FAILED' })
    expect(mockOutboundUpdateStatus).not.toHaveBeenCalled()
  })

  test('drafts with the fresh excerpt, persists the draft, reports cost as unavailable synchronously', async () => {
    mockOutboundGetById.mockResolvedValue(lead())
    mockScrapeHomepage.mockResolvedValue({ rawText: 'We build automation.', homepageReachable: true })
    mockDraftEmail.mockResolvedValue({ subject: 'Quick idea', body: 'Hi there...', email_address: 'info@acme.nl' })

    const result = await generateOutbound(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockDraftEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ name: 'Acme BV', rawText: 'We build automation.', homepageReachable: true }),
      })
    )
    expect(mockOutboundUpdateStatus).toHaveBeenCalledWith(ID, 'approval_status', 'PENDING', { email_draft: 'Hi there...', email_subject: 'Quick idea' })
    expect(result).toEqual({ draft: { subject: 'Quick idea', body: 'Hi there...' }, cost_usd: null, cost_note: expect.any(String) })
    expect(mockRecordAction).toHaveBeenCalledWith(expect.objectContaining({ kind: 'outbound', action: 'generate', actorEmail: 'marcelo@example.com' }))
  })
})

describe('generateInbound', () => {
  test('404 when the opportunity does not exist', async () => {
    mockInboundGetById.mockResolvedValue(null)
    await expect(generateInbound(ID)).rejects.toMatchObject({ status: 404 })
  })

  test('409 NOT_ELIGIBLE when not MATCH', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ match_status: 'REVIEW' }))
    await expect(generateInbound(ID)).rejects.toMatchObject({ status: 409, code: 'NOT_ELIGIBLE' })
  })

  test('freelance: drafts a new proposal when none exists', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow())
    mockGenerateProposal.mockResolvedValue({ draft: 'Hi, I can help...' })

    const result = await generateInbound(ID, { actorEmail: 'marcelo@example.com' })

    expect(mockGenerateProposal).toHaveBeenCalledWith(ID)
    expect(mockGenerateApplicationPackage).not.toHaveBeenCalled()
    expect(result).toEqual({ proposal_draft: 'Hi, I can help...', cost_usd: null, cost_note: expect.any(String) })
  })

  test('freelance: 409 DRAFT_EXISTS without regenerate:true', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ proposal_draft: 'already there' }))
    await expect(generateInbound(ID)).rejects.toMatchObject({ status: 409, code: 'DRAFT_EXISTS' })
    expect(mockGenerateProposal).not.toHaveBeenCalled()
  })

  test('freelance: regenerate:true redoes an existing proposal', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow({ proposal_draft: 'old draft' }))
    mockGenerateProposal.mockResolvedValue({ draft: 'New draft.' })
    const result = await generateInbound(ID, { regenerate: true })
    expect(result).toEqual({ proposal_draft: 'New draft.', cost_usd: null, cost_note: expect.any(String) })
  })

  test('employment: drafts a new application package when none exists', async () => {
    const pkg = { cv_summary: 'x', cover_letter: 'y', typical_answers: [] }
    mockInboundGetById.mockResolvedValue(inboundRow({ opportunity_type: 'inbound_employment' }))
    mockGenerateApplicationPackage.mockResolvedValue(pkg)

    const result = await generateInbound(ID)

    expect(mockGenerateApplicationPackage).toHaveBeenCalledWith(ID)
    expect(mockGenerateProposal).not.toHaveBeenCalled()
    expect(result).toEqual({ application_package: pkg, cost_usd: null, cost_note: expect.any(String), instruction_applied: false })
  })

  test('employment: 409 DRAFT_EXISTS without regenerate:true', async () => {
    const pkg = { cv_summary: 'x', cover_letter: 'y', typical_answers: [] }
    mockInboundGetById.mockResolvedValue(inboundRow({ opportunity_type: 'inbound_employment', application_package: pkg }))
    await expect(generateInbound(ID)).rejects.toMatchObject({ status: 409, code: 'DRAFT_EXISTS' })
  })

  test('employment: regenerate:true is generate\'s only edit path — instruction is accepted but not forwarded anywhere', async () => {
    const pkg = { cv_summary: 'x', cover_letter: 'y', typical_answers: [] }
    mockInboundGetById.mockResolvedValue(inboundRow({ opportunity_type: 'inbound_employment', application_package: pkg }))
    mockGenerateApplicationPackage.mockResolvedValue(pkg)

    const result = await generateInbound(ID, { regenerate: true, instruction: 'emphasize automation experience' })

    // Same call shape regardless of instruction — employmentDrafter has no instruction parameter to pass it to.
    expect(mockGenerateApplicationPackage).toHaveBeenCalledWith(ID)
    expect(result).toMatchObject({ instruction_applied: false })
  })

  test('502 UPSTREAM_FAILED when drafting throws', async () => {
    mockInboundGetById.mockResolvedValue(inboundRow())
    mockGenerateProposal.mockRejectedValue(new Error('Drafter LLM returned invalid output'))
    await expect(generateInbound(ID)).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_FAILED' })
  })
})
