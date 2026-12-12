import { applyFreelanceHardFilters, applyEmploymentHardFilters } from '../../../../src/services/agents/marketing/hardFilters'
import type { OpportunityRaw } from '../../../../src/services/agents/marketing/tracker'

function opportunity(overrides: Partial<OpportunityRaw> = {}): OpportunityRaw {
  return {
    platform: 'remotive',
    platform_job_id: 'rm-1',
    original_url: 'https://remotive.com/remote-jobs/rm-1',
    title: 'Freelance n8n + Supabase Automation Engineer',
    description_raw: 'Build AI automation workflows integrating n8n, Supabase and Claude.',
    posted_at: new Date(),
    budget: { type: 'hourly', amount: null, currency: 'EUR', rate_min: 60, rate_max: 90 },
    remote: true,
    location: 'Worldwide',
    client: { name: 'Acme BV', country: 'NL', rating: null, reviews_count: null },
    ...overrides,
  }
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
}

describe('applyFreelanceHardFilters', () => {
  test('passes a clean, on-profile, recent, remote opportunity', () => {
    expect(applyFreelanceHardFilters(opportunity())).toEqual({ rejected: false, filter: null })
  })

  test('STALE_POSTING: rejects a job posted more than 14 days ago', () => {
    expect(applyFreelanceHardFilters(opportunity({ posted_at: daysAgo(20) }))).toEqual({ rejected: true, filter: 'STALE_POSTING' })
  })

  test('STALE_POSTING: does not reject at exactly 14 days, does reject just past it', () => {
    expect(applyFreelanceHardFilters(opportunity({ posted_at: daysAgo(13) })).rejected).toBe(false)
    expect(applyFreelanceHardFilters(opportunity({ posted_at: daysAgo(15) }))).toEqual({ rejected: true, filter: 'STALE_POSTING' })
  })

  test('STALE_POSTING: a null posted_at (unknown) is never rejected for staleness', () => {
    expect(applyFreelanceHardFilters(opportunity({ posted_at: null })).filter).not.toBe('STALE_POSTING')
  })

  test('NOT_REMOTE: rejects on-site-only (remote: false)', () => {
    expect(applyFreelanceHardFilters(opportunity({ remote: false }))).toEqual({ rejected: true, filter: 'NOT_REMOTE' })
  })

  test('PERMANENT_POSITION is no longer a freelance hard filter (Bloco 2) — a permanent-worded posting passes through', () => {
    expect(
      applyFreelanceHardFilters(
        opportunity({ title: 'Full-time Automation Engineer', description_raw: 'Permanent position, W-2 employee.' })
      ).filter
    ).not.toBe('PERMANENT_POSITION')
  })

  test('OFF_PROFILE_STACK: rejects a completely off-profile stack (Java enterprise, no core-stack mention)', () => {
    expect(
      applyFreelanceHardFilters(
        opportunity({ title: 'Senior Java Enterprise Developer', description_raw: 'Spring Boot, J2EE, legacy banking systems.' })
      )
    ).toEqual({ rejected: true, filter: 'OFF_PROFILE_STACK' })
  })

  test('OFF_PROFILE_STACK: does NOT reject a mixed-stack job that also mentions the core stack', () => {
    expect(
      applyFreelanceHardFilters(
        opportunity({ title: 'Java Developer', description_raw: 'Java backend, but also building n8n/AI automation integrations.' })
      ).filter
    ).not.toBe('OFF_PROFILE_STACK')
  })

  test('NON_EU_ONLY: rejects a remote job restricted to a non-EU-only location', () => {
    expect(applyFreelanceHardFilters(opportunity({ location: 'USA Only' }))).toEqual({ rejected: true, filter: 'NON_EU_ONLY' })
  })

  test('NON_EU_ONLY: does not reject "Worldwide" or an EU-inclusive location', () => {
    expect(applyFreelanceHardFilters(opportunity({ location: 'Worldwide' })).filter).not.toBe('NON_EU_ONLY')
    expect(applyFreelanceHardFilters(opportunity({ location: 'Europe' })).filter).not.toBe('NON_EU_ONLY')
  })

  test('EXCLUDED_KEYWORD: rejects excluded-keyword jobs (survey, mystery shopping, voice bank)', () => {
    expect(applyFreelanceHardFilters(opportunity({ title: 'Paid Survey Participant Needed' }))).toEqual({
      rejected: true,
      filter: 'EXCLUDED_KEYWORD',
    })
    expect(applyFreelanceHardFilters(opportunity({ description_raw: 'Join our mystery shopping program.' }))).toEqual({
      rejected: true,
      filter: 'EXCLUDED_KEYWORD',
    })
  })

  test('stops at the first triggered filter: a stale AND on-site job reports STALE_POSTING, not NOT_REMOTE', () => {
    expect(applyFreelanceHardFilters(opportunity({ posted_at: daysAgo(30), remote: false }))).toEqual({
      rejected: true,
      filter: 'STALE_POSTING',
    })
  })
})

