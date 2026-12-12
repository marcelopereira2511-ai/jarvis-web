// A minimal fake of supabase-js's chainable query builder. Every chain method
// (select/insert/update/eq/order) returns the same builder object; awaiting
// the builder at any point (or calling .maybeSingle()) resolves to whatever
// `nextResult` currently holds — set it right before calling the function
// under test. `lastBuilder` is kept for asserting which methods were called
// with what args.
let nextResult: { data: unknown; error: { message: string } | null } = { data: null, error: null }
let lastBuilder: Record<string, jest.Mock> | undefined

function makeQueryBuilder() {
  const builder: Record<string, jest.Mock> = {}
  const returnsBuilder = jest.fn(() => builder)
  builder.select = returnsBuilder
  builder.insert = jest.fn(() => builder)
  builder.update = jest.fn(() => builder)
  builder.eq = jest.fn(() => builder)
  builder.in = jest.fn(() => builder)
  builder.order = jest.fn(() => builder)
  builder.maybeSingle = jest.fn(() => Promise.resolve(nextResult))
  ;(builder as unknown as { then: PromiseLike<unknown>['then'] }).then = (resolve, reject) =>
    Promise.resolve(nextResult).then(resolve, reject)
  lastBuilder = builder
  return builder
}

const mockFrom = jest.fn(() => makeQueryBuilder())

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({ from: mockFrom })),
}))

import {
  saveLeads,
  updateStatus,
  listPending,
  listAll,
  getById,
  listStats,
  checkOptout,
  addOptout,
  markAsSent,
  markSendFailed,
  type LeadRow,
} from '../../../../src/services/agents/sales/tracker'

