import { createSupabaseFake, type FakeResult, type RecordedQuery } from '../../../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

const mockOutboundGetById = jest.fn()
jest.mock('../../../../src/services/agents/sales/tracker', () => ({ getById: mockOutboundGetById }))
const mockInboundGetById = jest.fn()
jest.mock('../../../../src/services/agents/marketing/tracker', () => ({ getById: mockInboundGetById }))
const mockListActions = jest.fn()
jest.mock('../../../../src/services/agents/pipeline/audit', () => ({ listActions: mockListActions }))

import { getLeadDetail, listLeads, type LeadFilters } from '../../../../src/services/agents/pipeline/leadsQuery'
import { PipelineError } from '../../../../src/services/agents/pipeline/errors'

const OUT_ID = '11111111-1111-4111-8111-111111111111'
const IN_ID = '22222222-2222-4222-8222-222222222222'
const IN_ID_2 = '33333333-3333-4333-8333-333333333333'

function viewRow(id: string, sourceType: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    source_type: sourceType,
    opportunity_type: sourceType.startsWith('outbound') ? 'outbound_pitch' : 'inbound_freelance',
    display_name: `Name ${id.slice(0, 4)}`,
    match_status: 'QUALIFIED',
    red_flags: [],
    match_summary: null,
    approval_status: 'PENDING',
    normalized_status: 'PENDING',
    ...overrides,
  }
}

const outboundState = {
  id: OUT_ID,
  qualification_status: 'QUALIFIED',
  approval_status: 'PENDING',
  outreach_status: 'NOT_SENT',
  email_draft: 'Hi',
  outreach_email: 'info@acme.nl',
  last_send_error: null,
  red_flags: [],
}

const inboundState = {
  id: IN_ID,
  match_status: 'REVIEW',
  approval_status: 'PENDING',
  submission_status: 'NOT_SUBMITTED',
  opportunity_type: 'inbound_freelance',
  proposal_draft: null,
  application_package: null,
  red_flags: [],
  match_summary: 'x [TYPE_UNCERTAIN: close call]',
}

let tables: Record<string, FakeResult>
let fake: ReturnType<typeof createSupabaseFake>

function queriesOf(table: string): RecordedQuery[] {
  return fake.queries.filter(q => q.table === table)
}

function filters(overrides: Partial<LeadFilters> = {}): LeadFilters {
  return { page: 1, page_size: 50, sort: 'created_at', order: 'desc', ...overrides }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockListActions.mockResolvedValue([])
  tables = {
    opportunities_view: {
      data: [
        viewRow(OUT_ID, 'outbound_openkvk'),
        viewRow(IN_ID, 'inbound_remotive', { match_status: 'REVIEW', match_summary: 'x [TYPE_UNCERTAIN: close call]' }),
      ],
      error: null,
      count: 2,
    },
    sales_leads: { data: [outboundState], error: null },
    marketing_opportunities: { data: [inboundState], error: null },
  }
  fake = createSupabaseFake(query => tables[query.table])
  mockFrom.mockImplementation(fake.from)
})

