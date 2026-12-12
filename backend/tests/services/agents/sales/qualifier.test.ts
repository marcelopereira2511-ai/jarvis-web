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

import { qualifyLead, checkHardFilters, priorityFor, type QualifierInput } from '../../../../src/services/agents/sales/qualifier'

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
    emailAddress: null,
    ...overrides,
  }
}

function claudeResponse(payload: unknown) {
  return { choices: [{ message: { content: JSON.stringify(payload) } }] }
}

const alwaysNotOptedOut = async () => false
const alwaysOptedOut = async () => true

const PROFILE = {
  cv: 'CV_MARKER full curriculum text',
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

describe('checkHardFilters', () => {
  test('returns null when no filter is triggered', async () => {
    await expect(checkHardFilters(baseInput(), alwaysNotOptedOut)).resolves.toBeNull()
  })

  test('H1: rejects companies with >200 FTE', async () => {
    await expect(
      checkHardFilters(baseInput({ headcountEstimate: '201-500' }), alwaysNotOptedOut)
    ).resolves.toBe('H1')
  })

  test('H2: rejects companies with enterprise stack visible', async () => {
    await expect(
      checkHardFilters(baseInput({ toolsMentioned: ['salesforce'] }), alwaysNotOptedOut)
    ).resolves.toBe('H2')
  })

  test('H3: rejects companies in an excluded sector', async () => {
    await expect(
      checkHardFilters(baseInput({ rawText: 'We are a retail chain with 50 physical stores.' }), alwaysNotOptedOut)
    ).resolves.toBe('H3')
  })

  test('H3: rejects a political party by name (e.g. "Partij voor de Dieren")', async () => {
    await expect(
      checkHardFilters(baseInput({ name: 'Partij voor de Dieren', rawText: 'Animal rights organization.' }), alwaysNotOptedOut)
    ).resolves.toBe('H3')
  })

  test('H3: rejects a political/advocacy stichting by rawText even when the name is neutral', async () => {
    await expect(
      checkHardFilters(
        baseInput({ name: 'Stichting Toekomst', rawText: 'We campaign for democratie and political advocacy on climate policy.' }),
        alwaysNotOptedOut
      )
    ).resolves.toBe('H3')
  })

  test('H3: political pattern is case-insensitive and matches "politiek" too', async () => {
    await expect(
      checkHardFilters(baseInput({ name: 'Stichting X', rawText: 'Onze politieke advocacy campagne.' }), alwaysNotOptedOut)
    ).resolves.toBe('H3')
  })

  describe('H3 sector patterns — staffing exemption and mention threshold', () => {
    const filler = (n: number) => 'We help companies find the right people for their teams. '.repeat(n)

    test('staffing: never rejects on the sector patterns — a recruiter lists the sectors it serves', async () => {
      const text =
        'Recruitment agency. ' + filler(20) +
        'We place candidates in Retail, Light Industrial, Healthcare and Government roles. ' +
        'Manufacturing and retail clients trust us. Our healthcare and government desks are growing.'
      await expect(
        checkHardFilters(baseInput({ sectorFitCategory: 'staffing', name: 'Some Recruitment', rawText: text }), alwaysNotOptedOut)
      ).resolves.toBeNull()
    })

    test('staffing: the political filter still applies', async () => {
      await expect(
        checkHardFilters(
          baseInput({ sectorFitCategory: 'staffing', rawText: filler(30) + 'Policy and advocacy for the party.' }),
          alwaysNotOptedOut
        )
      ).resolves.toBe('H3')
    })

    test('other sectors: a single mention deep in the text does not reject', async () => {
      await expect(
        checkHardFilters(baseInput({ rawText: filler(40) + 'One of our clients is a retail chain.' }), alwaysNotOptedOut)
      ).resolves.toBeNull()
    })

    test('other sectors: two mentions, both late, still do not reject', async () => {
      await expect(
        checkHardFilters(
          baseInput({ rawText: filler(40) + 'A retail client. ' + filler(2) + 'Another retail client.' }),
          alwaysNotOptedOut
        )
      ).resolves.toBeNull()
    })

    test('other sectors: a single mention in the first 20% of the text rejects', async () => {
      await expect(
        checkHardFilters(baseInput({ rawText: 'We are a retail company. ' + filler(40) }), alwaysNotOptedOut)
      ).resolves.toBe('H3')
    })

    test('other sectors: three mentions anywhere reject, even when all are late', async () => {
      await expect(
        checkHardFilters(
          baseInput({ rawText: filler(40) + 'Our hospital work. The hospital wing. A hospital partner.' }),
          alwaysNotOptedOut
        )
      ).resolves.toBe('H3')
    })

    test('the threshold is counted per pattern, not across patterns', async () => {
      await expect(
        checkHardFilters(
          baseInput({ rawText: filler(40) + 'A retail client. A hospital client. A government client.' }),
          alwaysNotOptedOut
        )
      ).resolves.toBeNull()
    })

    test('the political filter keeps rejecting on a single late mention (unchanged)', async () => {
      await expect(
        checkHardFilters(baseInput({ rawText: filler(40) + 'We support political advocacy.' }), alwaysNotOptedOut)
      ).resolves.toBe('H3')
    })
  })

  describe('H3 political filter — "partij" only as "politieke partij"', () => {
    test('does not reject "partij" used as an ordinary word (third party / which party)', async () => {
      await expect(
        checkHardFilters(
          baseInput({ rawText: 'Gegevens van een derde partij. Wij weten welke partij voor uw bedrijf het meest geschikt is.' }),
          alwaysNotOptedOut
        )
      ).resolves.toBeNull()
    })

    test('rejects the two words together in the page text', async () => {
      await expect(
        checkHardFilters(baseInput({ rawText: 'Wij zijn een politieke partij met een programma.' }), alwaysNotOptedOut)
      ).resolves.toBe('H3')
    })

    test('"politieke partij" is matched case-insensitively across a line break or extra spaces', async () => {
      await expect(
        checkHardFilters(baseInput({ rawText: 'Onze Politieke\n  Partij groeit.' }), alwaysNotOptedOut)
      ).resolves.toBe('H3')
    })

    test('rejects "politieke partij" in the company name', async () => {
      await expect(
        checkHardFilters(baseInput({ name: 'Politieke Partij Nieuw', rawText: 'Welkom.' }), alwaysNotOptedOut)
      ).resolves.toBe('H3')
    })

    test('a registered party name starting with "Partij voor/van" is still rejected by name', async () => {
      await expect(
        checkHardFilters(baseInput({ name: 'Partij van de Arbeid', rawText: 'Welkom.' }), alwaysNotOptedOut)
      ).resolves.toBe('H3')
    })

    test('a trading name that merely contains "partij" is not rejected by name', async () => {
      await expect(
        checkHardFilters(baseInput({ name: 'Partijdiensten Nederland B.V.', rawText: 'Wij verhuren feesttenten.' }), alwaysNotOptedOut)
      ).resolves.toBeNull()
    })

    test('the other political words still reject on their own', async () => {
      await expect(checkHardFilters(baseInput({ rawText: 'Forum voor democratie.' }), alwaysNotOptedOut)).resolves.toBe('H3')
      await expect(checkHardFilters(baseInput({ rawText: 'Onze politiek is helder.' }), alwaysNotOptedOut)).resolves.toBe('H3')
      await expect(checkHardFilters(baseInput({ rawText: 'Policy and advocacy work.' }), alwaysNotOptedOut)).resolves.toBe('H3')
    })
  })

  test('H3: does not false-positive on unrelated companies with a neutral name and rawText', async () => {
    await expect(checkHardFilters(baseInput(), alwaysNotOptedOut)).resolves.toBeNull()
  })

  test('H5: rejects companies whose entire headcount range is below 3', async () => {
    await expect(checkHardFilters(baseInput({ headcountEstimate: '1-2' }), alwaysNotOptedOut)).resolves.toBe(
      'H5'
    )
  })

  test('H5: does NOT reject a wide bucket like "2-10" just because its floor dips below 3', async () => {
    // Regression test for a real bug found in live calibration testing: Fixers
    // Group (the Spec's own flagship ICP example) reports headcount as "2-10"
    // and was being hard-rejected because the OLD logic checked the bucket's
    // lower bound. The company could plausibly be anywhere in that range, so
    // only the upper bound being tiny should trigger H5.
    await expect(
      checkHardFilters(baseInput({ headcountEstimate: '2-10' }), alwaysNotOptedOut)
    ).resolves.toBeNull()
  })

  test('H6: rejects companies outside the EU', async () => {
    await expect(checkHardFilters(baseInput({ country: 'US' }), alwaysNotOptedOut)).resolves.toBe('H6')
  })

  test('H7: rejects tech companies whose core business is software', async () => {
    await expect(
      checkHardFilters(
        baseInput({ rawText: 'We build a SaaS platform for logistics companies.' }),
        alwaysNotOptedOut
      )
    ).resolves.toBe('H7')
  })

  test('H8: rejects when the email is on the opt-out list', async () => {
    await expect(
      checkHardFilters(baseInput({ emailAddress: 'stop@example.com' }), alwaysOptedOut)
    ).resolves.toBe('H8')
  })

  test('does not check opt-out at all when no email address is available', async () => {
    const isOptedOut = jest.fn().mockResolvedValue(true)
    await checkHardFilters(baseInput({ emailAddress: null }), isOptedOut)
    expect(isOptedOut).not.toHaveBeenCalled()
  })

  test('H9: rejects a "Stichting" with cultural/musical/artistic activity and no B2B signal', async () => {
    await expect(
      checkHardFilters(
        baseInput({ name: 'Stichting Kamerorkest Amsterdam', rawText: 'Wij organiseren klassieke muziekconcerten.' }),
        alwaysNotOptedOut
      )
    ).resolves.toBe('H9')
  })

  test('H9: does not reject a "Stichting" whose cultural activity is described as a clear B2B operation', async () => {
    await expect(
      checkHardFilters(
        baseInput({
          name: 'Stichting Kamerorkest Amsterdam',
          rawText: 'Wij organiseren klassieke muziekconcerten en bieden zakelijke evenementen voor corporate clients.',
        }),
        alwaysNotOptedOut
      )
    ).resolves.toBeNull()
  })

  test('H9: does not reject a "Stichting" with no cultural/artistic activity at all', async () => {
    await expect(
      checkHardFilters(baseInput({ name: 'Stichting Beheer Bedrijfspand' }), alwaysNotOptedOut)
    ).resolves.toBeNull()
  })

  test('H10: rejects a touristic-sector company (not a "Stichting") with no B2B signal', async () => {
    await expect(
      checkHardFilters(
        baseInput({ name: 'Amsterdam City Tours BV', rawText: 'Wij bieden toeristische rondleidingen door de stad.' }),
        alwaysNotOptedOut
      )
    ).resolves.toBe('H10')
  })

  test('H10: rejects a cultural-sector company (not a "Stichting") with no B2B signal', async () => {
    await expect(
      checkHardFilters(baseInput({ name: 'Galerie Noord BV', rawText: 'Een kunstgalerij met wisselende exposities.' }), alwaysNotOptedOut)
    ).resolves.toBe('H10')
  })

  test('H10: does not reject a touristic/cultural company with a clear B2B operational signal', async () => {
    await expect(
      checkHardFilters(
        baseInput({
          name: 'Amsterdam City Tours BV',
          rawText: 'Wij bieden toeristische rondleidingen en zakelijke teambuilding voor corporate clients.',
        }),
        alwaysNotOptedOut
      )
    ).resolves.toBeNull()
  })

  test('H11: rejects a company with a past year in its name (one-off event already happened)', async () => {
    await expect(
      checkHardFilters(baseInput({ name: 'World Congress 2013 Foundation' }), alwaysNotOptedOut)
    ).resolves.toBe('H11')
  })

  test('H11: does not reject a company carrying the current year in its name', async () => {
    const currentYear = new Date().getFullYear()
    await expect(
      checkHardFilters(baseInput({ name: `Fixers Group ${currentYear}` }), alwaysNotOptedOut)
    ).resolves.toBeNull()
  })

  test('H11: does not reject a company carrying a future year in its name', async () => {
    const futureYear = new Date().getFullYear() + 1
    await expect(
      checkHardFilters(baseInput({ name: `Trade Fair ${futureYear} Edition` }), alwaysNotOptedOut)
    ).resolves.toBeNull()
  })

  test('H11: is not triggered by the word "congress" alone with no year (SBI 8230 is this pipeline\'s own core ICP)', async () => {
    await expect(
      checkHardFilters(baseInput({ name: 'Amsterdam Congress Centre BV' }), alwaysNotOptedOut)
    ).resolves.toBeNull()
  })
})

describe('qualifyLead', () => {
  test('rejects immediately without calling Claude when a hard filter triggers', async () => {
    const result = await qualifyLead(baseInput({ toolsMentioned: ['salesforce'] }), alwaysNotOptedOut)

    expect(result.status).toBe('REJECTED')
    expect(result.score).toBeNull()
    expect(result.hardFilterTriggered).toBe('H2')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  test("computes total score from Claude's breakdown and marks HIGH priority at >=75", async () => {
    mockCreate.mockResolvedValue(
      claudeResponse({
        score_breakdown: { operational_fit: 30, financial_fit: 20, access_fit: 15, sector_fit: 15 },
        budget_confidence: 'HIGH',
        manual_process_indicators: ['WhatsApp coordination', 'Excel spreadsheets'],
        qualification_summary: 'Strong fit — boutique events agency with manual operations.',
        pain_hypothesis: 'Manual coordination across many suppliers wastes time.',
        suggested_angle: 'Automate supplier coordination.',
        red_flags: [],
      })
    )

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.score).toBe(80)
    expect(result.status).toBe('QUALIFIED')
    expect(result.priority).toBe('HIGH')
    expect(result.scoreBreakdown).toEqual({
      operationalFit: 30,
      financialFit: 20,
      accessFit: 15,
      sectorFit: 15,
    })
  })

  function scoreOf(total: number) {
    // Spreads a total over the four rubric dimensions (each within its own max).
    const operational = Math.min(35, total)
    const financial = Math.min(25, total - operational)
    const access = Math.min(25, total - operational - financial)
    const sector = total - operational - financial - access
    return { operational_fit: operational, financial_fit: financial, access_fit: access, sector_fit: sector }
  }

  function mockScore(total: number) {
    mockCreate.mockResolvedValue(
      claudeResponse({
        score_breakdown: scoreOf(total),
        budget_confidence: 'MEDIUM',
        manual_process_indicators: [],
        qualification_summary: 'Borderline fit.',
        pain_hypothesis: null,
        suggested_angle: null,
        red_flags: ['Small team'],
      })
    )
  }

  test('marks MEDIUM priority for a score between 61 and 74', async () => {
    mockScore(61)

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.score).toBe(61)
    expect(result.status).toBe('QUALIFIED')
    expect(result.priority).toBe('MEDIUM')
  })

  test.each([50, 55, 60])('routes a score of %i to manual REVIEW (band 50-60, both ends inclusive)', async total => {
    mockScore(total)

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.score).toBe(total)
    expect(result.status).toBe('REVIEW')
    expect(result.priority).toBeNull()
    expect(result.hardFilterTriggered).toBeNull()
  })

  test('a REVIEW result keeps the model red flags and adds a flag saying why it was parked', async () => {
    mockScore(55)

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.redFlags).toEqual(['Small team', 'SCORE_IN_REVIEW_BAND'])
    expect(result.qualificationSummary).toBe('Borderline fit.')
  })

  test('rejects a score of 49, just under the review band', async () => {
    mockScore(49)

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.status).toBe('REJECTED')
    expect(result.redFlags).not.toContain('SCORE_IN_REVIEW_BAND')
  })

  test('rejects with a score below the review band and no priority', async () => {
    mockCreate.mockResolvedValue(
      claudeResponse({
        score_breakdown: { operational_fit: 10, financial_fit: 10, access_fit: 5, sector_fit: 5 },
        budget_confidence: 'LOW',
        manual_process_indicators: [],
        qualification_summary: 'Weak fit — outside core sectors.',
        pain_hypothesis: null,
        suggested_angle: null,
        red_flags: ['Sector mismatch'],
      })
    )

    const result = await qualifyLead(baseInput({ sectorFitCategory: 'other' }), alwaysNotOptedOut)

    expect(result.score).toBe(30)
    expect(result.status).toBe('REJECTED')
    expect(result.priority).toBeNull()
  })

  test("strips markdown code fences before parsing Claude's JSON", async () => {
    const payload = JSON.stringify({
      score_breakdown: { operational_fit: 30, financial_fit: 20, access_fit: 20, sector_fit: 15 },
      budget_confidence: 'HIGH',
      manual_process_indicators: [],
      qualification_summary: 'Good fit.',
      pain_hypothesis: null,
      suggested_angle: null,
      red_flags: [],
    })
    mockCreate.mockResolvedValue({ choices: [{ message: { content: '```json\n' + payload + '\n```' } }] })

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)
    expect(result.score).toBe(85)
  })

  test('retries once on invalid JSON, then succeeds', async () => {
    mockCreate
      .mockResolvedValueOnce({ choices: [{ message: { content: 'not json at all' } }] })
      .mockResolvedValueOnce(
        claudeResponse({
          score_breakdown: { operational_fit: 25, financial_fit: 20, access_fit: 15, sector_fit: 15 },
          budget_confidence: 'MEDIUM',
          manual_process_indicators: [],
          qualification_summary: 'Fit after retry.',
          pain_hypothesis: null,
          suggested_angle: null,
          red_flags: [],
        })
      )

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)
    expect(result.score).toBe(75)
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  test('throws after exhausting retries on persistently invalid JSON', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'still not json' } }] })
    await expect(qualifyLead(baseInput(), alwaysNotOptedOut)).rejects.toThrow('invalid output')
  })

  test("throws when a dimension score exceeds its documented maximum", async () => {
    mockCreate.mockResolvedValue(
      claudeResponse({
        score_breakdown: { operational_fit: 999, financial_fit: 20, access_fit: 15, sector_fit: 15 },
        budget_confidence: 'HIGH',
        manual_process_indicators: [],
        qualification_summary: 'x',
        pain_hypothesis: null,
        suggested_angle: null,
        red_flags: [],
      })
    )
    await expect(qualifyLead(baseInput(), alwaysNotOptedOut)).rejects.toThrow()
  })
})

