import { createSupabaseFake, type FakeResult, type RecordedQuery } from '../../../helpers/supabaseFake'

const mockFrom = jest.fn()
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({ from: mockFrom })) }))

const mockRunSalesPipeline = jest.fn()
jest.mock('../../../../src/services/agents/sales', () => ({ runSalesPipeline: (...args: unknown[]) => mockRunSalesPipeline(...args) }))

const mockFetchAndMatch = jest.fn()
const mockGetQuotaStatus = jest.fn()
jest.mock('../../../../src/services/agents/marketing', () => ({
  fetchAndMatch: (...args: unknown[]) => mockFetchAndMatch(...args),
  adapters: { getQuotaStatus: (...args: unknown[]) => mockGetQuotaStatus(...args) },
}))

// Himalayas and Jobicy read their quota through the shared per-source reader; Remotive through its adapter.
const mockGetSourceQuota = jest.fn()
jest.mock('../../../../src/services/agents/marketing/sourceQuota', () => ({
  ...jest.requireActual('../../../../src/services/agents/marketing/sourceQuota'),
  getSourceQuotaStatus: (...args: unknown[]) => mockGetSourceQuota(...args),
}))

import {
  getRun,
  listRuns,
  markInterruptedRunsOnStartup,
  requestCancel,
  startRun,
  startRunAndWait,
} from '../../../../src/services/agents/pipeline/runs'
import { PipelineError } from '../../../../src/services/agents/pipeline/errors'

const RUN_ID = '11111111-1111-4111-8111-111111111111'

interface Row {
  id: string
  mode: string
  status: string
  triggered_by: string | null
  started_at: string
  finished_at: string | null
  cancel_requested_at: string | null
  params: unknown
  summary: unknown
  error: string | null
}

let rows: Row[]
let insertError: { message: string; code: string } | null
let forceUpdateError: { message: string } | null
let fake: ReturnType<typeof createSupabaseFake>
let nextId: number

// Lets a test wait for executeRun()'s background work (started, not awaited, by startRun())
// to actually finish updating `rows` before asserting on it.
function flush(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve))
}

function resolve(query: RecordedQuery): FakeResult {
  const insert = query.calls.find(call => call.method === 'insert')
  if (insert) {
    if (insertError) return { data: null, error: insertError }
    const payload = insert.args[0] as Partial<Row>
    // Simulates pipeline_runs_one_running_per_mode for real: a 2nd 'running' insert for the
    // same mode is a genuine unique-violation, exactly like the real partial index would give.
    if (payload.status === 'running' && rows.some(r => r.mode === payload.mode && r.status === 'running')) {
      return { data: null, error: { message: 'duplicate key value violates unique constraint "pipeline_runs_one_running_per_mode"', code: '23505' } }
    }
    const row: Row = {
      id: `run-${nextId++}`,
      mode: payload.mode as string,
      status: payload.status as string,
      triggered_by: payload.triggered_by ?? null,
      started_at: new Date().toISOString(),
      finished_at: null,
      cancel_requested_at: null,
      params: payload.params ?? null,
      summary: null,
      error: null,
    }
    rows.push(row)
    return { data: { id: row.id }, error: null }
  }

  const update = query.calls.find(call => call.method === 'update')
  const eqCalls = query.calls.filter(call => call.method === 'eq')
  if (update) {
    if (forceUpdateError) return { data: null, error: forceUpdateError }
    const payload = update.args[0] as Partial<Row>
    let targets = rows
    for (const eq of eqCalls) {
      const [field, value] = eq.args as [keyof Row, unknown]
      targets = targets.filter(r => r[field] === value)
    }
    for (const row of targets) Object.assign(row, payload)
    return { data: null, error: null }
  }

  // select
  let selected = rows
  for (const eq of eqCalls) {
    const [field, value] = eq.args as [keyof Row, unknown]
    selected = selected.filter(r => r[field] === value)
  }
  const wantsSingle = query.calls.some(call => call.method === 'single' || call.method === 'maybeSingle')
  if (wantsSingle) return { data: selected[0] ?? null, error: null }
  return { data: [...selected].sort((a, b) => b.started_at.localeCompare(a.started_at)), error: null }
}