describe('applyEmploymentHardFilters', () => {
  test('passes a clean, on-profile, recent, remote, PT/EU-eligible opportunity', () => {
    expect(applyEmploymentHardFilters(opportunity())).toEqual({ rejected: false, filter: null })
  })

  test('STALE_POSTING: uses the longer 30-day window, not freelance\'s 14', () => {
    expect(applyEmploymentHardFilters(opportunity({ posted_at: daysAgo(20) })).filter).not.toBe('STALE_POSTING')
    expect(applyEmploymentHardFilters(opportunity({ posted_at: daysAgo(29) })).filter).not.toBe('STALE_POSTING')
    expect(applyEmploymentHardFilters(opportunity({ posted_at: daysAgo(31) }))).toEqual({ rejected: true, filter: 'STALE_POSTING' })
  })

  test('permanent-worded postings are expected and never rejected (no PERMANENT_POSITION filter at all)', () => {
    expect(
      applyEmploymentHardFilters(
        opportunity({ title: 'Full-time Automation Engineer', description_raw: 'Permanent position, W-2 employee, benefits, PTO.' })
      )
    ).toEqual({ rejected: false, filter: null })
  })

  test('NOT_REMOTE/OFF_PROFILE_STACK/NON_EU_ONLY/EXCLUDED_KEYWORD are reused unchanged', () => {
    expect(applyEmploymentHardFilters(opportunity({ remote: false }))).toEqual({ rejected: true, filter: 'NOT_REMOTE' })
    expect(
      applyEmploymentHardFilters(opportunity({ title: 'Senior PHP Developer', description_raw: 'Legacy PHP monolith.' }))
    ).toEqual({ rejected: true, filter: 'OFF_PROFILE_STACK' })
    expect(applyEmploymentHardFilters(opportunity({ location: 'US Only' }))).toEqual({ rejected: true, filter: 'NON_EU_ONLY' })
    expect(applyEmploymentHardFilters(opportunity({ title: 'Paid Survey Participant' }))).toEqual({
      rejected: true,
      filter: 'EXCLUDED_KEYWORD',
    })
  })

  describe('NO_WORK_AUTHORIZATION (new)', () => {
    test('rejects "authorized to work in the US"', () => {
      expect(
        applyEmploymentHardFilters(opportunity({ description_raw: 'Candidates must be authorized to work in the US.' }))
      ).toEqual({ rejected: true, filter: 'NO_WORK_AUTHORIZATION' })
    })

    test('rejects "right to work in ..."', () => {
      expect(
        applyEmploymentHardFilters(opportunity({ description_raw: 'You must have the right to work in the United Kingdom.' }))
      ).toEqual({ rejected: true, filter: 'NO_WORK_AUTHORIZATION' })
    })

    test('rejects "security clearance"', () => {
      expect(
        applyEmploymentHardFilters(opportunity({ description_raw: 'Active security clearance is required for this role.' }))
      ).toEqual({ rejected: true, filter: 'NO_WORK_AUTHORIZATION' })
    })

    test('does not reject an ordinary posting with no authorization requirement', () => {
      expect(applyEmploymentHardFilters(opportunity()).filter).not.toBe('NO_WORK_AUTHORIZATION')
    })
  })

  describe('LANGUAGE_NOT_SPOKEN (new, "opcional")', () => {
    test('rejects "fluent German required" — German is outside the CV entirely', () => {
      expect(
        applyEmploymentHardFilters(opportunity({ description_raw: 'Fluent German required for this customer-facing role.' }))
      ).toEqual({ rejected: true, filter: 'LANGUAGE_NOT_SPOKEN' })
    })

    test('rejects "native Dutch" — Dutch is only A2 on the CV, not native/fluent', () => {
      expect(applyEmploymentHardFilters(opportunity({ description_raw: 'Native Dutch speaker needed.' }))).toEqual({
        rejected: true,
        filter: 'LANGUAGE_NOT_SPOKEN',
      })
    })

    test('does NOT reject "fluent English required" — English is C2 on the CV', () => {
      expect(applyEmploymentHardFilters(opportunity({ description_raw: 'Fluent English required.' })).filter).not.toBe(
        'LANGUAGE_NOT_SPOKEN'
      )
    })

    test('does NOT reject "fluent Spanish" — Spanish is C1, sufficient', () => {
      expect(applyEmploymentHardFilters(opportunity({ description_raw: 'Fluent Spanish is a strong plus.' })).filter).not.toBe(
        'LANGUAGE_NOT_SPOKEN'
      )
    })

    test('does NOT reject a posting with no strict fluency/native language requirement at all', () => {
      expect(applyEmploymentHardFilters(opportunity()).filter).not.toBe('LANGUAGE_NOT_SPOKEN')
    })
  })

  test('stops at the first triggered filter: stale AND on-site reports STALE_POSTING, not NOT_REMOTE', () => {
    expect(applyEmploymentHardFilters(opportunity({ posted_at: daysAgo(40), remote: false }))).toEqual({
      rejected: true,
      filter: 'STALE_POSTING',
    })
  })
})

