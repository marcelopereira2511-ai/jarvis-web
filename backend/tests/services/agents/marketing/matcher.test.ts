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

import { computeKeywordBump, scoreOpportunity, scoreOpportunityAsType, matchPriorityFor } from '../../../../src/services/agents/marketing/matcher'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

// Bloco 2: hard filter tests moved to hardFilters.test.ts, classification
// tests to classifier.test.ts. This file covers matcher.ts's own job —
// dispatch (classify → hard filter branch → rubric → Sonnet) and the
// freelance keyword bump — end to end.
//
// employment_hint is set explicitly on every fixture below so classification
// is deterministic regardless of title/description wording: scoreOpportunity
// tests exercise SCORING behavior, not classification (that's
// classifier.test.ts's job), so every fixture here must land confidently on
// one type (uncertain: false) unless a test is specifically about the
// TYPE_UNCERTAIN → REVIEW cap.
function opportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-1',
    original_url: 'https://remotive.com/remote-jobs/rm-1',
    title: 'n8n + Supabase Automation Engineer',
    description_raw: 'Build AI automation workflows integrating n8n, Supabase and Claude.',
    posted_at: new Date(),
    budget: { type: 'hourly', amount: null, currency: 'EUR', rate_min: 60, rate_max: 90 },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
    employment_hint: 'contract',
    ...overrides,
  }
}

function employmentOpportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return opportunity({
    title: 'AI Automation Specialist',
    description_raw: 'Full-time remote role building AI automation products.',
    budget: { type: 'fixed', amount: 70000, currency: 'EUR', rate_min: null, rate_max: null },
    employment_hint: 'full_time',
    ...overrides,
  })
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
}

function claudeResponse(payload: unknown) {
  return { choices: [{ message: { content: JSON.stringify(payload) } }] }
}

function validFreelanceClaudeOutput(overrides: Record<string, unknown> = {}) {
  return {
    score_breakdown: {
      technical_fit: 30,
      commercial_fit: 20,
      operational_fit: 18,
      strategic_fit: 12,
    },
    match_summary: 'Strong fit for the automation stack.',
    fit_rationale: 'Core stack overlap and healthy rate.',
    red_flags: [],
    ...overrides,
  }
}

function validEmploymentClaudeOutput(overrides: Record<string, unknown> = {}) {
  return {
    score_breakdown: {
      role_fit: 24,
      skills_fit: 20,
      seniority_fit: 12,
      eligibility_language_fit: 12,
      strategic_fit: 10,
    },
    match_summary: 'Strong fit for the target role.',
    fit_rationale: 'Role and skills line up with the target roles document.',
    red_flags: [],
    ...overrides,
  }
}

const PROFILE = {
  cv: 'CV_MARKER n8n Supabase React TypeScript Claude API projects',
  profile_md: 'PROFILE_MARKER builds AI agents and automations',
  target_roles: 'ROLES_MARKER Technical Customer Success',
  pivot_narrative: 'PIVOT_MARKER hospitality to builder',
  offer_preferences: 'OFFER_MARKER hourly rate 45 EUR',
  icp: null as string | null,
}

beforeEach(() => {
  mockCreate.mockReset()
  mockLoadProfileContext.mockReset().mockResolvedValue(PROFILE)
})

describe('computeKeywordBump', () => {
  test('no keywords → no bump', () => {
    expect(computeKeywordBump(opportunity({ title: 'Generic role', description_raw: 'Nothing relevant here.' }))).toEqual({
      keywords_matched: [],
      points_added: 0,
    })
  })

  test('n8n + claude → +4 points, never exceeds the 40 cap on its own', () => {
    const bump = computeKeywordBump(
      opportunity({ title: 'n8n automation', description_raw: 'Using Claude for orchestration.' })
    )
    expect(bump.points_added).toBe(4)
    expect(bump.keywords_matched.sort()).toEqual(['claude', 'n8n'])
  })

  test('caps at 3 counted keywords (+6) even when more than 3 match', () => {
    const bump = computeKeywordBump(
      opportunity({
        title: 'n8n AI Engineer',
        description_raw: 'AI automation project touching the EU AI Act, built with Claude.',
      })
    )
    expect(bump.points_added).toBe(6)
    expect(bump.keywords_matched).toHaveLength(3)
  })

  test('"tax" and "jest" never trigger a bump on their own', () => {
    const bump = computeKeywordBump(
      opportunity({ title: 'Freelance Tax Consultant', description_raw: 'Help clients with jest-based test suites and tax filings.' })
    )
    expect(bump).toEqual({ keywords_matched: [], points_added: 0 })
  })
})