function row(overrides: Partial<LeadRow> = {}): LeadRow {
  return {
    id: 'lead-1',
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    source: 'openkvk',
    company_name: 'Pastiche Events',
    company_website: 'https://pasticheevent.com',
    company_linkedin: null,
    company_location: 'Amsterdam',
    company_country: 'NL',
    headcount_estimate: '5-10',
    sector: 'events',
    sector_fit_category: 'events',
    kvk_number: null,
    sbi_code: '8230',
    qualification_status: 'QUALIFIED',
    qualification_score: 75,
    qualification_priority: 'HIGH',
    hard_filter_triggered: null,
    score_operational: 26,
    score_financial: 18,
    score_access: 16,
    score_sector: 15,
    manual_process_indicators: [],
    tech_stack_detected: [],
    budget_confidence: 'MEDIUM',
    decision_maker_name: null,
    decision_maker_title: null,
    decision_maker_linkedin: null,
    qualification_summary: 'x',
    pain_hypothesis: null,
    suggested_angle: null,
    red_flags: [],
    outreach_email: 'jane@pasticheevent.com',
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

beforeEach(() => {
  mockFrom.mockClear()
  nextResult = { data: null, error: null }
  lastBuilder = undefined
})

describe('saveLeads', () => {
  test('inserts mapped rows and returns them', async () => {
    nextResult = { data: [row()], error: null }

    const result = await saveLeads([{ source: 'openkvk', companyName: 'Pastiche Events', kvkNumber: '123' }])

    expect(mockFrom).toHaveBeenCalledWith('sales_leads')
    expect(lastBuilder?.insert).toHaveBeenCalledWith([
      expect.objectContaining({ source: 'openkvk', company_name: 'Pastiche Events', kvk_number: '123' }),
    ])
    expect(result).toEqual([row()])
  })

  test('throws when the insert fails', async () => {
    nextResult = { data: null, error: { message: 'duplicate key' } }
    await expect(saveLeads([{ source: 'openkvk', companyName: 'X' }])).rejects.toThrow('duplicate key')
  })

  // Leads with no companyWebsite never trigger the dedup check at all — only
  // one builder (the insert) is ever created, so lastBuilder from the
  // baseline test above already covers that no unexpected .in() call happens.

  test('does not run a dedup check at all when no lead has a companyWebsite', async () => {
    nextResult = { data: [row()], error: null }
    mockFrom.mockClear()

    await saveLeads([{ source: 'openkvk', companyName: 'No Website Co' }])

    expect(mockFrom).toHaveBeenCalledTimes(1) // insert only, no existence check
  })

  // The rest of this describe block builds its own per-call builders (rather
  // than the shared `nextResult` used above) because saveLeads() now makes up
  // to two sequential Supabase calls (dedup check, then insert) that need
  // different results within the same test — the shared single-`nextResult`
  // harness above only supports one result per test.
  function builderResolvingTo(result: { data: unknown; error: { message: string } | null }) {
    const builder: Record<string, jest.Mock> = {}
    builder.select = jest.fn(() => builder)
    builder.insert = jest.fn(() => builder)
    builder.in = jest.fn(() => builder)
    ;(builder as unknown as { then: PromiseLike<unknown>['then'] }).then = (resolve, reject) =>
      Promise.resolve(result).then(resolve, reject)
    return builder
  }

  test('skips a lead whose company_website already exists in sales_leads', async () => {
    const checkBuilder = builderResolvingTo({ data: [{ company_website: 'https://existing.nl' }], error: null })
    const insertBuilder = builderResolvingTo({ data: [row({ company_website: 'https://new.nl' })], error: null })
    mockFrom.mockImplementationOnce(() => checkBuilder).mockImplementationOnce(() => insertBuilder)

    const result = await saveLeads([
      { source: 'openkvk', companyName: 'Existing Co', companyWebsite: 'https://existing.nl' },
      { source: 'openkvk', companyName: 'New Co', companyWebsite: 'https://new.nl' },
    ])

    expect(checkBuilder.in).toHaveBeenCalledWith('company_website', ['https://existing.nl', 'https://new.nl'])
    expect(insertBuilder.insert).toHaveBeenCalledWith([
      expect.objectContaining({ company_name: 'New Co', company_website: 'https://new.nl' }),
    ])
    expect(result).toEqual([row({ company_website: 'https://new.nl' })])
  })

  test('dedupes repeated websites within the same batch before even checking the DB', async () => {
    const checkBuilder = builderResolvingTo({ data: [], error: null })
    const insertBuilder = builderResolvingTo({ data: [row()], error: null })
    mockFrom.mockImplementationOnce(() => checkBuilder).mockImplementationOnce(() => insertBuilder)

    await saveLeads([
      { source: 'openkvk', companyName: 'Dupe A', companyWebsite: 'https://same.nl' },
      { source: 'openkvk', companyName: 'Dupe B', companyWebsite: 'https://same.nl' },
    ])

    expect(checkBuilder.in).toHaveBeenCalledWith('company_website', ['https://same.nl'])
    expect(insertBuilder.insert).toHaveBeenCalledWith([expect.objectContaining({ company_name: 'Dupe A' })])
  })

  test('returns an empty array and never calls insert when every lead is a duplicate', async () => {
    const checkBuilder = builderResolvingTo({ data: [{ company_website: 'https://existing.nl' }], error: null })
    mockFrom.mockImplementationOnce(() => checkBuilder)

    const result = await saveLeads([{ source: 'openkvk', companyName: 'Existing Co', companyWebsite: 'https://existing.nl' }])

    expect(result).toEqual([])
    expect(checkBuilder.insert).not.toHaveBeenCalled()
  })

  test('throws when the existence check itself fails', async () => {
    const checkBuilder = builderResolvingTo({ data: null, error: { message: 'Supabase down' } })
    mockFrom.mockImplementationOnce(() => checkBuilder)

    await expect(
      saveLeads([{ source: 'openkvk', companyName: 'X', companyWebsite: 'https://x.nl' }])
    ).rejects.toThrow('Supabase down')
  })

  // Regression: the dedup check used to compare raw company_website strings,
  // so "https://foo.nl", "http://www.foo.nl/" and "foo.nl" were treated as
  // three different companies instead of the same one.
  describe('website normalization (protocol/www/trailing slash)', () => {
    test('dedupes differently-formatted variants of the same website within one batch', async () => {
      const checkBuilder = builderResolvingTo({ data: [], error: null })
      const insertBuilder = builderResolvingTo({ data: [row()], error: null })
      mockFrom.mockImplementationOnce(() => checkBuilder).mockImplementationOnce(() => insertBuilder)

      await saveLeads([
        { source: 'openkvk', companyName: 'Variant A', companyWebsite: 'https://Same.nl' },
        { source: 'openkvk', companyName: 'Variant B', companyWebsite: 'http://www.same.nl/' },
        { source: 'openkvk', companyName: 'Variant C', companyWebsite: 'same.nl' },
      ])

      expect(checkBuilder.in).toHaveBeenCalledWith('company_website', ['https://same.nl'])
      expect(insertBuilder.insert).toHaveBeenCalledWith([expect.objectContaining({ company_name: 'Variant A' })])
    })

    test('recognizes a differently-formatted variant of a website already in the DB as a duplicate', async () => {
      // Stored canonically as "https://existing.nl"; the new lead arrives as
      // a different but equivalent form.
      const checkBuilder = builderResolvingTo({ data: [{ company_website: 'https://existing.nl' }], error: null })
      mockFrom.mockImplementationOnce(() => checkBuilder)

      const result = await saveLeads([
        { source: 'openkvk', companyName: 'Existing Co', companyWebsite: 'http://www.Existing.nl/' },
      ])

      expect(result).toEqual([])
      expect(checkBuilder.insert).not.toHaveBeenCalled()
    })

    test('stores company_website in canonical https://<hostname> form regardless of input format', async () => {
      const checkBuilder = builderResolvingTo({ data: [], error: null })
      const insertBuilder = builderResolvingTo({ data: [row()], error: null })
      mockFrom.mockImplementationOnce(() => checkBuilder).mockImplementationOnce(() => insertBuilder)

      await saveLeads([{ source: 'openkvk', companyName: 'New Co', companyWebsite: 'http://www.New.nl/' }])

      expect(insertBuilder.insert).toHaveBeenCalledWith([
        expect.objectContaining({ company_website: 'https://new.nl' }),
      ])
    })
  })
})

describe('updateStatus', () => {
  test('updates the given status column plus updated_at', async () => {
    nextResult = { data: null, error: null }

    await updateStatus('lead-1', 'approval_status', 'APPROVED', { approved_at: '2026-09-05T00:00:00.000Z' })

    expect(lastBuilder?.update).toHaveBeenCalledWith(
      expect.objectContaining({
        approval_status: 'APPROVED',
        approved_at: '2026-09-05T00:00:00.000Z',
        updated_at: expect.any(String),
      })
    )
    expect(lastBuilder?.eq).toHaveBeenCalledWith('id', 'lead-1')
  })

  test('throws when the update fails', async () => {
    nextResult = { data: null, error: { message: 'row not found' } }
    await expect(updateStatus('lead-1', 'qualification_status', 'REJECTED')).rejects.toThrow('row not found')
  })
})

describe('listPending', () => {
  test('filters on QUALIFIED + (PENDING or NEEDS_MANUAL_EMAIL) and returns the rows', async () => {
    nextResult = { data: [row()], error: null }

    const result = await listPending()

    expect(lastBuilder?.eq).toHaveBeenCalledWith('qualification_status', 'QUALIFIED')
    expect(lastBuilder?.in).toHaveBeenCalledWith('approval_status', ['PENDING', 'NEEDS_MANUAL_EMAIL'])
    expect(result).toEqual([row()])
  })

  test('returns an empty array rather than null', async () => {
    nextResult = { data: null, error: null }
    await expect(listPending()).resolves.toEqual([])
  })
})

describe('listAll', () => {
  test('returns every lead with no status filter, newest first', async () => {
    nextResult = { data: [row()], error: null }

    const result = await listAll()

    expect(lastBuilder?.eq).not.toHaveBeenCalled()
    expect(lastBuilder?.order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(result).toEqual([row()])
  })

  test('returns an empty array rather than null', async () => {
    nextResult = { data: null, error: null }
    await expect(listAll()).resolves.toEqual([])
  })
})

describe('getById', () => {
  test('returns the row', async () => {
    nextResult = { data: row(), error: null }
    await expect(getById('lead-1')).resolves.toEqual(row())
  })

  test('returns null when no row matches', async () => {
    nextResult = { data: null, error: null }
    await expect(getById('missing')).resolves.toBeNull()
  })

  test('throws when the query fails', async () => {
    nextResult = { data: null, error: { message: 'network error' } }
    await expect(getById('lead-1')).rejects.toThrow('network error')
  })
})

describe('listStats', () => {
  test('tallies counts per status dimension', async () => {
    nextResult = {
      data: [
        { qualification_status: 'QUALIFIED', approval_status: 'PENDING', outreach_status: 'NOT_SENT' },
        { qualification_status: 'QUALIFIED', approval_status: 'APPROVED', outreach_status: 'SENT' },
        { qualification_status: 'REJECTED', approval_status: 'PENDING', outreach_status: 'NOT_SENT' },
      ],
      error: null,
    }

    const stats = await listStats()

    expect(stats.total).toBe(3)
    expect(stats.byQualificationStatus).toEqual({ QUALIFIED: 2, REJECTED: 1 })
    expect(stats.byApprovalStatus).toEqual({ PENDING: 2, APPROVED: 1 })
    expect(stats.byOutreachStatus).toEqual({ NOT_SENT: 2, SENT: 1 })
  })
})

describe('markAsSent', () => {
  test('sets sent_at, final_email_text, outreach_status=SENT, clears last_send_error and gmail_draft_id, bumps updated_at', async () => {
    nextResult = { data: null, error: null }

    await markAsSent('lead-1', 'Final edited body')

    expect(mockFrom).toHaveBeenCalledWith('sales_leads')
    expect(lastBuilder?.update).toHaveBeenCalledWith(
      expect.objectContaining({
        sent_at: expect.any(String),
        final_email_text: 'Final edited body',
        outreach_status: 'SENT',
        last_send_error: null,
        gmail_draft_id: null,
        updated_at: expect.any(String),
      })
    )
    expect(lastBuilder?.eq).toHaveBeenCalledWith('id', 'lead-1')
  })

  test('throws when the update fails', async () => {
    nextResult = { data: null, error: { message: 'row not found' } }
    await expect(markAsSent('lead-1', 'text')).rejects.toThrow('row not found')
  })
})

describe('markSendFailed', () => {
  test('sets last_send_error and bumps updated_at, without touching approval/outreach status', async () => {
    nextResult = { data: null, error: null }

    await markSendFailed('lead-1', 'invalid_grant')

    const updateArg = lastBuilder?.update.mock.calls[0][0]
    expect(updateArg).toEqual(
      expect.objectContaining({ last_send_error: 'invalid_grant', updated_at: expect.any(String) })
    )
    expect(updateArg).not.toHaveProperty('approval_status')
    expect(updateArg).not.toHaveProperty('outreach_status')
    expect(lastBuilder?.eq).toHaveBeenCalledWith('id', 'lead-1')
  })

  test('throws when the update fails', async () => {
    nextResult = { data: null, error: { message: 'Supabase down' } }
    await expect(markSendFailed('lead-1', 'network timeout')).rejects.toThrow('Supabase down')
  })
})

describe('checkOptout', () => {
  test('returns false when no matching row is found', async () => {
    nextResult = { data: null, error: null }
    await expect(checkOptout('nobody@example.com')).resolves.toBe(false)
  })

  test('returns true when a matching row is found', async () => {
    nextResult = { data: { email: 'stop@example.com' }, error: null }
    await expect(checkOptout('stop@example.com')).resolves.toBe(true)
  })

  test('fails safe (treats as opted out) when the query itself errors', async () => {
    nextResult = { data: null, error: { message: 'relation does not exist' } }
    await expect(checkOptout('unsure@example.com')).resolves.toBe(true)
  })
})

describe('addOptout', () => {
  test('inserts the opt-out row', async () => {
    nextResult = { data: null, error: null }
    await addOptout('stop@example.com', 'Some Co')

    expect(mockFrom).toHaveBeenCalledWith('sales_optouts')
    expect(lastBuilder?.insert).toHaveBeenCalledWith({
      email: 'stop@example.com',
      company_name: 'Some Co',
      reason: 'STOP_REQUEST',
    })
  })

  test('throws when the insert fails', async () => {
    nextResult = { data: null, error: { message: 'duplicate key' } }
    await expect(addOptout('stop@example.com')).rejects.toThrow('duplicate key')
  })
})

describe('saveLeads — kvk_number dedup for leads without a website', () => {
  function builderResolvingTo(result: { data: unknown; error: { message: string } | null }) {
    const builder: Record<string, jest.Mock> = {}
    builder.select = jest.fn(() => builder)
    builder.insert = jest.fn(() => builder)
    builder.in = jest.fn(() => builder)
    ;(builder as unknown as { then: PromiseLike<unknown>['then'] }).then = (resolve, reject) =>
      Promise.resolve(result).then(resolve, reject)
    return builder
  }

  let logSpy: jest.SpyInstance
  beforeEach(() => { logSpy = jest.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => logSpy.mockRestore())

  test('skips a website-less lead whose kvk_number already exists', async () => {
    const kvkCheck = builderResolvingTo({ data: [{ kvk_number: '111' }], error: null })
    const insert = builderResolvingTo({ data: [row({ kvk_number: '222' })], error: null })
    mockFrom.mockImplementationOnce(() => kvkCheck).mockImplementationOnce(() => insert)

    await saveLeads([
      { source: 'openkvk', companyName: 'Old Co', kvkNumber: '111' },
      { source: 'openkvk', companyName: 'New Co', kvkNumber: '222' },
    ])

    expect(kvkCheck.select).toHaveBeenCalledWith('kvk_number')
    expect(kvkCheck.in).toHaveBeenCalledWith('kvk_number', ['111', '222'])
    expect(insert.insert).toHaveBeenCalledWith([expect.objectContaining({ company_name: 'New Co', kvk_number: '222' })])
  })

  test('dedupes a repeated kvk_number within the batch before checking the DB', async () => {
    const kvkCheck = builderResolvingTo({ data: [], error: null })
    const insert = builderResolvingTo({ data: [row()], error: null })
    mockFrom.mockImplementationOnce(() => kvkCheck).mockImplementationOnce(() => insert)

    await saveLeads([
      { source: 'openkvk', companyName: 'Dupe A', kvkNumber: '333' },
      { source: 'openkvk', companyName: 'Dupe B', kvkNumber: ' 333 ' },
    ])

    expect(kvkCheck.in).toHaveBeenCalledWith('kvk_number', ['333'])
    expect(insert.insert).toHaveBeenCalledWith([expect.objectContaining({ company_name: 'Dupe A' })])
  })

  test('never uses kvk_number for a lead that has a website (website rule unchanged)', async () => {
    const websiteCheck = builderResolvingTo({ data: [], error: null })
    const insert = builderResolvingTo({ data: [row()], error: null })
    mockFrom.mockImplementationOnce(() => websiteCheck).mockImplementationOnce(() => insert)

    await saveLeads([{ source: 'openkvk', companyName: 'Web Co', companyWebsite: 'https://web.nl', kvkNumber: '444' }])

    expect(websiteCheck.in).toHaveBeenCalledWith('company_website', ['https://web.nl'])
    expect(mockFrom).toHaveBeenCalledTimes(2) // website check + insert, no kvk check
  })

  test('returns [] without inserting when every website-less lead is a kvk duplicate', async () => {
    const kvkCheck = builderResolvingTo({ data: [{ kvk_number: '555' }], error: null })
    mockFrom.mockImplementationOnce(() => kvkCheck)

    const result = await saveLeads([{ source: 'openkvk', companyName: 'Seen Co', kvkNumber: '555' }])

    expect(result).toEqual([])
    expect(mockFrom).toHaveBeenCalledTimes(1)
  })

  test('throws when the kvk_number check fails', async () => {
    mockFrom.mockImplementationOnce(() => builderResolvingTo({ data: null, error: { message: 'timeout' } }))
    await expect(saveLeads([{ source: 'openkvk', companyName: 'X', kvkNumber: '666' }])).rejects.toThrow('kvk_number: timeout')
  })
})