describe('qualifyLead — operating_country (model-inferred) as a REVIEW signal', () => {
  // Spreads a total over the four rubric dimensions (each within its own max).
  function breakdownOf(total: number) {
    const operational = Math.min(35, total)
    const financial = Math.min(25, total - operational)
    const access = Math.min(25, total - operational - financial)
    return { operational_fit: operational, financial_fit: financial, access_fit: access, sector_fit: total - operational - financial - access }
  }

  function mockModel(total: number, operatingCountry?: unknown) {
    mockCreate.mockResolvedValue(
      claudeResponse({
        score_breakdown: breakdownOf(total),
        budget_confidence: 'MEDIUM',
        manual_process_indicators: [],
        qualification_summary: 'Fit summary.',
        pain_hypothesis: null,
        suggested_angle: null,
        red_flags: ['Small team'],
        ...(operatingCountry === undefined ? {} : { operating_country: operatingCountry }),
      })
    )
  }

  test('asks for operating_country in the same scoring call (no extra model call)', async () => {
    mockModel(80, 'NL')

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(mockCreate).toHaveBeenCalledTimes(1)
    const prompt = mockCreate.mock.calls[0][0].messages[0].content as string
    expect(prompt).toContain('operating_country')
  })

  test('a non-EU country turns an otherwise QUALIFIED lead into REVIEW, keeping its score', async () => {
    mockModel(80, 'US')

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.status).toBe('REVIEW')
    expect(result.score).toBe(80)
    expect(result.priority).toBeNull()
    expect(result.operatingCountry).toBe('US')
    expect(result.redFlags).toEqual(['Small team', 'NON_EU_OPERATING_COUNTRY:US'])
  })

  test('a non-EU country on a lead already in the score band is REVIEW for both reasons', async () => {
    mockModel(55, 'GB')

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.status).toBe('REVIEW')
    expect(result.redFlags).toEqual(['Small team', 'SCORE_IN_REVIEW_BAND', 'NON_EU_OPERATING_COUNTRY:GB'])
  })

  test('it is never a hard reject: no hard filter is reported for a model-inferred country', async () => {
    mockModel(80, 'IN')

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.status).not.toBe('REJECTED')
    expect(result.hardFilterTriggered).toBeNull()
  })

  test('it applies whatever the score: a lead below the review band also goes to REVIEW, not REJECTED', async () => {
    // The model already marks foreign companies down on geography, so low scores are exactly
    // where a non-EU lead lands (Purpose Jobs scored 43-49 with operating_country US).
    mockModel(40, 'US')

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.status).toBe('REVIEW')
    expect(result.score).toBe(40)
    expect(result.priority).toBeNull()
    expect(result.operatingCountry).toBe('US')
    expect(result.redFlags).toEqual(['Small team', 'NON_EU_OPERATING_COUNTRY:US'])
  })

  test.each(['NL', 'DE', 'BE', 'nl'])('an EU/NL country (%s) changes nothing', async country => {
    mockModel(80, country)

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.status).toBe('QUALIFIED')
    expect(result.redFlags).toEqual(['Small team'])
  })

  test('a null or missing operating_country changes nothing (older responses stay valid)', async () => {
    mockModel(80, null)
    expect((await qualifyLead(baseInput(), alwaysNotOptedOut)).status).toBe('QUALIFIED')

    mockModel(80)
    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)
    expect(result.status).toBe('QUALIFIED')
    expect(result.operatingCountry).toBeNull()
  })

  test('the code is normalised to upper case', async () => {
    mockModel(80, 'us')

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.operatingCountry).toBe('US')
    expect(result.status).toBe('REVIEW')
  })

  test('anything that is not a 2-letter code is ignored instead of failing the qualification', async () => {
    mockModel(80, 'United States')

    const result = await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(result.status).toBe('QUALIFIED')
    expect(result.operatingCountry).toBeNull()
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })

  test('the structural H6 (ccTLD-derived country) is still a hard reject, unaffected', async () => {
    const result = await qualifyLead(baseInput({ country: 'IN' }), alwaysNotOptedOut)

    expect(result.status).toBe('REJECTED')
    expect(result.hardFilterTriggered).toBe('H6')
    expect(mockCreate).not.toHaveBeenCalled()
  })
})

