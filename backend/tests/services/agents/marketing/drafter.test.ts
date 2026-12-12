const mockCreate = jest.fn()
jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockCreate } },
  }))
})

import { generateProposal } from '../../../../src/services/agents/marketing/drafter'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function opportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-1',
    original_url: 'https://remotive.com/remote-jobs/rm-1',
    title: 'Freelance n8n + Supabase Automation Engineer',
    description_raw:
      'We need a freelancer to build an AI automation workflow using n8n and Supabase, integrating with our CRM. Fixed budget, 3-week timeline.',
    posted_at: new Date(),
    budget: { type: 'fixed', amount: 5000, currency: 'EUR', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
    ...overrides,
  }
}

// One of the 3 real Remotive jobs used to manually verify M3-A3/M3-A4 against
// live data (see the session's verification run) — reused here as a fixture
// so the "no rate mention" test below runs against real project data, not a
// synthetic one, per the brief.
function realFreelanceWriterJob(): OpportunityRaw {
  return opportunity({
    platform_job_id: '1185979',
    original_url: 'https://remotive.com/remote-jobs/writing/freelance-writer-1185979',
    title: 'Freelance Writer',
    description_raw:
      'We are looking for freelance writers to cover a range of topics including Finance, Legal, Medical, Technology, Home Decor, Fashion, and Family/Parenting. Articles average 500 words, delivered as clean .docx files.',
    budget: { type: 'hourly', amount: null, currency: 'USD', rate_min: 50, rate_max: 75 },
    location: 'Worldwide',
    client: { name: 'IAPWE', country: null, rating: null, reviews_count: null },
  })
}

function claudeResponse(payload: unknown) {
  return { choices: [{ message: { content: JSON.stringify(payload) } }] }
}

// Pads a sentence with innocuous filler words to hit an exact word count —
// used to construct Claude responses that land the assembled draft inside
// (or outside) the required 300-400 word range without hand-counting prose.
function wordsOf(count: number): string {
  return Array.from({ length: count }, (_, i) => `word${i}`).join(' ')
}

function draftFields(overrides: Partial<Record<'opening' | 'evidence' | 'value_proposition', string>> = {}) {
  return {
    opening: `I noticed you're looking to automate your onboarding workflow with n8n. ${wordsOf(100)}`,
    evidence: `I specialize in exactly this kind of n8n + Supabase integration work. ${wordsOf(100)}`,
    value_proposition: `I can have a working prototype ready within 2 weeks, with your onboarding fully automated. ${wordsOf(100)}`,
    ...overrides,
  }
}

beforeEach(() => mockCreate.mockReset())

describe('generateProposal — linkedin (stub)', () => {
  test('returns a clear placeholder without calling Sonnet, and without crashing', async () => {
    const result = await generateProposal(opportunity({ platform: 'linkedin' }))

    expect(mockCreate).not.toHaveBeenCalled()
    expect(result).toEqual({ draft: '[LinkedIn template pendente — M3-A7]' })
  })
})