describe('scoreOpportunity — dispatch (classify → hard filter → rubric)', () => {
  test('a hard-filter rejection never calls Sonnet, and carries the decided opportunity_type', async () => {
    const result = await scoreOpportunity(opportunity({ posted_at: daysAgo(20) }))

    expect(mockCreate).not.toHaveBeenCalled()
    expect(result).toEqual({
      status: 'REJECTED',
      score: null,
      priority: null,
      hard_filter_triggered: 'STALE_POSTING',
      score_breakdown: null,
      match_summary: 'Hard filter STALE_POSTING triggered — rejected before scoring (Sonnet not called).',
      fit_rationale: null,
      red_flags: [],
      keyword_bump: { keywords_matched: [], points_added: 0 },
      opportunity_type: 'inbound_freelance',
    })
  })

  test('employment: STALE_POSTING triggers past 30 days, not 14', async () => {
    const result = await scoreOpportunity(employmentOpportunity({ posted_at: daysAgo(31) }))
    expect(result).toMatchObject({ status: 'REJECTED', hard_filter_triggered: 'STALE_POSTING', opportunity_type: 'inbound_employment' })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test('employment: a permanent/full-time-worded posting is never hard-filtered (PERMANENT_POSITION removed)', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validEmploymentClaudeOutput()))
    const result = await scoreOpportunity(employmentOpportunity())
    expect(result.hard_filter_triggered).toBeNull()
  })

  test('freelance: reuses the shared NOT_REMOTE/OFF_PROFILE_STACK/NON_EU_ONLY/EXCLUDED_KEYWORD filters', async () => {
    const result = await scoreOpportunity(opportunity({ remote: false }))
    expect(result).toMatchObject({ hard_filter_triggered: 'NOT_REMOTE', opportunity_type: 'inbound_freelance' })
  })

  test('employment: NO_WORK_AUTHORIZATION rejects before Sonnet is called', async () => {
    const result = await scoreOpportunity(
      employmentOpportunity({ description_raw: 'Security clearance required. Full-time remote role.' })
    )
    expect(result).toMatchObject({ hard_filter_triggered: 'NO_WORK_AUTHORIZATION', opportunity_type: 'inbound_employment' })
    expect(mockCreate).not.toHaveBeenCalled()
  })
})