describe('qualifyLead — the freelancer profile as prompt context', () => {
  function mockAnyScore() {
    mockCreate.mockResolvedValue(
      claudeResponse({
        score_breakdown: { operational_fit: 20, financial_fit: 15, access_fit: 15, sector_fit: 15 },
        budget_confidence: 'MEDIUM',
        manual_process_indicators: [],
        qualification_summary: 'Fit.',
        pain_hypothesis: null,
        suggested_angle: null,
        red_flags: [],
      })
    )
  }
  const sentPrompt = () => mockCreate.mock.calls[0][0].messages[0].content as string

  test('the prompt carries the profile, the offer and the pivot narrative from the profile documents', async () => {
    mockAnyScore()

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(sentPrompt()).toContain('PROFILE_MARKER builds AI agents and automations')
    expect(sentPrompt()).toContain('OFFER_MARKER hourly rate 45 EUR')
    expect(sentPrompt()).toContain('PIVOT_MARKER hospitality to builder')
  })

  test('the CV and the target roles stay out: the CV is ~2k tokens per lead and target roles are for job hunting', async () => {
    mockAnyScore()

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(sentPrompt()).not.toContain('CV_MARKER')
    expect(sentPrompt()).not.toContain('ROLES_MARKER')
  })

  test('no longer hardcodes who the freelancer is: the old inline description is gone', async () => {
    mockAnyScore()

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(sentPrompt()).not.toContain('potencial cliente de AI automation freelance')
  })

  test('uses the built-in ideal-customer text while there is no icp document', async () => {
    mockAnyScore()

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(sentPrompt()).toContain('PMEs NL/EU, 5-50 FTE, operações manuais, eventos/staffing/agências')
    expect(sentPrompt()).toContain('Budget alvo: €3k–€6k')
  })

  test('switches to the icp document as soon as one exists', async () => {
    mockAnyScore()
    mockLoadProfileContext.mockResolvedValue({ ...PROFILE, icp: 'ICP_MARKER agencies with 10-40 people' })

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(sentPrompt()).toContain('ICP_MARKER agencies with 10-40 people')
    expect(sentPrompt()).not.toContain('PMEs NL/EU')
  })

  test('the scoring rubric itself is unchanged (dimensions, maxima, sector points)', async () => {
    mockAnyScore()

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    expect(sentPrompt()).toContain('A. Fit Operacional (max 35)')
    expect(sentPrompt()).toContain('D. Fit de Setor (max 15): Eventos=15, Staffing=15, Criativo=12, Educação=10, Outro=5')
  })

  test('caps the answer length so OpenRouter does not reserve the whole 64k-token output budget per request', async () => {
    mockAnyScore()

    await qualifyLead(baseInput(), alwaysNotOptedOut)

    const { max_tokens } = mockCreate.mock.calls[0][0]
    expect(max_tokens).toBeGreaterThanOrEqual(1000) // a full JSON answer must fit
    expect(max_tokens).toBeLessThanOrEqual(4000)
  })

  test('reads the profile once per qualification, and not at all when a hard filter rejects first', async () => {
    mockAnyScore()
    await qualifyLead(baseInput(), alwaysNotOptedOut)
    expect(mockLoadProfileContext).toHaveBeenCalledTimes(1)

    mockLoadProfileContext.mockClear()
    await qualifyLead(baseInput({ toolsMentioned: ['salesforce'] }), alwaysNotOptedOut)
    expect(mockLoadProfileContext).not.toHaveBeenCalled()
  })

  test('a profile that cannot be loaded fails the qualification loudly instead of scoring without it', async () => {
    mockLoadProfileContext.mockRejectedValue(new Error('[Profile] profile_documents is missing required documents: cv'))

    await expect(qualifyLead(baseInput(), alwaysNotOptedOut)).rejects.toThrow('missing required documents')
    expect(mockCreate).not.toHaveBeenCalled()
  })
})

describe('priorityFor', () => {
  test.each([
    [75, 'HIGH'],
    [90, 'HIGH'],
    [74, 'MEDIUM'],
    [50, 'MEDIUM'],
  ])('%i -> %s', (score, expected) => {
    expect(priorityFor(score)).toBe(expected)
  })
})