describe('generateProposal — remotive template', () => {
  test('produces a draft with all 5 required parts in order, plus the fixed CTA/sign-off, no rate field', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await generateProposal(opportunity())

    expect(result).toEqual({ draft: expect.any(String) })

    const lines = result.draft.split('\n')
    expect(lines[0]).toBe('Hi there,')
    expect(result.draft).toContain('Happy to jump on a quick call this week.')
    expect(result.draft).toContain('Marcelo Pereira\nmarcelopereira.space')
    expect(result.draft).toMatch(/available to start immediately\.$/m)

    // Order: opening → evidence → value_proposition → availability → CTA → sign-off
    const openingIdx = result.draft.indexOf('onboarding workflow')
    const evidenceIdx = result.draft.indexOf('n8n + Supabase integration')
    const valuePropIdx = result.draft.indexOf('working prototype')
    const availabilityIdx = result.draft.indexOf('available to start')
    const ctaIdx = result.draft.indexOf('Happy to jump')
    expect(openingIdx).toBeGreaterThan(-1)
    expect(evidenceIdx).toBeGreaterThan(openingIdx)
    expect(valuePropIdx).toBeGreaterThan(evidenceIdx)
    expect(availabilityIdx).toBeGreaterThan(valuePropIdx)
    expect(ctaIdx).toBeGreaterThan(availabilityIdx)
  })

  test('appends the fixed social proof line for an analogous (staffing/scheduling) project', async () => {
    // Smaller padding than the shared default: the appended SOCIAL_PROOF_LINE
    // itself costs ~32 words, so reusing draftFields()'s full padding here
    // would push the assembled draft over the 400-word cap.
    mockCreate.mockResolvedValueOnce(
      claudeResponse(draftFields({ opening: `I noticed you're automating shift scheduling and dispatch. ${wordsOf(70)}` }))
    )

    const result = await generateProposal(
      opportunity({ title: 'Staffing dispatch automation', description_raw: 'Automate our shift scheduling and dispatch process.' })
    )

    expect(result.draft).toContain(
      "I'm currently building a staffing and dispatch platform for a Dutch education company"
    )
  })

  test('does NOT append the social proof line for a non-analogous project', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await generateProposal(opportunity({ title: 'Marketing content automation', description_raw: 'Automate blog post generation with AI.' }))

    expect(result.draft).not.toContain("I'm currently building a staffing")
  })

  test('availability defaults to "immediately" and is never vague', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(draftFields()))
    const result = await generateProposal(opportunity())
    expect(result.draft).toContain('available to start immediately')
    expect(result.draft.toLowerCase()).not.toContain('as soon as possible')
  })

  test('availableFrom option formats as "from [Month Day]" instead', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(draftFields()))
    const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    const result = await generateProposal(opportunity(), { availableFrom: future })
    const expectedText = `from ${future.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`
    expect(result.draft).toContain(expectedText)
  })

  test('rejects and retries when the assembled draft is outside the 300-400 word range', async () => {
    mockCreate
      .mockResolvedValueOnce(
        claudeResponse({ opening: 'Too short.', evidence: 'Way too short.', value_proposition: 'Also short.' })
      )
      .mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await generateProposal(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    const wordCount = result.draft.trim().split(/\s+/).length
    expect(wordCount).toBeGreaterThanOrEqual(300)
    expect(wordCount).toBeLessThanOrEqual(400)
  })

  test('rejects and retries on a banned phrase ("passionate")', async () => {
    mockCreate
      .mockResolvedValueOnce(claudeResponse(draftFields({ opening: `I'm a passionate developer excited about this project. ${wordsOf(120)}` })))
      .mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await generateProposal(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.draft.toLowerCase()).not.toContain('passionate')
  })

  test('rejects and retries on a banned client name ("TZD")', async () => {
    mockCreate
      .mockResolvedValueOnce(claudeResponse(draftFields({ evidence: `I previously built this exact system for TZD. ${wordsOf(120)}` })))
      .mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await generateProposal(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.draft).not.toContain('TZD')
  })

  test('rejects and retries when the draft mentions "Jarvis" instead of writing as Marcelo in first person', async () => {
    // Regression test: caught against real Sonnet calls, which repeatedly
    // wrote in third person about "Jarvis" (the internal system name) as if
    // it were the freelancer being pitched — nonsensical in a letter signed
    // "Marcelo Pereira".
    mockCreate
      .mockResolvedValueOnce(claudeResponse(draftFields({ evidence: `Jarvis has built exactly this kind of automation before. ${wordsOf(120)}` })))
      .mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await generateProposal(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.draft.toLowerCase()).not.toContain('jarvis')
  })

  test('rejects and retries when the opening starts with the banned generic opener', async () => {
    mockCreate
      .mockResolvedValueOnce(claudeResponse(draftFields({ opening: `I am writing to express interest in this role. ${wordsOf(120)}` })))
      .mockResolvedValueOnce(claudeResponse(draftFields()))

    const result = await generateProposal(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.draft.toLowerCase()).not.toContain('i am writing to')
  })

  describe('rate/price is never mentioned (post-M3-A4 revision: negotiated separately by Marcelo)', () => {
    test('rejects and retries when a field mentions a currency figure (e.g. "$65/hour")', async () => {
      mockCreate
        .mockResolvedValueOnce(
          claudeResponse(draftFields({ value_proposition: `I can start right away, my rate is $65/hour. ${wordsOf(100)}` }))
        )
        .mockResolvedValueOnce(claudeResponse(draftFields()))

      const result = await generateProposal(opportunity())

      expect(mockCreate).toHaveBeenCalledTimes(2)
      expect(result.draft).not.toMatch(/\$\d/)
    })

    test('rejects and retries on a bare "budget" mention', async () => {
      mockCreate
        .mockResolvedValueOnce(claudeResponse(draftFields({ evidence: `I always work within your budget. ${wordsOf(120)}` })))
        .mockResolvedValueOnce(claudeResponse(draftFields()))

      const result = await generateProposal(opportunity())

      expect(mockCreate).toHaveBeenCalledTimes(2)
      expect(result.draft.toLowerCase()).not.toContain('budget')
    })

    test('does NOT false-positive on an unrelated, non-monetary use of "rate" (e.g. "delivery rate")', async () => {
      mockCreate.mockResolvedValueOnce(
        claudeResponse(draftFields({ value_proposition: `I maintain a 99% on-time delivery rate across projects. ${wordsOf(100)}` }))
      )

      const result = await generateProposal(opportunity())

      expect(mockCreate).toHaveBeenCalledTimes(1) // no retry triggered
      expect(result.draft).toContain('delivery rate')
    })

    test('no rate/price number appears in a generated message for a real Remotive job', async () => {
      mockCreate.mockResolvedValueOnce(
        claudeResponse({
          opening: `Your listing for content writers covering Finance, Legal, and Medical topics caught my attention. ${wordsOf(100)}`,
          evidence: `I've written extensively on finance and health topics where accuracy and structure matter most. ${wordsOf(100)}`,
          value_proposition: `I can have an initial batch of articles ready within the first week of onboarding. ${wordsOf(100)}`,
        })
      )

      const result = await generateProposal(realFreelanceWriterJob())

      // No currency symbol/code near a digit, no "/hour" or "/hr" marker, no
      // "rate"/"budget" mention of any kind, despite this job's own listing
      // (fed into the prompt as context) being an hourly $50-75 gig.
      expect(result.draft).not.toMatch(/[€$£]\s?\d/)
      expect(result.draft).not.toMatch(/\b\d[\d,.]*\s?(EUR|USD|GBP)\b/i)
      expect(result.draft).not.toMatch(/\/\s?(hour|hr)\b/i)
      expect(result.draft.toLowerCase()).not.toContain('budget')
      expect(result.draft.toLowerCase()).not.toContain('rate')
    })
  })

  test('throws after exhausting retries on persistently invalid output', async () => {
    mockCreate.mockResolvedValue(claudeResponse(draftFields({ opening: 'Too short.' })))

    await expect(generateProposal(opportunity())).rejects.toThrow(/invalid output/i)
    expect(mockCreate).toHaveBeenCalledTimes(4) // MAX_LLM_ATTEMPTS
  })

  describe('options.instruction (M3-A5 regenerate support)', () => {
    test('is included in the prompt sent to Sonnet when present', async () => {
      mockCreate.mockResolvedValueOnce(claudeResponse(draftFields()))

      await generateProposal(opportunity(), { instruction: 'Make the opening punchier.' })

      const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
      expect(prompt).toContain('Make the opening punchier.')
    })

    test('is omitted from the prompt entirely when absent (backward compatible)', async () => {
      mockCreate.mockResolvedValueOnce(claudeResponse(draftFields()))

      await generateProposal(opportunity())

      const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
      expect(prompt).not.toContain('O utilizador pediu')
    })

    test('does not exempt the draft from the rate/price backstop even when the instruction asks for a rate', async () => {
      // The instruction itself doesn't matter here — validateDraft() runs on
      // the assembled text regardless of what was asked for. What's under
      // test is that an instruction requesting a rate doesn't somehow bypass
      // or weaken RATE_MENTION_PATTERN.
      mockCreate
        .mockResolvedValueOnce(
          claudeResponse(draftFields({ value_proposition: `Happy to work at my rate of $70/hour. ${wordsOf(100)}` }))
        )
        .mockResolvedValueOnce(claudeResponse(draftFields()))

      const result = await generateProposal(opportunity(), { instruction: 'Add my rate of $70/hour to the message.' })

      expect(mockCreate).toHaveBeenCalledTimes(2)
      expect(result.draft).not.toMatch(/\$\d/)
    })

    test('does not exempt the draft from the Jarvis/banned-phrase backstops either', async () => {
      mockCreate
        .mockResolvedValueOnce(claudeResponse(draftFields({ evidence: `Jarvis previously handled this. ${wordsOf(120)}` })))
        .mockResolvedValueOnce(claudeResponse(draftFields()))

      const result = await generateProposal(opportunity(), { instruction: 'Mention how capable the system is.' })

      expect(mockCreate).toHaveBeenCalledTimes(2)
      expect(result.draft.toLowerCase()).not.toContain('jarvis')
    })
  })
})
