const mockCreate = jest.fn()
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } })))

const mockLoadProfileContext = jest.fn()
jest.mock('../../../../src/services/agents/profileContext', () => ({ loadProfileContext: mockLoadProfileContext }))

import { scoreOpportunity } from '../../../../src/services/agents/marketing/matcher'
import {
  MISSING_MANDATORY_CAP_MANY,
  MISSING_MANDATORY_CAP_ONE,
  NO_MATCHER_FLAGS,
  missingMandatoryCapFor,
  parseMissingMandatory,
  readMatcherFlags,
} from '../../../../src/services/agents/marketing/matcherFlags'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

const PROFILE = { cv: 'CV', profile_md: 'PROFILE', target_roles: 'ROLES', pivot_narrative: 'PIVOT', offer_preferences: 'OFFER', icp: null }

const DESCRIPTION =
  'Full-time remote role. Requires 5+ years of Salesforce administration. ' +
  'Candidates must have a CISSP certification. Experience with HubSpot is a plus. ' +
  'A CPA certification is preferred but not required.'

function employment(): OpportunityRaw {
  return {
    platform: 'himalayas',
    platform_job_id: 'h-1',
    original_url: 'https://himalayas.app/x',
    title: 'AI Automation Specialist',
    description_raw: DESCRIPTION,
    posted_at: new Date(),
    budget: { type: 'unknown', amount: null, currency: 'USD', rate_min: null, rate_max: null },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme', country: null, rating: null, reviews_count: null },
    employment_hint: 'full_time',
  }
}

const SALESFORCE = { requirement: '5+ years Salesforce administration', evidence: 'Requires 5+ years of Salesforce administration' }
const GERMAN = { requirement: 'CISSP certification', evidence: 'Candidates must have a CISSP certification' }

// Sums to 78 (a HIGH match when nothing caps it).
const BREAKDOWN = { role_fit: 24, skills_fit: 20, seniority_fit: 12, eligibility_language_fit: 12, strategic_fit: 10 }

function answer(extra: Record<string, unknown> = {}, breakdown: Record<string, number> = BREAKDOWN) {
  const payload = { score_breakdown: breakdown, match_summary: 'Good fit.', fit_rationale: 'Overlap.', red_flags: [], ...extra }
  return { choices: [{ message: { content: JSON.stringify(payload) } }] }
}

const promptOf = () => mockCreate.mock.calls[0][0].messages[0].content as string
const SHADOW = { missingMandatoryPrompt: true, missingMandatoryCap: false }
const CAPPED = { missingMandatoryPrompt: true, missingMandatoryCap: true }

beforeEach(() => {
  mockCreate.mockReset()
  mockLoadProfileContext.mockReset().mockResolvedValue(PROFILE)
})

describe('flags', () => {
  test('both default off; only the exact string "true" turns one on', () => {
    expect(readMatcherFlags({})).toEqual(NO_MATCHER_FLAGS)
    expect(readMatcherFlags({ MATCHER_MISSING_MANDATORY_PROMPT: '1', MATCHER_MISSING_MANDATORY_CAP: 'TRUE' })).toEqual(NO_MATCHER_FLAGS)
    expect(readMatcherFlags({ MATCHER_MISSING_MANDATORY_PROMPT: 'true' })).toEqual(SHADOW)
  })
})

describe('missingMandatoryCapFor (the tiers)', () => {
  test('1 item -> 69, 2 or more -> 49, empty -> no cap', () => {
    expect(MISSING_MANDATORY_CAP_ONE).toBe(69)
    expect(MISSING_MANDATORY_CAP_MANY).toBe(49)
    expect(missingMandatoryCapFor(CAPPED, 0)).toBeNull()
    expect(missingMandatoryCapFor(CAPPED, 1)).toBe(69)
    expect(missingMandatoryCapFor(CAPPED, 2)).toBe(49)
    expect(missingMandatoryCapFor(CAPPED, 7)).toBe(49)
  })

  test('needs both flags', () => {
    expect(missingMandatoryCapFor(SHADOW, 2)).toBeNull()
    expect(missingMandatoryCapFor(NO_MATCHER_FLAGS, 2)).toBeNull()
    expect(missingMandatoryCapFor({ missingMandatoryPrompt: false, missingMandatoryCap: true }, 2)).toBeNull()
  })
})

