// Same minimal fake query builder as tracker.test.ts — see that file's header
// comment for the mechanics (every chain method returns the builder; awaiting
// it, or calling .maybeSingle(), resolves to whatever `nextResult` holds).
// getConfig()/saveConfig()'s read both resolve via .maybeSingle() (nextResult);
// saveConfig()'s write (update or insert, depending on whether a row already
// exists) resolves via the builder's own thenable, from `nextWriteResult`.
let nextResult: { data: unknown; error: { message: string } | null } = { data: null, error: null }
let nextWriteResult: { error: { message: string } | null } = { error: null }
let lastBuilder: Record<string, jest.Mock> | undefined
let lastUpdatePayload: unknown
let lastInsertPayload: unknown

function makeQueryBuilder() {
  const builder: Record<string, jest.Mock> = {}
  builder.select = jest.fn(() => builder)
  builder.eq = jest.fn(() => builder)
  builder.order = jest.fn(() => builder)
  builder.limit = jest.fn(() => builder)
  builder.update = jest.fn((payload: unknown) => {
    lastUpdatePayload = payload
    return builder
  })
  builder.insert = jest.fn((payload: unknown) => {
    lastInsertPayload = payload
    return builder
  })
  builder.maybeSingle = jest.fn(() => Promise.resolve(nextResult))
  ;(builder as unknown as { then: PromiseLike<unknown>['then'] }).then = (resolve, reject) =>
    Promise.resolve(nextWriteResult).then(resolve, reject)
  lastBuilder = builder
  return builder
}

const mockFrom = jest.fn(() => makeQueryBuilder())

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({ from: mockFrom })),
}))

import { getConfig, saveConfig, inferSectorFromSbi } from '../../../../src/services/agents/sales/config'

beforeEach(() => {
  nextResult = { data: null, error: null }
  nextWriteResult = { error: null }
  lastUpdatePayload = undefined
  lastInsertPayload = undefined
})

describe('getConfig', () => {
  test('maps the persisted row to camelCase', async () => {
    nextResult = {
      data: { sbi_codes: ['8230', '7820'], city: 'Rotterdam', limit_per_run: 25, cadence_per_week: 10, updated_at: '2026-09-01T00:00:00.000Z' },
      error: null,
    }

    const config = await getConfig()

    expect(config).toEqual({
      sbiCodes: ['8230', '7820'],
      city: 'Rotterdam',
      limitPerRun: 25,
      cadencePerWeek: 10,
      updatedAt: '2026-09-01T00:00:00.000Z',
    })
    expect(lastBuilder?.order).toHaveBeenCalledWith('created_at', { ascending: true })
    expect(lastBuilder?.limit).toHaveBeenCalledWith(1)
  })

  test('returns the built-in default when no row has ever been saved', async () => {
    nextResult = { data: null, error: null }

    const config = await getConfig()

    expect(config.sbiCodes).toEqual(['8230'])
    expect(config.city).toBe('Amsterdam')
    expect(config.limitPerRun).toBe(10)
    expect(config.cadencePerWeek).toBe(20)
  })

  test('throws on a query error', async () => {
    nextResult = { data: null, error: { message: 'relation "sales_config" does not exist' } }
    await expect(getConfig()).rejects.toThrow('relation "sales_config" does not exist')
  })
})

describe('saveConfig', () => {
  test('updates the existing row (by its real id) in snake_case, when one exists', async () => {
    nextResult = { data: { id: '2a5e02cf-7834-4a42-9959-de41a2379851' }, error: null }

    const result = await saveConfig({ sbiCodes: ['8230'], city: 'Amsterdam', limitPerRun: 15, cadencePerWeek: 30 })

    expect(lastUpdatePayload).toEqual(
      expect.objectContaining({
        sbi_codes: ['8230'],
        city: 'Amsterdam',
        limit_per_run: 15,
        cadence_per_week: 30,
      })
    )
    expect(lastUpdatePayload).not.toHaveProperty('id')
    expect(lastBuilder?.eq).toHaveBeenCalledWith('id', '2a5e02cf-7834-4a42-9959-de41a2379851')
    expect(lastInsertPayload).toBeUndefined()
    expect(result.sbiCodes).toEqual(['8230'])
    expect(result.updatedAt).toEqual(expect.any(String))
  })

  test('inserts a first row, with no id, when none has ever been saved', async () => {
    nextResult = { data: null, error: null }

    const result = await saveConfig({ sbiCodes: ['8230'], city: 'Amsterdam', limitPerRun: 15, cadencePerWeek: 30 })

    expect(lastInsertPayload).toEqual(
      expect.objectContaining({
        sbi_codes: ['8230'],
        city: 'Amsterdam',
        limit_per_run: 15,
        cadence_per_week: 30,
      })
    )
    expect(lastInsertPayload).not.toHaveProperty('id')
    expect(lastUpdatePayload).toBeUndefined()
    expect(result.sbiCodes).toEqual(['8230'])
    expect(result.updatedAt).toEqual(expect.any(String))
  })

  test('throws when reading the existing row fails', async () => {
    nextResult = { data: null, error: { message: 'permission denied' } }
    await expect(
      saveConfig({ sbiCodes: ['8230'], city: 'Amsterdam', limitPerRun: 10, cadencePerWeek: 20 })
    ).rejects.toThrow('permission denied')
  })

  test('throws on a write error', async () => {
    nextResult = { data: null, error: null }
    nextWriteResult = { error: { message: 'permission denied' } }
    await expect(
      saveConfig({ sbiCodes: ['8230'], city: 'Amsterdam', limitPerRun: 10, cadencePerWeek: 20 })
    ).rejects.toThrow('permission denied')
  })
})

describe('inferSectorFromSbi', () => {
  test('maps known SBI codes to their sector', () => {
    expect(inferSectorFromSbi('8230')).toBe('events')
    expect(inferSectorFromSbi('7820')).toBe('staffing')
    expect(inferSectorFromSbi('7021')).toBe('creative_agency')
    expect(inferSectorFromSbi('8552')).toBe('education')
  })

  test('maps the verified OpenKvK seed SBI codes to their sector', () => {
    expect(inferSectorFromSbi('8230')).toBe('events')
    expect(inferSectorFromSbi('7810')).toBe('staffing')
    expect(inferSectorFromSbi('7311')).toBe('creative_agency')
    expect(inferSectorFromSbi('85592')).toBe('education')
  })

  test('maps 70221 (organisatie-advies) to "other" — no separate consulting category in the rubric', () => {
    expect(inferSectorFromSbi('70221')).toBe('other')
  })

  test('does not map SBI codes that do not exist in OpenKvK', () => {
    expect(inferSectorFromSbi('78101')).toBe('other')
    expect(inferSectorFromSbi('78103')).toBe('other')
    expect(inferSectorFromSbi('85593')).toBe('other')
  })

  test('falls back to "other" for an unrecognized code', () => {
    expect(inferSectorFromSbi('9999')).toBe('other')
  })
})