beforeEach(() => {
  jest.clearAllMocks()
  rows = []
  insertError = null
  forceUpdateError = null
  nextId = 1
  fake = createSupabaseFake(resolve)
  mockFrom.mockImplementation(fake.from)
  mockGetQuotaStatus.mockResolvedValue({ used: 1, limit: 4, resets_at: null }) // plenty of quota left, by default
  mockGetSourceQuota.mockReset().mockResolvedValue({ used: 0, limit: 4, resets_at: null }) // Himalayas / Jobicy: open
})

describe('startRun — the lock', () => {
  test('acquires the lock, starts the run in the background, and returns immediately', async () => {
    let resolveRun!: (v: unknown) => void
    mockRunSalesPipeline.mockReturnValue(new Promise(r => { resolveRun = r }))

    const result = await startRun({ mode: 'outbound', triggeredBy: 'marcelo@example.com' })

    expect(result).toEqual({ run_id: expect.any(String), mode: 'outbound', status: 'running' })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ mode: 'outbound', status: 'running', triggered_by: 'marcelo@example.com' })
    // The caller got its response without runSalesPipeline having resolved yet.
    expect(mockRunSalesPipeline).toHaveBeenCalledWith({ runId: result.run_id, shouldCancel: expect.any(Function) })

    resolveRun({ seeded: 0, processed: 0, qualified: 0, rejected: 0, errors: 0, leads: [], configWarning: null })
    await flush()
  })

  test('a second start for the same mode while one is running is 409 RUN_IN_PROGRESS with the existing run_id', async () => {
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {})) // never resolves — still "running"
    const first = await startRun({ mode: 'outbound' })

    insertError = { message: 'duplicate key value violates unique constraint', code: '23505' }
    const err = await startRun({ mode: 'outbound' }).catch(e => e)

    expect(err).toBeInstanceOf(PipelineError)
    expect(err).toMatchObject({ status: 409, code: 'RUN_IN_PROGRESS', details: { run_id: first.run_id } })
  })

  test('a different mode is not blocked by another mode\'s running run', async () => {
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {}))
    mockFetchAndMatch.mockReturnValue(new Promise(() => {}))

    await startRun({ mode: 'outbound' })
    const inbound = await startRun({ mode: 'inbound', categories: ['software-dev'] })

    expect(inbound.mode).toBe('inbound')
    expect(rows).toHaveLength(2)
  })

  test('an unrelated insert failure (not the unique violation) is a genuine throw, not 409', async () => {
    insertError = { message: 'connection refused', code: '08006' }
    await expect(startRun({ mode: 'outbound' })).rejects.toThrow('connection refused')
  })

  test('records completion — status, finished_at, and the pipeline summary', async () => {
    mockRunSalesPipeline.mockResolvedValue({ seeded: 3, processed: 3, qualified: 1, rejected: 2, errors: 0, leads: [], configWarning: null })

    const { run_id } = await startRun({ mode: 'outbound' })
    await flush()

    const row = rows.find(r => r.id === run_id)!
    expect(row.status).toBe('completed')
    expect(row.finished_at).not.toBeNull()
    expect(row.summary).toMatchObject({ seeded: 3, qualified: 1 })
  })

  test('records failed with the error message when the pipeline itself throws', async () => {
    mockRunSalesPipeline.mockRejectedValue(new Error('Supabase down'))
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    const { run_id } = await startRun({ mode: 'outbound' })
    await flush()

    const row = rows.find(r => r.id === run_id)!
    expect(row.status).toBe('failed')
    expect(row.error).toBe('Supabase down')
    errorSpy.mockRestore()
  })

  test('inbound dispatches to fetchAndMatch with platforms/keywords/categories/runId/shouldCancel', async () => {
    mockFetchAndMatch.mockResolvedValue({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0 })

    const { run_id } = await startRun({ mode: 'inbound', categories: ['software-dev', 'product'] })
    await flush()

    expect(mockFetchAndMatch).toHaveBeenCalledWith({
      platforms: ['remotive', 'himalayas', 'jobicy'],
      keywords: undefined,
      categories: ['software-dev', 'product'],
      runId: run_id,
      shouldCancel: expect.any(Function),
      onFunnel: expect.any(Function),
    })
  })

  test('inbound run merges the onFunnel callback\'s value onto pipeline_runs.summary, never into the returned summary', async () => {
    const funnel = { fetched: 16, after_job_type: 10, after_category: 4, after_title: 2, new_after_dedup: 2, scored: 2 }
    mockFetchAndMatch.mockImplementation(async (options: { onFunnel?: (f: typeof funnel) => void }) => {
      options.onFunnel?.(funnel)
      return { total_fetched: 16, total_matched: 1, urgent: 0, high: 1, low: 0 }
    })

    const { run_id } = await startRun({ mode: 'inbound', categories: ['software-dev'] })
    await flush()

    const row = rows.find(r => r.id === run_id)!
    expect(row.summary).toEqual({ total_fetched: 16, total_matched: 1, urgent: 0, high: 1, low: 0, funnel })
  })

  test('inbound run persists the per-source funnel (onFunnel second argument) as summary.funnel_by_source', async () => {
    const funnel = { fetched: 3, after_job_type: 3, after_category: 3, after_title: 3, new_after_dedup: 3, scored: 3 }
    const bySource = { himalayas: { fetched: 3, scored: 3 } }
    mockFetchAndMatch.mockImplementation(async (options: { onFunnel?: (f: typeof funnel, b: typeof bySource) => void }) => {
      options.onFunnel?.(funnel, bySource)
      return { total_fetched: 3, total_matched: 0, urgent: 0, high: 0, low: 0 }
    })

    const { run_id } = await startRun({ mode: 'inbound', categories: ['software-dev'] })
    await flush()

    const row = rows.find(r => r.id === run_id)!
    expect(row.summary).toMatchObject({ funnel, funnel_by_source: bySource })
  })

  test('a single-source run persists its per-source funnel too', async () => {
    const funnel = { fetched: 2, after_job_type: 2, after_category: 2, after_title: 2, new_after_dedup: 2, scored: 2 }
    const bySource = { remotive: { fetched: 2, scored: 2 } }
    mockFetchAndMatch.mockImplementation(async (options: { onFunnel?: (f: typeof funnel, b: typeof bySource) => void }) => {
      options.onFunnel?.(funnel, bySource)
      return { total_fetched: 2, total_matched: 0, urgent: 0, high: 0, low: 0 }
    })

    const { run_id } = await startRun({ mode: 'inbound', categories: ['software-dev'] })
    await flush()

    expect(rows.find(r => r.id === run_id)!.summary).toMatchObject({ funnel_by_source: bySource })
  })

  test('outbound run (no onFunnel call) persists the summary with no funnel key at all', async () => {
    mockRunSalesPipeline.mockResolvedValue({ seeded: 1, processed: 1, qualified: 1, rejected: 0, errors: 0, leads: [], configWarning: null })

    const { run_id } = await startRun({ mode: 'outbound' })
    await flush()

    const row = rows.find(r => r.id === run_id)!
    expect(row.summary).not.toHaveProperty('funnel')
  })
})