describe('scoreOpportunity — freelance scoring (unchanged behavior)', () => {
  test('scores a strong n8n + Supabase opportunity as MATCH/URGENT', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(
        validFreelanceClaudeOutput({
          score_breakdown: { technical_fit: 34, commercial_fit: 24, operational_fit: 19, strategic_fit: 14 },
        })
      )
    )

    const result = await scoreOpportunity(
      opportunity({ title: 'n8n + Supabase Automation', description_raw: 'AI automation build using n8n, Supabase and Claude.' })
    )

    // technical_fit 34 + bump 6 (n8n/claude/ai automation... capped at 3) = 40
    expect(result.score_breakdown?.technical_fit).toBe(40)
    expect(result.score).toBeGreaterThanOrEqual(75)
    expect(result.status).toBe('MATCH')
    expect(result.priority).toBe('URGENT')
    expect(result.opportunity_type).toBe('inbound_freelance')
  })

  test('adds the keyword bump on top deterministically, capped at 40', async () => {
    // bump here is 4 (n8n + claude), so the schema's technical_fit max is 36
    // — Claude returning exactly that max still can't push the final,
    // bump-added technical_fit past 40.
    mockCreate.mockResolvedValueOnce(
      claudeResponse(validFreelanceClaudeOutput({ score_breakdown: { technical_fit: 36, commercial_fit: 10, operational_fit: 10, strategic_fit: 5 } }))
    )

    const result = await scoreOpportunity(
      opportunity({ title: 'n8n project', description_raw: 'Simple n8n task, also mentions Claude.' })
    )

    expect(result.score_breakdown?.technical_fit).toBe(40)
  })

  test('caps technical_fit sent to Claude at (40 - bump) via the prompt/schema', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput()))

    await scoreOpportunity(opportunity({ title: 'n8n Claude project', description_raw: 'n8n + Claude + AI automation + AI Engineer role' }))

    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    // bump capped at 3 keywords (+6), so technical_fit max communicated is 34
    expect(prompt).toContain('(0-34)')
  })

  test('below-threshold score (< 50) is REJECTED with a code-generated summary, discarding Claude\'s own text', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(
        validFreelanceClaudeOutput({
          score_breakdown: { technical_fit: 5, commercial_fit: 5, operational_fit: 5, strategic_fit: 5 },
          match_summary: 'This should never be persisted.',
          fit_rationale: 'Neither should this.',
        })
      )
    )

    const result = await scoreOpportunity(opportunity({ title: 'Unrelated role', description_raw: 'Nothing matching our stack.' }))

    expect(result.status).toBe('REJECTED')
    expect(result.priority).toBeNull()
    expect(result.score).toBe(20)
    expect(result.match_summary).toBe('Score 20 — below match threshold (50), archived.')
    expect(result.fit_rationale).toBeNull()
  })

  function breakdownFor(target: number) {
    let remaining = target
    const technical_fit = Math.min(remaining, 40)
    remaining -= technical_fit
    const commercial_fit = Math.min(remaining, 25)
    remaining -= commercial_fit
    const operational_fit = Math.min(remaining, 20)
    remaining -= operational_fit
    const strategic_fit = Math.min(remaining, 15)
    return { technical_fit, commercial_fit, operational_fit, strategic_fit }
  }

  test('threshold boundaries: 85→URGENT, 84→HIGH, 70→HIGH, 69→LOW, 50→LOW, 49→REVIEW, 40→REVIEW, 39→REJECTED', async () => {
    const cases: [number, string, string | null][] = [
      [85, 'MATCH', 'URGENT'],
      [84, 'MATCH', 'HIGH'],
      [70, 'MATCH', 'HIGH'],
      [69, 'MATCH', 'LOW'],
      [50, 'MATCH', 'LOW'],
      [49, 'REVIEW', null],
      [40, 'REVIEW', null],
      [39, 'REJECTED', null],
    ]

    for (const [target, expectedStatus, expectedPriority] of cases) {
      mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput({ score_breakdown: breakdownFor(target) })))

      const result = await scoreOpportunity(opportunity({ title: 'Plain role', description_raw: 'No bump keywords here.' }))

      expect(result.score).toBe(target)
      expect(result.status).toBe(expectedStatus)
      expect(result.priority).toBe(expectedPriority)
    }
  })

  test('retries once on invalid JSON and succeeds on the second attempt', async () => {
    mockCreate
      .mockResolvedValueOnce({ choices: [{ message: { content: 'not json' } }] })
      .mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput()))

    const result = await scoreOpportunity(opportunity({ title: 'Plain role', description_raw: 'No bump keywords.' }))

    expect(mockCreate).toHaveBeenCalledTimes(2)
    expect(result.status).toBe('MATCH')
  })

  test('throws after exhausting retries on persistently invalid output', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'still not json' } }] })

    await expect(scoreOpportunity(opportunity())).rejects.toThrow(/invalid output/i)
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  test('the prompt carries the CV, profile, target roles and offer from the profile documents', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput()))

    await scoreOpportunity(opportunity())

    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    expect(prompt).toContain('CV_MARKER n8n Supabase React TypeScript Claude API projects')
    expect(prompt).toContain('PROFILE_MARKER builds AI agents and automations')
    expect(prompt).toContain('ROLES_MARKER Technical Customer Success')
    expect(prompt).toContain('OFFER_MARKER hourly rate 45 EUR')
  })

  test('the freelance scoring rubric itself is unchanged (dimensions and maxima)', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput()))

    await scoreOpportunity(opportunity())

    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    expect(prompt).toContain('B. Fit Comercial (max 25)')
    expect(prompt).toContain('C. Fit Operacional (max 20)')
    expect(prompt).toContain('D. Fit Estratégico (max 15)')
  })

  test('caps the answer length so OpenRouter does not reserve the whole 64k-token output budget per request', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput()))

    await scoreOpportunity(opportunity())

    const { max_tokens } = mockCreate.mock.calls[0][0]
    expect(max_tokens).toBeGreaterThanOrEqual(1000)
    expect(max_tokens).toBeLessThanOrEqual(4000)
  })

  test('a profile that cannot be loaded fails the match loudly instead of scoring without it', async () => {
    mockLoadProfileContext.mockRejectedValue(new Error('[Profile] profile_documents is missing required documents: cv'))

    await expect(scoreOpportunity(opportunity())).rejects.toThrow('missing required documents')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test('a hard-filtered opportunity never reads the profile (zero-cost path preserved)', async () => {
    await scoreOpportunity(opportunity({ posted_at: daysAgo(20) }))

    expect(mockLoadProfileContext).not.toHaveBeenCalled()
    expect(mockCreate).not.toHaveBeenCalled()
  })
})

