const mockCreate = jest.fn()
jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockCreate } },
  }))
})

const mockLoadProfileContext = jest.fn()
jest.mock('../../../../src/services/agents/profileContext', () => ({
  loadProfileContext: mockLoadProfileContext,
}))

import { generateApplicationPackage } from '../../../../src/services/agents/marketing/employmentDrafter'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function opportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-1',
    original_url: 'https://remotive.com/remote-jobs/rm-1',
    title: 'AI Automation Specialist',
    description_raw: 'Full-time remote role building AI automation products with n8n and LLMs.',
    posted_at: new Date(),
    budget: { type: 'fixed', amount: 70000, currency: 'EUR', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
    employment_hint: 'full_time',
    opportunity_type: 'inbound_employment',
    ...overrides,
  }
}

function profile() {
  return {
    cv: 'Marcelo Pereira — CV content.',
    profile_md: 'Freelancer/builder profile.',
    target_roles: 'Technical Customer Success, AI Automation Specialist',
    pivot_narrative: 'Hospitality background pivoting into technical building.',
    offer_preferences: 'Remote only, EU timezone.',
    icp: null,
  }
}

function claudeResponse(payload: unknown) {
  return { choices: [{ message: { content: JSON.stringify(payload) } }] }
}

// Pads a sentence with innocuous filler words — used to satisfy
// employmentDrafter.ts's minimum-word floors (MIN_CV_SUMMARY_WORDS/
// MIN_COVER_LETTER_WORDS/MIN_WHY_ROLE_WORDS) without hand-counting prose,
// same convention as drafter.test.ts's wordsOf().
function wordsOf(count: number): string {
  return Array.from({ length: count }, (_, i) => `word${i}`).join(' ')
}

function applicationFields(overrides: Partial<Record<'cv_summary' | 'cover_letter' | 'why_this_role', string>> = {}) {
  return {
    cv_summary: `Automation-focused builder with hands-on n8n and LLM integration experience. ${wordsOf(20)}`,
    cover_letter: `Dear Hiring Team,\n\nI would love to bring my automation background to this role. ${wordsOf(100)}`,
    why_this_role: `This role lines up directly with my pivot from hospitality into technical building. ${wordsOf(15)}`,
    ...overrides,
  }
}

beforeEach(() => {
  mockCreate.mockReset()
  mockLoadProfileContext.mockReset().mockResolvedValue(profile())
})