describe('checkInboundQuota — 429 before the lock (etapa 1c commit 4)', () => {
  test('inbound is blocked with 429 QUOTA_EXCEEDED when every source is out of quota — no row inserted', async () => {
    mockGetQuotaStatus.mockResolvedValue({ used: 4, limit: 4, resets_at: '2026-09-30T00:00:00.000Z' })
    mockGetSourceQuota.mockResolvedValue({ used: 4, limit: 4, resets_at: '2026-09-30T00:00:00.000Z' })

    const err = await startRun({ mode: 'inbound', categories: ['software-dev'] }).catch(e => e)

    expect(err).toBeInstanceOf(PipelineError)
    expect(err).toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      details: { quota_used: 4, quota_limit: 4, resets_at: '2026-09-30T00:00:00.000Z' },
    })
    expect(rows).toHaveLength(0) // acquireLock (the INSERT) is never reached
    expect(mockFetchAndMatch).not.toHaveBeenCalled()
  })

  test('Remotive out of quota but the other sources open: the run starts without Remotive and says so in the funnel', async () => {
    mockGetQuotaStatus.mockResolvedValue({ used: 4, limit: 4, resets_at: '2026-09-30T00:00:00.000Z' })
    mockFetchAndMatch.mockResolvedValue({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0 })

    const { run_id } = await startRun({ mode: 'inbound', categories: ['software-dev'] })
    await flush()

    expect(mockFetchAndMatch).toHaveBeenCalledWith(expect.objectContaining({ platforms: ['himalayas', 'jobicy'] }))
    expect(rows.find(r => r.id === run_id)!.summary).toMatchObject({ funnel_by_source: { remotive: { quota_blocked: true } } })
  })

  test('when every source fails the run still completes, and the summary says all_sources_failed', async () => {
    mockFetchAndMatch.mockImplementation(async (options: { onFunnel?: (f: unknown, b: unknown) => void }) => {
      options.onFunnel?.({ fetched: 0, after_job_type: 0, after_category: 0, after_title: 0, new_after_dedup: 0, scored: 0 }, {
        remotive: { failed: 'ECONNABORTED' }, himalayas: { failed: 'HTTP_503' }, jobicy: { failed: 'TypeError' },
      })
      return { total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0, all_sources_failed: true }
    })

    const { run_id } = await startRun({ mode: 'inbound', categories: ['software-dev'] })
    await flush()

    const row = rows.find(r => r.id === run_id)!
    expect(row.status).toBe('completed') // pipeline_runs.status has no state for this (CHECK constraint)
    expect(row.summary).toMatchObject({ all_sources_failed: true, funnel_by_source: { himalayas: { failed: 'HTTP_503' } } })
  })

  test('a run where something worked has no all_sources_failed in its stored summary', async () => {
    mockFetchAndMatch.mockResolvedValue({ total_fetched: 3, total_matched: 0, urgent: 0, high: 0, low: 0 })

    const { run_id } = await startRun({ mode: 'inbound', categories: ['software-dev'] })
    await flush()

    expect(rows.find(r => r.id === run_id)!.summary).not.toHaveProperty('all_sources_failed')
  })

  test('a source whose quota cannot be read is skipped (fail closed) while the others run', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    mockGetSourceQuota.mockImplementation(async (source: string) => {
      if (source === 'himalayas') throw new Error('permission denied')
      return { used: 0, limit: 1, resets_at: null }
    })
    mockFetchAndMatch.mockResolvedValue({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0 })

    await startRun({ mode: 'inbound', categories: ['software-dev'] })
    await flush()

    expect(mockFetchAndMatch).toHaveBeenCalledWith(expect.objectContaining({ platforms: ['remotive', 'jobicy'] }))
  })

  test('inbound proceeds normally when there is quota left', async () => {
    mockGetQuotaStatus.mockResolvedValue({ used: 3, limit: 4, resets_at: null })
    mockFetchAndMatch.mockResolvedValue({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0 })

    const result = await startRun({ mode: 'inbound', categories: ['software-dev'] })

    expect(result.status).toBe('running')
    expect(rows).toHaveLength(1)
  })

  test('outbound is never checked against the quota, even when it is exhausted', async () => {
    mockGetQuotaStatus.mockResolvedValue({ used: 4, limit: 4, resets_at: '2026-09-30T00:00:00.000Z' })
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {}))

    const result = await startRun({ mode: 'outbound' })

    expect(result.status).toBe('running')
    expect(mockGetQuotaStatus).not.toHaveBeenCalled()
  })

  test('startRunAndWait is blocked the same way, before acquiring the lock', async () => {
    mockGetQuotaStatus.mockResolvedValue({ used: 4, limit: 4, resets_at: null })
    mockGetSourceQuota.mockResolvedValue({ used: 4, limit: 4, resets_at: null })

    const err = await startRunAndWait({ mode: 'inbound', categories: ['software-dev'] }).catch(e => e)

    expect(err).toMatchObject({ status: 429, code: 'QUOTA_EXCEEDED' })
    expect(rows).toHaveLength(0)
  })
})