describe('scoreOpportunity — employment scoring (Bloco 2)', () => {
  test('scores a strong employment match as MATCH, using the 5-dimension employment rubric', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validEmploymentClaudeOutput()))

    const result = await scoreOpportunity(employmentOpportunity())

    // 24 + 20 + 12 + 12 + 10 = 78
    expect(result.score).toBe(78)
    expect(result.status).toBe('MATCH')
    expect(result.priority).toBe('HIGH')
    expect(result.opportunity_type).toBe('inbound_employment')
    expect(result.score_breakdown).toEqual({
      role_fit: 24,
      skills_fit: 20,
      seniority_fit: 12,
      eligibility_language_fit: 12,
      strategic_fit: 10,
    })
  })

  test('no keyword bump is applied to employment scoring', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validEmploymentClaudeOutput()))

    const result = await scoreOpportunity(
      employmentOpportunity({ title: 'n8n AI Engineer role', description_raw: 'Uses n8n, Claude, and the EU AI Act framework.' })
    )

    expect(result.keyword_bump).toEqual({ keywords_matched: [], points_added: 0 })
    // role_fit stays exactly what Claude returned — no bump math applied to any employment dimension.
    expect(result.score_breakdown?.role_fit).toBe(24)
  })

  test('the employment prompt uses the 5-dimension rubric text, not the freelance one', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validEmploymentClaudeOutput()))

    await scoreOpportunity(employmentOpportunity())

    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    expect(prompt).toContain('A. Fit de Role (max 30)')
    expect(prompt).toContain('B. Fit de Skills (max 25)')
    expect(prompt).toContain('C. Fit de Senioridade (max 15)')
    expect(prompt).toContain('D. Elegibilidade e Língua (max 15)')
    expect(prompt).not.toContain('A. Fit Técnico')
  })

  test('below-threshold employment score is REJECTED with a code-generated summary', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(
        validEmploymentClaudeOutput({
          score_breakdown: { role_fit: 5, skills_fit: 5, seniority_fit: 5, eligibility_language_fit: 5, strategic_fit: 5 },
        })
      )
    )

    const result = await scoreOpportunity(employmentOpportunity())

    expect(result.status).toBe('REJECTED')
    expect(result.score).toBe(25)
    expect(result.match_summary).toBe('Score 25 — below match threshold (50), archived.')
  })
})