describe('parseMissingMandatory (an item needs a valid quote)', () => {
  test('keeps items whose evidence is verbatim, short, and marks the requirement mandatory', () => {
    expect(parseMissingMandatory([SALESFORCE, GERMAN], DESCRIPTION)).toMatchObject({ items: [SALESFORCE, GERMAN], rejected: 0 })
  })

  test('the quote is matched ignoring case, spacing and curly quotes', () => {
    const item = { requirement: 'Salesforce', evidence: '  requires 5+  YEARS of salesforce administration ' }
    expect(parseMissingMandatory([item], DESCRIPTION).items).toHaveLength(1)
  })

  test('rejects evidence that is not in the description (invented), keeping the item and the reason', () => {
    const item = { requirement: 'AWS certification', evidence: 'AWS certification is required' }
    expect(parseMissingMandatory([item], DESCRIPTION)).toMatchObject({ items: [], rejected: 1, rejectedItems: [{ raw: item, reason: 'evidence is not in the description' }] })
  })

  test('rejects "plus", "preferred" and "nice to have" wording, even when the quote is real', () => {
    const plus = { requirement: 'HubSpot', evidence: 'Experience with HubSpot is a plus' }
    const preferred = { requirement: 'CPA', evidence: 'A CPA certification is preferred but not required' }
    expect(parseMissingMandatory([plus, preferred], DESCRIPTION)).toMatchObject({ items: [], rejected: 2 })
  })

  test('rejects a real quote with no mandatory wording', () => {
    const item = { requirement: 'Remote', evidence: 'Full-time remote role' }
    expect(parseMissingMandatory([item], DESCRIPTION)).toMatchObject({ items: [], rejected: 1 })
  })

  test('rejects evidence longer than 15 words', () => {
    const long = 'word '.repeat(16).trim() + ' required'
    const description = `${long}.`
    expect(parseMissingMandatory([{ requirement: 'x', evidence: long }], description)).toMatchObject({ items: [], rejected: 1 })
    const fifteen = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen required'
    expect(parseMissingMandatory([{ requirement: 'x', evidence: fifteen }], fifteen).items).toHaveLength(1)
  })

  test('drops malformed items and duplicates, and tolerates a non-array', () => {
    expect(parseMissingMandatory(undefined, DESCRIPTION)).toMatchObject({ items: [], rejected: 0 })
    expect(parseMissingMandatory('Salesforce', DESCRIPTION)).toMatchObject({ items: [], rejected: 0 })
    const result = parseMissingMandatory(['5y Salesforce', null, { requirement: 'x' }, SALESFORCE, { ...SALESFORCE }], DESCRIPTION)
    expect(result.items).toEqual([SALESFORCE])
    expect(result.rejected).toBe(4)
    expect(result.rejectedItems.map(r => r.reason)).toEqual(['no requirement', 'no requirement', 'no evidence', 'duplicate requirement'])
  })
})

