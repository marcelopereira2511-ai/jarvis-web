import { createSupabaseFake, type FakeResult } from '../../../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

import { listActions, recordAction } from '../../../../src/services/agents/pipeline/audit'

const ID = '11111111-1111-4111-8111-111111111111'

let result: FakeResult
let fake: ReturnType<typeof createSupabaseFake>

beforeEach(() => {
  jest.clearAllMocks()
  result = { data: null, error: null }
  fake = createSupabaseFake(() => result)
  mockFrom.mockImplementation(fake.from)
})

describe('recordAction', () => {
  test('inserts one row with source_table derived from kind, defaulting optional fields to null/false', async () => {
    await recordAction({ kind: 'outbound', opportunityId: ID, action: 'approve' })

    expect(mockFrom).toHaveBeenCalledWith('opportunity_actions')
    const [query] = fake.queries
    expect(fake.argsOf(query, 'insert')[0][0]).toEqual({
      source_table: 'sales_leads',
      opportunity_id: ID,
      action: 'approve',
      dry_run: false,
      actor_email: null,
      from_state: null,
      to_state: null,
      note: null,
    })
  })

  test('maps inbound to marketing_opportunities and passes through dry_run/actor/state/note', async () => {
    await recordAction({
      kind: 'inbound',
      opportunityId: ID,
      action: 'send',
      dryRun: true,
      actorEmail: 'marcelo@example.com',
      fromState: { approval_status: 'PENDING' },
      toState: { approval_status: 'APPROVED' },
      note: 'test note',
    })

    const [query] = fake.queries
    expect(fake.argsOf(query, 'insert')[0][0]).toMatchObject({
      source_table: 'marketing_opportunities',
      dry_run: true,
      actor_email: 'marcelo@example.com',
      from_state: { approval_status: 'PENDING' },
      to_state: { approval_status: 'APPROVED' },
      note: 'test note',
    })
  })

  test('a failed insert is logged and never thrown — audit must not undo an action that already happened', async () => {
    result = { data: null, error: { message: 'permission denied' } }
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    await expect(recordAction({ kind: 'outbound', opportunityId: ID, action: 'reject' })).resolves.toBeUndefined()

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('reject'), 'permission denied')
    errorSpy.mockRestore()
  })
})

describe('listActions', () => {
  test('filters by source_table + opportunity_id, newest first', async () => {
    const rows = [{ id: 'a1', created_at: 'x', action: 'approve', dry_run: false, actor_email: null, from_state: null, to_state: null, note: null }]
    result = { data: rows, error: null }

    const history = await listActions('inbound', ID)

    const [query] = fake.queries
    expect(fake.argsOf(query, 'eq')).toEqual([
      ['source_table', 'marketing_opportunities'],
      ['opportunity_id', ID],
    ])
    expect(fake.argsOf(query, 'order')).toEqual([['created_at', { ascending: false }]])
    expect(history).toEqual(rows)
  })

  test('returns an empty list (not a throw) when the query fails', async () => {
    result = { data: null, error: { message: 'relation does not exist' } }
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    await expect(listActions('outbound', ID)).resolves.toEqual([])

    errorSpy.mockRestore()
  })
})