describe('listLeads', () => {
  test('pages the view with an exact count, newest first, nulls last', async () => {
    const page = await listLeads(filters())

    const [view] = queriesOf('opportunities_view')
    expect(fake.argsOf(view, 'select')).toEqual([['*', { count: 'exact' }]])
    expect(fake.argsOf(view, 'order')).toEqual([['created_at', { ascending: false, nullsFirst: false }]])
    expect(fake.argsOf(view, 'range')).toEqual([[0, 49]])
    expect(page.total).toBe(2)
    expect(page.page).toBe(1)
    expect(page.page_size).toBe(50)
  })

  test('page 3 of 10 reads rows 20-29', async () => {
    await listLeads(filters({ page: 3, page_size: 10, sort: 'match_score', order: 'asc' }))
    const [view] = queriesOf('opportunities_view')
    expect(fake.argsOf(view, 'range')).toEqual([[20, 29]])
    expect(fake.argsOf(view, 'order')).toEqual([['match_score', { ascending: true, nullsFirst: false }]])
  })

  test('maps kind to a source_type prefix and decision to both vocabularies', async () => {
    await listLeads(filters({ kind: 'outbound', decision: 'ACCEPTED', normalized_status: 'PENDING', approval_status: 'PENDING' }))
    const [view] = queriesOf('opportunities_view')
    expect(fake.argsOf(view, 'like')).toEqual([['source_type', 'outbound_%']])
    expect(fake.argsOf(view, 'in')).toEqual([['match_status', ['QUALIFIED', 'MATCH']]])
    expect(fake.argsOf(view, 'eq')).toEqual([
      ['normalized_status', 'PENDING'],
      ['approval_status', 'PENDING'],
    ])
  })

  test('enriches each row with ref, decision, flags, queue and allowed_actions from its source table', async () => {
    const { leads } = await listLeads(filters())

    expect(leads[0]).toMatchObject({
      ref: { kind: 'outbound', id: OUT_ID },
      decision: 'ACCEPTED',
      queue: 'approve',
      allowed_actions: ['approve', 'edit', 'reject'],
    })
    expect(leads[1]).toMatchObject({
      ref: { kind: 'inbound', id: IN_ID },
      decision: 'REVIEW',
      flags: ['TYPE_UNCERTAIN'],
      queue: 'review',
      allowed_actions: ['promote', 'reject'],
    })
    // State is read only for the page's ids, per table.
    expect(fake.argsOf(queriesOf('sales_leads')[0], 'in')).toEqual([['id', [OUT_ID]]])
    expect(fake.argsOf(queriesOf('marketing_opportunities')[0], 'in')).toEqual([['id', [IN_ID]]])
  })

  test('skips the state query for a side with no rows on the page', async () => {
    tables.opportunities_view = { data: [viewRow(OUT_ID, 'outbound_openkvk')], error: null, count: 1 }
    await listLeads(filters())
    expect(queriesOf('marketing_opportunities')).toHaveLength(0)
  })

  test('queue filter: resolves ids from the source tables, restricted by kind, then filters the view by id', async () => {
    tables.marketing_opportunities = {
      data: [inboundState, { ...inboundState, id: IN_ID_2, match_status: 'MATCH', proposal_draft: 'p' }],
      error: null,
    }
    await listLeads(filters({ queue: 'review', kind: 'inbound' }))

    const [view] = queriesOf('opportunities_view')
    expect(fake.argsOf(view, 'in')).toContainEqual(['id', [IN_ID]])
  })

  test('queue filter with nothing waiting returns an empty page without querying the view', async () => {
    const page = await listLeads(filters({ queue: 'submit' }))
    expect(page).toEqual({ leads: [], page: 1, page_size: 50, total: 0 })
    expect(queriesOf('opportunities_view')).toHaveLength(0)
  })

  test('throws when the view query fails', async () => {
    tables.opportunities_view = { data: null, error: { message: 'relation does not exist' } }
    await expect(listLeads(filters())).rejects.toThrow('relation does not exist')
  })
})