describe('scoreOpportunity with the missing_mandatory flags', () => {
  test('flags off (the default): no prompt text, answer field ignored, score untouched', async () => {
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: [SALESFORCE] }))

    const result = await scoreOpportunity(employment(), NO_MATCHER_FLAGS)

    expect(promptOf()).not.toContain('missing_mandatory')
    expect(promptOf()).not.toContain('Requisitos obrigatórios')
    expect(result).toMatchObject({ score: 78, status: 'MATCH', missing_mandatory: [], missing_mandatory_rejected: 0 })
    expect(result.red_flags).toEqual([])
  })

  test('with no explicit flags the env decides, and the env default is off', async () => {
    mockCreate.mockResolvedValueOnce(answer())
    await scoreOpportunity(employment())
    expect(promptOf()).not.toContain('missing_mandatory')
  })

  test('shadow (prompt only): the prompt asks for requirement + exact quote, the list comes back, the score does not move', async () => {
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: [SALESFORCE, GERMAN] }))

    const result = await scoreOpportunity(employment(), SHADOW)

    expect(promptOf()).toContain('"missing_mandatory": [{ "requirement": string, "evidence": string }]')
    expect(promptOf()).toContain('no máximo 15 palavras')
    expect(result).toMatchObject({ score: 78, status: 'MATCH', missing_mandatory: [SALESFORCE, GERMAN] })
    expect(result.score_before_cap).toBeUndefined()
  })

  test('both flags, ONE missing requirement: total capped at 69 (LOW match), breakdown untouched, flagged and explained', async () => {
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: [SALESFORCE] }))

    const result = await scoreOpportunity(employment(), CAPPED)

    expect(result).toMatchObject({ score: 69, score_before_cap: 78, status: 'MATCH', priority: 'LOW' })
    expect(result.score_breakdown).toEqual(BREAKDOWN)
    expect(result.red_flags).toContain('MISSING_MANDATORY_CAP')
    expect(result.match_summary).toBe('Good fit.')
  })

  test('both flags, TWO or more: total capped at 49 and the posting goes to REVIEW', async () => {
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: [SALESFORCE, GERMAN] }))

    const result = await scoreOpportunity(employment(), CAPPED)

    expect(result).toMatchObject({ score: 49, score_before_cap: 78, status: 'REVIEW', priority: null })
    expect(result.match_summary).toContain('score capped from 78 to 49')
    expect(result.match_summary).toContain('5+ years Salesforce administration; CISSP certification')
  })

  test('items without a valid quote do not cap, and are counted as rejected', async () => {
    mockCreate.mockResolvedValueOnce(
      answer({ missing_mandatory: [{ requirement: 'HubSpot', evidence: 'Experience with HubSpot is a plus' }, { requirement: 'AWS', evidence: 'AWS is required' }] })
    )

    const result = await scoreOpportunity(employment(), CAPPED)

    expect(result).toMatchObject({ score: 78, missing_mandatory: [], missing_mandatory_rejected: 2 })
  })

  test('an empty list, a missing field or a non-array never caps', async () => {
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: [] }))
    expect((await scoreOpportunity(employment(), CAPPED)).score).toBe(78)
    mockCreate.mockResolvedValueOnce(answer())
    expect((await scoreOpportunity(employment(), CAPPED)).score).toBe(78)
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: 'Salesforce' }))
    expect((await scoreOpportunity(employment(), CAPPED)).score).toBe(78)
  })

  test('cap flag alone does nothing: without the prompt there is no list', async () => {
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: [SALESFORCE, GERMAN] }))

    const result = await scoreOpportunity(employment(), { missingMandatoryPrompt: false, missingMandatoryCap: true })

    expect(result).toMatchObject({ score: 78, missing_mandatory: [] })
  })

  test('a score already at or under its tier ceiling is left alone', async () => {
    const low = { role_fit: 14, skills_fit: 14, seniority_fit: 10, eligibility_language_fit: 10, strategic_fit: 10 } // 58
    mockCreate.mockResolvedValueOnce(answer({ missing_mandatory: [SALESFORCE] }, low))

    const result = await scoreOpportunity(employment(), CAPPED)

    expect(result.score).toBe(58)
    expect(result.score_before_cap).toBeUndefined()
    expect(result.red_flags).not.toContain('MISSING_MANDATORY_CAP')
  })
})

