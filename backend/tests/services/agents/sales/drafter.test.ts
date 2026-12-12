const mockCreate = jest.fn()
jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockCreate } },
  }))
})

const mockGetById = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({
  getById: mockGetById,
}))

import { draftEmail, regenerate, type LeadQualification } from '../../../../src/services/agents/sales/drafter'
import type { QualifierInput, QualificationResult } from '../../../../src/services/agents/sales/qualifier'
import type { LeadRow } from '../../../../src/services/agents/sales/tracker'

function baseInput(overrides: Partial<QualifierInput> = {}): QualifierInput {
  return {
    name: 'Fixers Group',
    sectorFitCategory: 'events',
    country: 'NL',
    headcountEstimate: '5-10',
    homepageReachable: true,
    rawText: 'We coordinate events for major brands, using WhatsApp and Excel to manage logistics.',
    toolsMentioned: ['whatsapp', 'excel'],
    decisionMakerName: 'Jane Doe',
    decisionMakerTitle: 'Founder',
    emailAddress: 'jane@fixersgroup.nl',
    ...overrides,
  }
}

function qualifiedResult(overrides: Partial<QualificationResult> = {}): QualificationResult {
  return {
    status: 'QUALIFIED',
    score: 75,
    priority: 'HIGH',
    hardFilterTriggered: null,
    scoreBreakdown: { operationalFit: 26, financialFit: 18, accessFit: 16, sectorFit: 15 },
    budgetConfidence: 'MEDIUM',
    manualProcessIndicators: ['WhatsApp coordination', 'No visible tooling'],
    qualificationSummary: 'Strong fit — boutique events agency with manual operations.',
    painHypothesis: 'Manual coordination across many suppliers wastes time.',
    suggestedAngle: 'Automate supplier coordination.',
    redFlags: [],
    operatingCountry: 'NL',
    ...overrides,
  }
}

function lead(overrides: { input?: Partial<QualifierInput>; result?: Partial<QualificationResult> } = {}): LeadQualification {
  return { input: baseInput(overrides.input), result: qualifiedResult(overrides.result) }
}

function claudeResponse(payload: unknown) {
  return { choices: [{ message: { content: JSON.stringify(payload) } }] }
}

// The 4 placeholders draftEmail's prompt asks Claude to fill — see
// assembleBody() in drafter.ts for how these get woven into the fixed template.
function draftFields(overrides: Record<string, string> = {}) {
  return {
    subject: 'Manual event coordination pain',
    observation: 'Saw you run brand activations with a lean team.',
    sector_label: 'events',
    automation_description: 'automating supplier and staff coordination messages',
    ...overrides,
  }
}