describe('scoreOpportunity — TYPE_UNCERTAIN caps the outcome at REVIEW', () => {
  test('a close classification call never produces an automatic MATCH, even with a high score', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(validFreelanceClaudeOutput({ score_breakdown: { technical_fit: 40, commercial_fit: 25, operational_fit: 20, strategic_fit: 15 } }))
    )

    // No employment_hint, no text markers, platform='manual' (no tiebreak) — only
    // the weak hourly-budget signal fires (freelance +1, employment 0), a 1-point
    // margin that's still under the 2-point uncertainty threshold.
    const result = await scoreOpportunity(
      opportunity({ employment_hint: undefined, title: 'Generic Role', description_raw: 'Nothing distinctive.', platform: 'manual' })
    )

    expect(result.status).toBe('REVIEW')
    expect(result.priority).toBeNull()
    expect(result.match_summary).toContain('TYPE_UNCERTAIN')
    // Also a machine-readable flag now (match_summary stays the fallback for older rows).
    expect(result.red_flags).toContain('TYPE_UNCERTAIN')
    expect(result.red_flags).not.toContain('SCORE_IN_REVIEW_BAND')
  })

  test('an uncertain classification inside the review band is REVIEW with both flags and both notes', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(validFreelanceClaudeOutput({ score_breakdown: { technical_fit: 20, commercial_fit: 12, operational_fit: 8, strategic_fit: 5 } }))
    )

    const result = await scoreOpportunity(
      opportunity({ employment_hint: undefined, title: 'Generic Role', description_raw: 'Nothing distinctive.', platform: 'manual' })
    )

    expect(result.score).toBe(45)
    expect(result.status).toBe('REVIEW')
    expect(result.red_flags).toEqual(expect.arrayContaining(['SCORE_IN_REVIEW_BAND', 'TYPE_UNCERTAIN']))
    expect(result.match_summary).toContain('score 45 in review band (40-49)')
    expect(result.match_summary).toContain('TYPE_UNCERTAIN')
  })

  test('an uncertain classification below the match floor is still REJECTED, not REVIEW', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(validFreelanceClaudeOutput({ score_breakdown: { technical_fit: 5, commercial_fit: 5, operational_fit: 5, strategic_fit: 5 } }))
    )

    const result = await scoreOpportunity(
      opportunity({ employment_hint: undefined, title: 'Generic Role', description_raw: 'Nothing distinctive.', platform: 'manual' })
    )

    expect(result.status).toBe('REJECTED')
  })
})

describe('scoreOpportunity — review band 40-49 (only former rejections move; no MATCH changes)', () => {
  function freelanceBreakdown(target: number) {
    const technical_fit = Math.min(target, 40)
    const commercial_fit = Math.min(target - technical_fit, 25)
    const operational_fit = Math.min(target - technical_fit - commercial_fit, 20)
    return { technical_fit, commercial_fit, operational_fit, strategic_fit: target - technical_fit - commercial_fit - operational_fit }
  }
  function employmentBreakdown(target: number) {
    const role_fit = Math.min(target, 30)
    const skills_fit = Math.min(target - role_fit, 25)
    const seniority_fit = Math.min(target - role_fit - skills_fit, 15)
    const eligibility_language_fit = Math.min(target - role_fit - skills_fit - seniority_fit, 15)
    return { role_fit, skills_fit, seniority_fit, eligibility_language_fit, strategic_fit: target - role_fit - skills_fit - seniority_fit - eligibility_language_fit }
  }

  test.each([
    [39, 'REJECTED', false],
    [40, 'REVIEW', true],
    [49, 'REVIEW', true],
    [50, 'MATCH', false],
  ])('freelance %i → %s (band flag: %s)', async (target, status, inBand) => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput({ score_breakdown: freelanceBreakdown(target), red_flags: ['Tight deadline'] })))
    const result = await scoreOpportunity(opportunity({ title: 'Plain role', description_raw: 'No bump keywords here.' }))
    expect(result.score).toBe(target)
    expect(result.status).toBe(status)
    expect(result.red_flags.includes('SCORE_IN_REVIEW_BAND')).toBe(inBand)
    expect(result.red_flags).toContain('Tight deadline')
    expect(result.red_flags).not.toContain('TYPE_UNCERTAIN')
    if (status === 'REVIEW') {
      expect(result.priority).toBeNull()
      expect(result.match_summary).toBe(`Strong fit for the automation stack. [score ${target} in review band (40-49)]`)
      expect(result.fit_rationale).toBe('Core stack overlap and healthy rate.')
    }
    if (status === 'MATCH') expect(result.priority).toBe('LOW')
  })

  test.each([
    [39, 'REJECTED'],
    [40, 'REVIEW'],
    [49, 'REVIEW'],
    [50, 'MATCH'],
  ])('employment %i → %s', async (target, status) => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validEmploymentClaudeOutput({ score_breakdown: employmentBreakdown(target) })))
    const result = await scoreOpportunity(employmentOpportunity())
    expect(result.score).toBe(target)
    expect(result.status).toBe(status)
  })
})