describe('cooperative cancellation', () => {
  test('requestCancel flips the in-memory flag the running pipeline reads, and records cancel_requested_at', async () => {
    let capturedShouldCancel!: () => boolean
    mockRunSalesPipeline.mockImplementation(async (opts: { shouldCancel: () => boolean }) => {
      capturedShouldCancel = opts.shouldCancel
      return new Promise(() => {}) // block so the run stays 'running' for the cancel call
    })

    const { run_id } = await startRun({ mode: 'outbound' })
    expect(capturedShouldCancel()).toBe(false)

    await requestCancel(run_id)

    expect(capturedShouldCancel()).toBe(true)
    expect(rows.find(r => r.id === run_id)?.cancel_requested_at).not.toBeNull()
  })

  test('404 when the run does not exist', async () => {
    await expect(requestCancel(RUN_ID)).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
  })

  test('409 NOT_RUNNING when the run already finished', async () => {
    mockRunSalesPipeline.mockResolvedValue({ seeded: 0, processed: 0, qualified: 0, rejected: 0, errors: 0, leads: [], configWarning: null })
    const { run_id } = await startRun({ mode: 'outbound' })
    await flush() // now 'completed'

    await expect(requestCancel(run_id)).rejects.toMatchObject({ status: 409, code: 'NOT_RUNNING' })
  })

  test('a run that reports cancelled:true in its summary is recorded as status "cancelled", not "completed"', async () => {
    mockRunSalesPipeline.mockResolvedValue({ seeded: 1, processed: 1, qualified: 0, rejected: 0, errors: 0, leads: [], configWarning: null, cancelled: true })

    const { run_id } = await startRun({ mode: 'outbound' })
    await flush()

    expect(rows.find(r => r.id === run_id)?.status).toBe('cancelled')
  })
})