describe('generateApplicationPackage', () => {
  test('returns cv_summary and cover_letter from Claude, with the fixed sign-off appended to the letter', async () => {
    const fields = applicationFields()
    mockCreate.mockResolvedValueOnce(claudeResponse(fields))

    const result = await generateApplicationPackage(opportunity())

    expect(result.cv_summary).toBe(fields.cv_summary)
    expect(result.cover_letter).toBe(`${fields.cover_letter}\n\nMarcelo Pereira\nmarcelopereira.space`)
  })

  test('typical_answers has exactly 4 entries in a fixed order: availability, PT/EU eligibility, work authorization, why this role', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(applicationFields()))

    const result = await generateApplicationPackage(opportunity())

    expect(result.typical_answers).toHaveLength(4)
    expect(result.typical_answers[0].question).toBe('What is your availability to start?')
    expect(result.typical_answers[1].question).toBe('Are you eligible to work remotely from Portugal/the EU for this role?')
    expect(result.typical_answers[2].question).toBe('Do you require visa or work-permit sponsorship?')
    expect(result.typical_answers[3].question).toBe('Why are you interested in this role?')
  })

  test('the first 3 typical_answers are deterministic — no LLM involved, always the same "yes, eligible" shape', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(applicationFields()))

    const result = await generateApplicationPackage(opportunity())

    expect(result.typical_answers[0].answer).toBe("I'm available to start immediately.")
    expect(result.typical_answers[1].answer).toContain('Yes')
    expect(result.typical_answers[1].answer).toContain('Portugal')
    expect(result.typical_answers[2].answer).toContain('No')
    expect(result.typical_answers[2].answer).toContain('sponsorship')
  })

  test('only the 4th typical answer ("why this role") comes from Claude', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(applicationFields({ why_this_role: 'Because this company builds exactly the kind of automation I want to own.' }))
    )

    const result = await generateApplicationPackage(opportunity())

    expect(result.typical_answers[3].answer).toBe('Because this company builds exactly the kind of automation I want to own.')
  })

  test('availableFrom option changes the availability answer to "from [Month Day]" instead of "immediately"', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(applicationFields()))
    const future = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)

    const result = await generateApplicationPackage(opportunity(), { availableFrom: future })

    const expectedText = `from ${future.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`
    expect(result.typical_answers[0].answer).toContain(expectedText)
  })

  test('sends cv, profile_md, target_roles and pivot_narrative to Claude, not offer_preferences', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(applicationFields()))

    await generateApplicationPackage(opportunity())

    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    expect(prompt).toContain('Marcelo Pereira — CV content.')
    expect(prompt).toContain('Freelancer/builder profile.')
    expect(prompt).toContain('Technical Customer Success, AI Automation Specialist')
    expect(prompt).toContain('Hospitality background pivoting into technical building.')
    expect(prompt).not.toContain('Remote only, EU timezone.')
  })

  test('includes the job title and description in the prompt sent to Claude', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(applicationFields()))

    await generateApplicationPackage(opportunity({ title: 'Remote Implementation Specialist' }))

    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    expect(prompt).toContain('Remote Implementation Specialist')
  })

  test('rejects and retries when the draft mentions "Jarvis" instead of writing as Marcelo in first person', async () => {
    mockCreate
      .mockResolvedValueOnce(
        claudeResponse(applicationFields({ cover_letter: `Jarvis has built exactly this kind of automation before. ${wordsOf(100)}` }))
      )
      .mockResolvedValueOnce(claudeResponse(applicationFields()))

    const result = await generateApplicationPackage(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.cover_letter.toLowerCase()).not.toContain('jarvis')
  })

  test('rejects and retries on a banned client name ("TZD")', async () => {
    mockCreate
      .mockResolvedValueOnce(claudeResponse(applicationFields({ cv_summary: `Delivered this exact system for TZD. ${wordsOf(20)}` })))
      .mockResolvedValueOnce(claudeResponse(applicationFields()))

    const result = await generateApplicationPackage(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.cv_summary).not.toContain('TZD')
  })

  test('rejects and retries on a banned phrase ("passionate")', async () => {
    mockCreate
      .mockResolvedValueOnce(
        claudeResponse(applicationFields({ why_this_role: `I am a passionate builder excited about this. ${wordsOf(15)}` }))
      )
      .mockResolvedValueOnce(claudeResponse(applicationFields()))

    const result = await generateApplicationPackage(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.typical_answers[3].answer.toLowerCase()).not.toContain('passionate')
  })

  test('rejects and retries when a field is under its minimum word floor (e.g. a one-word cv_summary)', async () => {
    mockCreate
      .mockResolvedValueOnce(claudeResponse(applicationFields({ cv_summary: 'Builder.' })))
      .mockResolvedValueOnce(claudeResponse(applicationFields()))

    const result = await generateApplicationPackage(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.cv_summary).toBe(applicationFields().cv_summary)
  })

  test('rejects and retries when the cover letter opens with the banned generic phrase, even after the salutation', async () => {
    mockCreate
      .mockResolvedValueOnce(
        claudeResponse(
          applicationFields({ cover_letter: `Dear Hiring Team,\n\nI am writing to express interest in this role. ${wordsOf(100)}` })
        )
      )
      .mockResolvedValueOnce(claudeResponse(applicationFields()))

    const result = await generateApplicationPackage(opportunity())

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.cover_letter.toLowerCase()).not.toContain('i am writing to')
  })

  test('throws after exhausting retries on persistently invalid output', async () => {
    mockCreate.mockResolvedValue(
      claudeResponse(applicationFields({ cover_letter: `Jarvis wrote this application. ${wordsOf(100)}` }))
    )

    await expect(generateApplicationPackage(opportunity())).rejects.toThrow(/invalid output/i)
    expect(mockCreate).toHaveBeenCalledTimes(4) // MAX_LLM_ATTEMPTS
  })

  test('throws when Claude omits a required field', async () => {
    mockCreate.mockResolvedValue(claudeResponse({ cv_summary: 'x', cover_letter: 'y' })) // missing why_this_role

    await expect(generateApplicationPackage(opportunity())).rejects.toThrow(/invalid output/i)
    expect(mockCreate).toHaveBeenCalledTimes(4)
  })
})