describe('parseMissingMandatory — requirements listed under a heading', () => {
  // Same structure as the Lemon.io posting: a "Requirements:" heading, bullets without "required".
  const LEMON = [
    'We have several open positions for Full-Stack React.js Developers.',
    'Requirements:',
    '5+ years of software development experience',
    'Commercial experience:',
    'React.js: 3+ years, Node.js: 5+ years, and Next.js: 2+ years',
    'OR',
    'React.js: 5+ years, Node.js: 3+ years, and Next.js: 2+ years',
    'Expertise in TypeScript, AWS and AI-assisted coding is a must.',
    'Other requirements:',
    'Strong self-organizational skills — ability to work full-time remotely',
    'Sounds good for you? Apply now!',
  ].join('\n')
  const item = (evidence: string) => ({ requirement: 'x', evidence })

  test('a bullet under "Requirements:" is accepted without any mandatory word in it', () => {
    expect(parseMissingMandatory([item('5+ years of software development experience')], LEMON)).toMatchObject({
      items: [item('5+ years of software development experience')],
      rejected: 0,
    })
  })

  test('an unknown sub-heading ("Commercial experience:") is skipped to reach "Requirements:"', () => {
    const result = parseMissingMandatory([item('React.js: 3+ years, Node.js: 5+ years, and Next.js: 2+ years')], LEMON)
    expect(result.items).toHaveLength(1)
  })

  test('"Other requirements:" counts, and so does a sentence with "must" on its own', () => {
    expect(parseMissingMandatory([item('Strong self-organizational skills — ability to work full-time remotely')], LEMON).items).toHaveLength(1)
    expect(parseMissingMandatory([item('Expertise in TypeScript, AWS and AI-assisted coding is a must')], LEMON).items).toHaveLength(1)
  })

  test('the same bullet under "Nice to have:" is rejected', () => {
    const description = 'Requirements:\nSQL\nNice to have:\n5+ years of Kubernetes experience\nBenefits:\nRemote'
    expect(parseMissingMandatory([item('5+ years of Kubernetes experience')], description)).toMatchObject({ items: [], rejected: 1 })
    expect(parseMissingMandatory([item('SQL')], description).items).toHaveLength(1)
  })

  test('"Preferred qualifications:" is optional, not a requirements heading', () => {
    const description = 'Preferred qualifications:\nA CPA certification'
    expect(parseMissingMandatory([item('A CPA certification')], description).rejected).toBe(1)
  })

  test('the word "required" in the sentence is enough with no heading at all', () => {
    const description = 'About the job. Five years of Python experience are required for this role.'
    expect(parseMissingMandatory([item('Five years of Python experience are required')], description).items).toHaveLength(1)
  })

  test('an optional heading wins even when the sentence says "required"', () => {
    const description = 'Nice to have:\nKubernetes experience (required by some clients)'
    expect(parseMissingMandatory([item('Kubernetes experience (required by some clients)')], description).rejected).toBe(1)
  })

  test('a bullet under another section ("Responsibilities:", "What we offer:") is not a requirement', () => {
    const description = 'Requirements:\nSQL\nResponsibilities:\nOwn the data pipeline end to end\nWhat we offer:\nA fully remote team'
    const result = parseMissingMandatory([item('Own the data pipeline end to end'), item('A fully remote team')], description)
    expect(result).toMatchObject({ items: [], rejected: 2 })
  })

  test('a heading on the same line counts: "Requirements: 5+ years of Go"', () => {
    const description = 'Requirements: 5+ years of Go experience and some Rust.'
    expect(parseMissingMandatory([item('5+ years of Go experience')], description).items).toHaveLength(1)
  })

  test('a bullet with no heading and no mandatory word is still rejected', () => {
    expect(parseMissingMandatory([item('5+ years of Go experience')], 'We like Go.\n5+ years of Go experience\nWe like Rust.').rejected).toBe(1)
  })

  test('markdown-style headings and bare headings without a colon work', () => {
    const description = '## Requirements\n5+ years of Go experience\n**Bonus**\nRust'
    expect(parseMissingMandatory([item('5+ years of Go experience')], description).items).toHaveLength(1)
    expect(parseMissingMandatory([item('Rust')], description).rejected).toBe(1)
  })
})

describe('parseMissingMandatory — "Who You Are:" style headings (LUZA structure)', () => {
  const LUZA = [
    "What You'll do:",
    'Define and implement the AI Risk Management framework.',
    'Who You Are:',
    "Bachelor's degree in Engineering, Management, Law, Information Security, or a related field.",
    'At least 5 years of experience in Risk Management, Compliance, Internal Audit, or Technology Risk.',
    'Experience in Internal Audit or Operational Risk Management is a plus.',
    "What you'll get:",
    'Remote Work whenever possible;',
  ].join('\n')
  const item = (evidence: string) => ({ requirement: 'x', evidence })

  test('bullets under "Who You Are:" are requirements', () => {
    expect(parseMissingMandatory([item('At least 5 years of experience in Risk Management, Compliance, Internal Audit, or Technology Risk.')], LUZA).items).toHaveLength(1)
  })

  test('"is a plus" is still rejected there; "What you\'ll do" and "What you\'ll get" are not requirements', () => {
    const result = parseMissingMandatory(
      [item('Experience in Internal Audit or Operational Risk Management is a plus.'), item('Define and implement the AI Risk Management framework.'), item('Remote Work whenever possible;')],
      LUZA
    )
    expect(result).toMatchObject({ items: [], rejected: 3 })
  })
})