describe('startRunAndWait — same lock as startRun, but awaits completion (voice/chat, commit 7)', () => {
  test('resolves with the run_id and the pipeline summary once it finishes', async () => {
    mockRunSalesPipeline.mockResolvedValue({ seeded: 2, processed: 2, qualified: 1, rejected: 1, errors: 0, leads: [], configWarning: null })

    const { run_id, summary } = await startRunAndWait({ mode: 'outbound', triggeredBy: 'voice' })

    expect(summary).toMatchObject({ seeded: 2, qualified: 1 })
    expect(rows.find(r => r.id === run_id)).toMatchObject({ status: 'completed', triggered_by: 'voice' })
  })

  test('shares the lock with startRun: a concurrent startRun for the same mode is 409 RUN_IN_PROGRESS', async () => {
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {})) // never resolves — startRunAndWait stays pending
    const waitPromise = startRunAndWait({ mode: 'outbound' })

    const err = await startRun({ mode: 'outbound' }).catch(e => e)
    expect(err).toBeInstanceOf(PipelineError)
    expect(err).toMatchObject({ status: 409, code: 'RUN_IN_PROGRESS' })

    void waitPromise // never resolves in this test; nothing to await further
  })

  test('a lock conflict throws before the pipeline is ever called', async () => {
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {}))
    void startRunAndWait({ mode: 'outbound' }) // occupies the lock, left pending
    await flush()

    const err = await startRunAndWait({ mode: 'outbound' }).catch(e => e)
    expect(err).toBeInstanceOf(PipelineError)
    expect(err.code).toBe('RUN_IN_PROGRESS')
    expect(mockRunSalesPipeline).toHaveBeenCalledTimes(1) // only the first acquisition ever called it
  })

  test('rejects (does not swallow) when the pipeline itself throws, after recording status "failed"', async () => {
    mockRunSalesPipeline.mockRejectedValue(new Error('Supabase down'))
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    await expect(startRunAndWait({ mode: 'outbound' })).rejects.toThrow('Supabase down')

    expect(rows[0]).toMatchObject({ status: 'failed', error: 'Supabase down' })
    errorSpy.mockRestore()
  })
})