describe('LANGUAGE_NOT_SPOKEN — "native" needs a listed language after it', () => {
  const run = (description: string) => applyEmploymentHardFilters(opportunity({ description_raw: description })).filter

  test.each([
    ['AI-Native builder'],
    ['We are an AI-native infrastructure team'],
    ['cloud-native platform engineer'],
    ['native-level English'],
    ['native speaker of Portuguese preferred'],
  ])('"%s" is not a language requirement', description => {
    expect(run(description)).not.toBe('LANGUAGE_NOT_SPOKEN')
  })

  test.each([['native German speaker'], ['fluent Dutch'], ['Native-level Dutch required'], ['German (native)']])(
    '"%s" is an insufficient-language requirement',
    description => {
      expect(run(description)).toBe('LANGUAGE_NOT_SPOKEN')
    }
  )
})

describe('Phase 4 filters behind configuration', () => {
  const ENABLED_TITLE = {
    titleFilter: { rules: [{ code: 'SENIORITY_TITLE' as const, enabled: true, allOf: [/\b(staff|principal)\b/i] }] },
    languageFilterEnabled: true,
  }
  const staff = opportunity({ title: 'Staff Platform Engineer' })

  test('title filter is off by default: the shipped config never rejects on title', () => {
    expect(applyEmploymentHardFilters(staff).rejected).toBe(false)
    expect(applyFreelanceHardFilters(staff).rejected).toBe(false)
    expect(applyEmploymentHardFilters(opportunity({ title: 'Senior Lead Engineer' })).rejected).toBe(false)
  })

  test('title filter on: rejects in both branches with the rule code', () => {
    expect(applyEmploymentHardFilters(staff, ENABLED_TITLE)).toEqual({ rejected: true, filter: 'SENIORITY_TITLE' })
    expect(applyFreelanceHardFilters(staff, ENABLED_TITLE)).toEqual({ rejected: true, filter: 'SENIORITY_TITLE' })
  })

  test('title filter on: an excepted title and an ordinary title pass; earlier filters keep priority', () => {
    const withException = { ...ENABLED_TITLE, titleFilter: { ...ENABLED_TITLE.titleFilter, exceptions: ['platform engineer'] } }
    expect(applyEmploymentHardFilters(staff, withException).rejected).toBe(false)
    expect(applyEmploymentHardFilters(opportunity({ title: 'AI Automation Engineer' }), ENABLED_TITLE).rejected).toBe(false)
    expect(applyEmploymentHardFilters(opportunity({ title: 'Staff Java Developer', description_raw: 'Maintain legacy billing systems' }), ENABLED_TITLE).filter).toBe('OFF_PROFILE_STACK')
  })

  test('the shipped rules, once switched on, behave as measured (Staff/Principal/Head of; Lead only with Senior)', () => {
    const rules = [
      { code: 'SENIORITY_TITLE' as const, enabled: true, allOf: [/\b(staff|principal|director|head of|vp|vice president)\b/i] },
      { code: 'SENIOR_LEAD' as const, enabled: true, allOf: [/\blead\b/i, /\bsenior\b/i] },
    ]
    const config = { titleFilter: { rules }, languageFilterEnabled: true }
    expect(applyEmploymentHardFilters(opportunity({ title: 'Senior Lead Consultant' }), config).filter).toBe('SENIOR_LEAD')
    expect(applyEmploymentHardFilters(opportunity({ title: 'Lead Software Engineer' }), config).rejected).toBe(false)
    expect(applyEmploymentHardFilters(opportunity({ title: 'Agentic AI Architect' }), config).rejected).toBe(false)
  })

  test('language filter: on (the current behaviour) rejects, off lets it through', () => {
    const german = opportunity({ description_raw: 'Fluent German required' })
    expect(applyEmploymentHardFilters(german).filter).toBe('LANGUAGE_NOT_SPOKEN')
    expect(applyEmploymentHardFilters(german, { titleFilter: {}, languageFilterEnabled: false }).rejected).toBe(false)
  })

  test('language filter never applies to the freelance branch, whatever the flag', () => {
    const german = opportunity({ description_raw: 'Fluent German required' })
    expect(applyFreelanceHardFilters(german).rejected).toBe(false)
  })
})

describe('LANGUAGE_NOT_SPOKEN — every pattern needs a listed language', () => {
  const run = (description: string) => applyEmploymentHardFilters(opportunity({ description_raw: description })).filter

  test.each([
    ['Ideally fluent in the language, architecture and components of a modern cloud platform'],
    ['fluent in the tools we use every day'],
    ['Backend Engineer (C1) level of ownership expected'],
    ['clear communication proficiency required'],
  ])('"%s" is not a language requirement', description => {
    expect(run(description)).not.toBe('LANGUAGE_NOT_SPOKEN')
  })

  test.each([['fluent German'], ['Fluent in Ukrainian'], ['native Dutch'], ['German (native)'], ['Polish fluency required']])(
    '"%s" is rejected',
    description => {
      expect(run(description)).toBe('LANGUAGE_NOT_SPOKEN')
    }
  )

  test.each([['fluent English'], ['native-level Portuguese'], ['fluent in Spanish'], ['English (C2)']])('"%s" is covered by the CV', description => {
    expect(run(description)).not.toBe('LANGUAGE_NOT_SPOKEN')
  })
})