describe('scoreOpportunityAsType — forced re-score (promote with a different type)', () => {
  test('never TYPE_UNCERTAIN — a REVIEW outcome can only come from the 40-49 band', async () => {
    mockCreate.mockResolvedValueOnce(
      claudeResponse(validEmploymentClaudeOutput({ score_breakdown: { role_fit: 15, skills_fit: 12, seniority_fit: 8, eligibility_language_fit: 6, strategic_fit: 4 } }))
    )
    

    const result = await scoreOpportunityAsType(employmentOpportunity(), 'inbound_employment')

    expect(result.score).toBe(45)
    expect(result.status).toBe('REVIEW')
    expect(result.red_flags).toEqual(['SCORE_IN_REVIEW_BAND'])
    expect(result.red_flags).not.toContain('TYPE_UNCERTAIN')
    expect(result.match_summary).not.toContain('TYPE_UNCERTAIN')
  })

  test('scores against the forced type\'s rubric, not the stored one', async () => {
    mockCreate.mockResolvedValueOnce(claudeResponse(validEmploymentClaudeOutput()))
    

    // A freelance-shaped fixture forced to score as employment.
    const result = await scoreOpportunityAsType(opportunity({ employment_hint: 'contract' }), 'inbound_employment')

    expect(result.opportunity_type).toBe('inbound_employment')
    expect(Object.keys(result.score_breakdown ?? {})).toEqual(['role_fit', 'skills_fit', 'seniority_fit', 'eligibility_language_fit', 'strategic_fit'])
  })

  test('a hard-filter rejection under the forced type still short-circuits before Sonnet', async () => {
    

    const result = await scoreOpportunityAsType(employmentOpportunity({ posted_at: daysAgo(31) }), 'inbound_employment')

    expect(result.status).toBe('REJECTED')
    expect(result.hard_filter_triggered).toBe('STALE_POSTING')
    expect(mockCreate).not.toHaveBeenCalled()
  })
})

describe('matchPriorityFor', () => {
  test.each([
    [85, 'URGENT'],
    [84, 'HIGH'],
    [70, 'HIGH'],
    [69, 'LOW'],
    [40, 'LOW'],
  ])('%i -> %s', (score, expected) => {
    expect(matchPriorityFor(score)).toBe(expected)
  })
})

describe('model selection (B8b)', () => {
  const savedPipeline = process.env.PIPELINE_MODEL
  const savedMatcher = process.env.MATCHER_MODEL
  afterEach(() => {
    process.env.PIPELINE_MODEL = savedPipeline
    process.env.MATCHER_MODEL = savedMatcher
    if (savedPipeline === undefined) delete process.env.PIPELINE_MODEL
    if (savedMatcher === undefined) delete process.env.MATCHER_MODEL
  })

  test('scores with claude-sonnet-5.5 by default', async () => {
    delete process.env.PIPELINE_MODEL
    delete process.env.MATCHER_MODEL
    mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput()))
    await scoreOpportunity(opportunity({ title: 'n8n project', description_raw: 'Simple n8n task.' }))
    expect(mockCreate.mock.calls[0][0].model).toBe('anthropic/claude-sonnet-5.5')
  })

  test('PIPELINE_MODEL reverts the matcher to 4-6 without touching code', async () => {
    process.env.PIPELINE_MODEL = 'anthropic/claude-sonnet-4-6'
    mockCreate.mockResolvedValueOnce(claudeResponse(validFreelanceClaudeOutput()))
    await scoreOpportunity(opportunity({ title: 'n8n project', description_raw: 'Simple n8n task.' }))
    expect(mockCreate.mock.calls[0][0].model).toBe('anthropic/claude-sonnet-4-6')
  })
})