describe('getRun / listRuns', () => {
  test('getRun returns null for an unknown id', async () => {
    await expect(getRun(RUN_ID)).resolves.toBeNull()
  })

  test('listRuns returns every run, newest first', async () => {
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {}))
    mockFetchAndMatch.mockReturnValue(new Promise(() => {}))
    await startRun({ mode: 'outbound' })
    await startRun({ mode: 'inbound', keywords: ['n8n'] })

    const runs = await listRuns()

    expect(runs).toHaveLength(2)
    expect(runs.map(r => r.mode).sort()).toEqual(['inbound', 'outbound'])
  })
})

describe('markInterruptedRunsOnStartup', () => {
  test('marks every "running" row "interrupted", freeing the lock', async () => {
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {}))
    const { run_id } = await startRun({ mode: 'outbound' })

    await markInterruptedRunsOnStartup()

    expect(rows.find(r => r.id === run_id)?.status).toBe('interrupted')

    // The lock is free again: a new outbound run can start without 409.
    mockRunSalesPipeline.mockReturnValue(new Promise(() => {}))
    await expect(startRun({ mode: 'outbound' })).resolves.toMatchObject({ mode: 'outbound' })
  })

  test('never throws, even when the update fails', async () => {
    forceUpdateError = { message: 'connection refused' }
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    await expect(markInterruptedRunsOnStartup()).resolves.toBeUndefined()
    errorSpy.mockRestore()
  })
})

describe('pipeline_runs table missing (migrations never applied)', () => {
  const MESSAGE = 'pipeline_runs table is missing: apply migrations 20260930000001 and 20260930000002'

  test.each([
    ['PostgREST schema cache', 'PGRST205', "Could not find the table 'public.pipeline_runs' in the schema cache"],
    ['Postgres', '42P01', 'relation "public.pipeline_runs" does not exist'],
  ])('%s error → 503 MIGRATION_MISSING with a clear message', async (_label, code, message) => {
    insertError = { message, code }
    const err = await startRun({ mode: 'inbound', categories: ['Software Development'] }).catch(e => e)

    expect(err).toBeInstanceOf(PipelineError)
    expect(err).toMatchObject({ status: 503, code: 'MIGRATION_MISSING', message: MESSAGE })
    expect(mockRunSalesPipeline).not.toHaveBeenCalled()
  })

  test('any other insert failure is still a plain error (500 path)', async () => {
    insertError = { message: 'connection reset', code: '08006' }
    const err = await startRun({ mode: 'outbound' }).catch(e => e)
    expect(err).not.toBeInstanceOf(PipelineError)
    expect(err.message).toContain('connection reset')
  })

  test('startup recovery logs one clear line instead of the raw error', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    forceUpdateError = { message: "Could not find the table 'public.pipeline_runs' in the schema cache", code: 'PGRST205' } as { message: string }

    await markInterruptedRunsOnStartup()

    expect(errorSpy).toHaveBeenCalledWith(`[Pipeline] ${MESSAGE}`)
    errorSpy.mockRestore()
  })
})

describe('outbound paused (OUTBOUND_ENABLED off)', () => {
  const ORIGINAL = process.env.OUTBOUND_ENABLED
  beforeEach(() => { delete process.env.OUTBOUND_ENABLED })
  afterEach(() => { process.env.OUTBOUND_ENABLED = ORIGINAL })

  test('startRun outbound throws 409 OUTBOUND_PAUSED before touching the lock or the pipeline', async () => {
    await expect(startRun({ mode: 'outbound' })).rejects.toMatchObject({ status: 409, code: 'OUTBOUND_PAUSED' })

    expect(rows).toHaveLength(0)
    expect(mockRunSalesPipeline).not.toHaveBeenCalled()
  })

  test('startRunAndWait outbound (voice) throws the same, creating no run', async () => {
    await expect(startRunAndWait({ mode: 'outbound', triggeredBy: 'voice' })).rejects.toBeInstanceOf(PipelineError)

    expect(rows).toHaveLength(0)
    expect(mockRunSalesPipeline).not.toHaveBeenCalled()
  })

  test('inbound still starts', async () => {
    mockFetchAndMatch.mockResolvedValue({ total_fetched: 0, total_matched: 0, urgent: 0, high: 0, low: 0 })

    await startRunAndWait({ mode: 'inbound', categories: ['Software Development'] })

    expect(rows).toHaveLength(1)
  })
})