function leadRow(overrides: Partial<LeadRow> = {}): LeadRow {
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
    manual_process_indicators: [],
    tech_stack_detected: null,
    budget_confidence: null,
    decision_maker_name: null,
    decision_maker_title: null,
    decision_maker_linkedin: null,
    qualification_summary: 'x',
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

beforeEach(() => {
  mockCreate.mockReset()
  mockGetById.mockReset()
})

describe('draftEmail', () => {
  test('throws without calling Claude when the lead is not QUALIFIED', async () => {
    await expect(draftEmail(lead({ result: { status: 'REJECTED' } }))).rejects.toThrow('REJECTED')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test('throws without calling Claude when no email address was resolved', async () => {
    await expect(draftEmail(lead({ input: { emailAddress: null } }))).rejects.toThrow('no email address')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test('assembles the fixed template around Claude\'s 4 fields, with the GDPR footer appended', async () => {
    mockCreate.mockResolvedValue(claudeResponse(draftFields()))

    const result = await draftEmail(lead())

    expect(result.email_address).toBe('jane@fixersgroup.nl')
    expect(result.subject).toBe('Manual event coordination pain')
    // Dynamic fields wove into the fixed scaffold:
    expect(result.body).toContain('Saw you run brand activations with a lean team.')
    expect(result.body).toContain('I build lightweight automation systems for events teams — automating supplier and staff coordination messages.')
    // Fixed template lines, never generated:
    expect(result.body).toContain("I've done similar work for event agencies managing complex, multi-vendor operations across Amsterdam.")
    expect(result.body).toContain('Would a 15-minute call make sense?')
    expect(result.body).toContain('— Marcelo\nmarcelopereira.space')
    // GDPR footer still appended, opt-out only (no duplicate sign-off):
    expect(result.body).toContain('unsubscribe')
  })

  test('strips markdown code fences before parsing', async () => {
    const payload = JSON.stringify(draftFields({ subject: 'Hi' }))
    mockCreate.mockResolvedValue({ choices: [{ message: { content: '```json\n' + payload + '\n```' } }] })

    const result = await draftEmail(lead())
    expect(result.subject).toBe('Hi')
  })

  test('retries once when the assembled body exceeds the word cap, then succeeds', async () => {
    const tooLong = Array(200).fill('word').join(' ')
    mockCreate
      .mockResolvedValueOnce(claudeResponse(draftFields({ subject: 'Too long', observation: tooLong })))
      .mockResolvedValueOnce(claudeResponse(draftFields({ subject: 'Fixed' })))

    const result = await draftEmail(lead())
    expect(result.subject).toBe('Fixed')
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  test('throws after exhausting retries on a persistently over-length body', async () => {
    const tooLong = Array(200).fill('word').join(' ')
    mockCreate.mockResolvedValue(claudeResponse(draftFields({ observation: tooLong })))

    await expect(draftEmail(lead())).rejects.toThrow('invalid output')
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  test('throws after exhausting retries on persistently invalid JSON', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'not json at all' } }] })
    await expect(draftEmail(lead())).rejects.toThrow('invalid output')
  })

  test('throws after exhausting retries when a required field is missing', async () => {
    mockCreate.mockResolvedValue(claudeResponse({ subject: 'x', observation: 'y', sector_label: 'events' }))
    await expect(draftEmail(lead())).rejects.toThrow('invalid output')
  })

  // The social proof line is fixed in code (assembleBody), so a named client
  // could only ever appear via observation/automation_description — still
  // worth guarding at runtime in case Claude echoes a name back from context.
  test('retries when a dynamic field names a specific past client, then succeeds without one', async () => {
    mockCreate
      .mockResolvedValueOnce(claudeResponse(draftFields({ observation: "Similar to what I built for Fixers Group." })))
      .mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await draftEmail(lead())
    expect(result.body).not.toContain('Fixers Group')
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  test('throws after exhausting retries when every attempt names a specific past client', async () => {
    mockCreate.mockResolvedValue(claudeResponse(draftFields({ observation: "Worked with TZD before." })))
    await expect(draftEmail(lead())).rejects.toThrow('invalid output')
  })
})

describe('regenerate', () => {
  test('throws without calling Claude when no lead exists with that id', async () => {
    mockGetById.mockResolvedValue(null)
    await expect(regenerate('missing', 'Make it shorter')).rejects.toThrow('no lead found')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test('throws when the lead has no outreach email on record', async () => {
    mockGetById.mockResolvedValue(leadRow({ outreach_email: null }))
    await expect(regenerate('lead-1', 'Make it shorter')).rejects.toThrow('no email address')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test('throws when the lead has no existing draft to edit', async () => {
    mockGetById.mockResolvedValue(leadRow({ email_draft: null }))
    await expect(regenerate('lead-1', 'Make it shorter')).rejects.toThrow('no existing draft')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test('returns the regenerated body with the GDPR footer, keyed to the stored email', async () => {
    mockGetById.mockResolvedValue(leadRow())
    mockCreate.mockResolvedValue(claudeResponse({ body: 'Shorter version of the pitch.' }))

    const result = await regenerate('lead-1', 'Make it shorter')

    expect(result.email_address).toBe('jane@example.nl')
    expect(result.body).toContain('Shorter version of the pitch.')
    expect(result.body).toContain('unsubscribe')
  })

  test('retries when the regenerated body names a specific past client', async () => {
    mockGetById.mockResolvedValue(leadRow())
    mockCreate
      .mockResolvedValueOnce(claudeResponse({ body: "Similar to what I built for TZD." }))
      .mockResolvedValueOnce(claudeResponse({ body: 'Generic reference, no names.' }))

    const result = await regenerate('lead-1', 'Make it shorter')
    expect(result.body).toContain('Generic reference, no names.')
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  test('enforces the same word cap as a fresh draft', async () => {
    const tooLong = Array(200).fill('word').join(' ')
    mockGetById.mockResolvedValue(leadRow())
    mockCreate.mockResolvedValue(claudeResponse({ body: tooLong }))

    await expect(regenerate('lead-1', 'Make it longer')).rejects.toThrow('invalid output')
  })
})