describe('getLeadDetail', () => {
  test('404 NOT_FOUND when the source row does not exist', async () => {
    mockInboundGetById.mockResolvedValue(null)
    const err = await getLeadDetail('inbound', IN_ID).catch(e => e)
    expect(err).toBeInstanceOf(PipelineError)
    expect(err).toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  test('reads the right source table and the view row of the same kind', async () => {
    mockOutboundGetById.mockResolvedValue({ ...outboundState, company_name: 'Acme' })
    tables.opportunities_view = { data: viewRow(OUT_ID, 'outbound_openkvk'), error: null }

    const lead = await getLeadDetail('outbound', OUT_ID)

    expect(mockOutboundGetById).toHaveBeenCalledWith(OUT_ID)
    expect(mockInboundGetById).not.toHaveBeenCalled()
    const [view] = queriesOf('opportunities_view')
    expect(fake.argsOf(view, 'eq')).toEqual([['id', OUT_ID]])
    expect(fake.argsOf(view, 'like')).toEqual([['source_type', 'outbound_%']])
    expect(lead).toMatchObject({
      ref: { kind: 'outbound', id: OUT_ID },
      allowed_actions: ['approve', 'edit', 'reject'],
      promote_requires_opportunity_type: false,
      source: { company_name: 'Acme' },
      history: [],
    })
  })

  test('history comes from the audit trail, looked up by the same kind/id', async () => {
    mockOutboundGetById.mockResolvedValue(outboundState)
    tables.opportunities_view = { data: viewRow(OUT_ID, 'outbound_openkvk'), error: null }
    const entries = [{ id: 'a1', created_at: 'x', action: 'approve', dry_run: false, actor_email: null, from_state: null, to_state: null, note: null }]
    mockListActions.mockResolvedValue(entries)

    const lead = await getLeadDetail('outbound', OUT_ID)

    expect(mockListActions).toHaveBeenCalledWith('outbound', OUT_ID)
    expect(lead.history).toEqual(entries)
  })

  test('flags a TYPE_UNCERTAIN inbound opportunity as needing an explicit type to promote', async () => {
    mockInboundGetById.mockResolvedValue(inboundState)
    tables.opportunities_view = { data: viewRow(IN_ID, 'inbound_remotive', { match_status: 'REVIEW' }), error: null }

    const lead = await getLeadDetail('inbound', IN_ID)
    expect(lead.promote_requires_opportunity_type).toBe(true)
  })

  test('throws (500 path) when the view has no row for an existing source row', async () => {
    mockOutboundGetById.mockResolvedValue(outboundState)
    tables.opportunities_view = { data: null, error: null }
    await expect(getLeadDetail('outbound', OUT_ID)).rejects.toThrow('has no row')
  })
})

describe('listLeads — work-list filters', () => {
  test('queues: keeps ids in any of the listed queues, across both kinds', async () => {
    tables.marketing_opportunities = {
      data: [inboundState, { ...inboundState, id: IN_ID_2, match_status: 'REJECTED', approval_status: 'REJECTED' }],
      error: null,
    }
    await listLeads(filters({ queues: ['review', 'approve'] }))

    const [view] = queriesOf('opportunities_view')
    const idFilter = fake.argsOf(view, 'in').find(args => args[0] === 'id')
    expect(idFilter?.[1]).toEqual(expect.arrayContaining([OUT_ID, IN_ID]))
    expect(idFilter?.[1]).not.toContain(IN_ID_2)
  })

  test('queues with nothing waiting returns an empty page without querying the view', async () => {
    const page = await listLeads(filters({ queues: ['send_failed', 'submit'] }))
    expect(page.total).toBe(0)
    expect(queriesOf('opportunities_view')).toHaveLength(0)
  })

  test('undecided: hides rejected and approved-and-done rows via one .or() filter', async () => {
    await listLeads(filters({ undecided: true }))
    const [view] = queriesOf('opportunities_view')
    expect(fake.argsOf(view, 'or')).toEqual([[
      'and(match_status.neq.REJECTED,approval_status.neq.REJECTED,or(approval_status.neq.APPROVED,normalized_status.eq.PENDING))',
    ]])
  })

  test('undecided + since: also keeps anything created since the run started', async () => {
    await listLeads(filters({ undecided: true, since: '2026-09-30T10:00:00Z' }))
    const [view] = queriesOf('opportunities_view')
    const [[expression]] = fake.argsOf(view, 'or') as string[][]
    expect(expression.startsWith('created_at.gte."2026-09-30T10:00:00.000Z",and(')).toBe(true)
  })

  test('without undecided no .or() is applied (history view shows everything)', async () => {
    await listLeads(filters({ since: '2026-09-30T10:00:00Z' }))
    const [view] = queriesOf('opportunities_view')
    expect(fake.has(view, 'or')).toBe(false)
  })
})
