// Recording stand-in for supabase-js's chainable query builder. Every chain method is recorded
// and returns the builder; awaiting the builder (or .single()/.maybeSingle()) resolves to
// whatever `resolve` returns for that query — decided at await time, so it sees every call.
//
// Usage (jest.mock factories can only close over `mock`-prefixed names):
//   const mockFrom = jest.fn()
//   jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))
//   const fake = createSupabaseFake(query => ({ data: [], error: null }))
//   mockFrom.mockImplementation(fake.from)

export interface FakeResult {
  data: unknown
  error: { message: string; code?: string } | null
  count?: number | null
}

export interface RecordedCall {
  method: string
  args: unknown[]
}

export interface RecordedQuery {
  table: string
  calls: RecordedCall[]
}

const CHAIN_METHODS = ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'like', 'in', 'or', 'not', 'gte', 'lte', 'order', 'range', 'limit']
const TERMINAL_METHODS = ['single', 'maybeSingle']

export function createSupabaseFake(resolve: (query: RecordedQuery) => FakeResult) {
  const queries: RecordedQuery[] = []

  const from = jest.fn((table: string) => {
    const query: RecordedQuery = { table, calls: [] }
    queries.push(query)
    const builder: Record<string, unknown> = {}

    for (const method of CHAIN_METHODS) {
      builder[method] = jest.fn((...args: unknown[]) => {
        query.calls.push({ method, args })
        return builder
      })
    }
    for (const method of TERMINAL_METHODS) {
      builder[method] = jest.fn((...args: unknown[]) => {
        query.calls.push({ method, args })
        return Promise.resolve(resolve(query))
      })
    }
    builder.then = (onFulfilled: (value: FakeResult) => unknown, onRejected?: (reason: unknown) => unknown) =>
      Promise.resolve(resolve(query)).then(onFulfilled, onRejected)

    return builder
  })

  return {
    from,
    queries,
    /** Args of every call to `method` on one recorded query. */
    argsOf: (query: RecordedQuery, method: string): unknown[][] =>
      query.calls.filter(call => call.method === method).map(call => call.args),
    has: (query: RecordedQuery, method: string): boolean => query.calls.some(call => call.method === method),
  }
}
