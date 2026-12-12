// Bloco 2 — voice/chat entry points for the unified Lead Pipeline's inbound run + cancel.
// agents/pipeline/runs is mocked wholesale: this file only checks that each tool parses the
// command correctly, calls the right runs.ts function, and formats a PT/EN result — same
// pattern as tools/sales.test.ts.

const mockStartRunAndWait = jest.fn()
const mockListRuns = jest.fn()
const mockRequestCancel = jest.fn()

jest.mock('../../../src/services/agents/pipeline/runs', () => ({
  startRunAndWait: mockStartRunAndWait,
  listRuns: mockListRuns,
  requestCancel: mockRequestCancel,
}))

const mockMarkSubmitted = jest.fn()
jest.mock('../../../src/services/agents/pipeline/inboundActions', () => ({ markSubmitted: mockMarkSubmitted }))

const mockListAllInbound = jest.fn()
jest.mock('../../../src/services/agents/marketing/tracker', () => ({ listAll: mockListAllInbound }))

import { runPipelineInbound, runPipelineCancel, runPipelineMarkSubmitted } from '../../../src/services/tools/pipeline'
import { PipelineError } from '../../../src/services/agents/pipeline/errors'

beforeEach(() => {
  jest.clearAllMocks()
})

describe('runPipelineInbound', () => {
  test('extracts categories after "para" and starts an inbound run', async () => {
    mockStartRunAndWait.mockResolvedValue({
      run_id: 'run-1',
      summary: { total_fetched: 16, total_matched: 3, urgent: 1, high: 1, low: 1 },
    })

    const result = await runPipelineInbound('Jarvis, corre o pipeline inbound para Software Development, Customer Service', 'pt')

    expect(mockStartRunAndWait).toHaveBeenCalledWith({
      mode: 'inbound',
      categories: ['Software Development', 'Customer Service'],
      triggeredBy: 'voice',
    })
    expect(result.text).toMatch(/16 obtidas.*3 correspondidas/)
  })

  test('extracts categories after "for" (English) and summarizes in English', async () => {
    mockStartRunAndWait.mockResolvedValue({
      run_id: 'run-2',
      summary: { total_fetched: 10, total_matched: 2, urgent: 0, high: 1, low: 1 },
    })

    const result = await runPipelineInbound('Jarvis, run the inbound pipeline for Artificial Intelligence', 'en')

    expect(mockStartRunAndWait).toHaveBeenCalledWith({
      mode: 'inbound',
      categories: ['Artificial Intelligence'],
      triggeredBy: 'voice',
    })
    expect(result.text).toMatch(/10 fetched.*2 matched/)
  })

  test('splits on "and"/"e" as well as commas', async () => {
    mockStartRunAndWait.mockResolvedValue({ run_id: 'run-3', summary: { total_fetched: 0, total_matched: 0 } })
    await runPipelineInbound('corre o pipeline inbound para Software Development e Customer Service', 'pt')
    expect(mockStartRunAndWait).toHaveBeenCalledWith({
      mode: 'inbound',
      categories: ['Software Development', 'Customer Service'],
      triggeredBy: 'voice',
    })
  })

  test('caps at 4 categories (MAX_SEED_TERMS)', async () => {
    mockStartRunAndWait.mockResolvedValue({ run_id: 'run-4', summary: {} })
    await runPipelineInbound('corre o pipeline inbound para A, B, C, D, E', 'pt')
    expect(mockStartRunAndWait).toHaveBeenCalledWith({
      mode: 'inbound',
      categories: ['A', 'B', 'C', 'D'],
      triggeredBy: 'voice',
    })
  })

  test('never invents a default when no categories are named — asks instead, without calling startRunAndWait', async () => {
    const result = await runPipelineInbound('Jarvis, corre o pipeline inbound', 'pt')
    expect(mockStartRunAndWait).not.toHaveBeenCalled()
    expect(result.text).toMatch(/que categorias/i)
  })

  test('the "no categories" prompt is in English when language is "en"', async () => {
    const result = await runPipelineInbound('Jarvis, run the inbound pipeline', 'en')
    expect(result.text).toMatch(/which categories/i)
  })

  test('RUN_IN_PROGRESS reports a friendly message instead of throwing', async () => {
    mockStartRunAndWait.mockRejectedValue(new PipelineError(409, 'RUN_IN_PROGRESS', 'An inbound run is already in progress'))
    const result = await runPipelineInbound('corre o pipeline inbound para X', 'pt')
    expect(result.text).toBe('An inbound run is already in progress')
  })

  test('QUOTA_EXCEEDED reports a friendly message instead of throwing', async () => {
    mockStartRunAndWait.mockRejectedValue(new PipelineError(429, 'QUOTA_EXCEEDED', 'Remotive daily request quota is exhausted'))
    const result = await runPipelineInbound('corre o pipeline inbound para X', 'pt')
    expect(result.text).toBe('Remotive daily request quota is exhausted')
  })

  test('any other failure still propagates (not swallowed)', async () => {
    mockStartRunAndWait.mockRejectedValue(new Error('Supabase down'))
    await expect(runPipelineInbound('corre o pipeline inbound para X', 'pt')).rejects.toThrow('Supabase down')
  })
})

describe('runPipelineCancel', () => {
  test('cancels every currently-running run when no mode is named', async () => {
    mockListRuns.mockResolvedValue([
      { id: 'run-in', mode: 'inbound', status: 'running' },
      { id: 'run-out', mode: 'outbound', status: 'running' },
      { id: 'run-old', mode: 'inbound', status: 'completed' },
    ])
    const result = await runPipelineCancel('Jarvis, cancela o pipeline', 'pt')
    expect(mockRequestCancel).toHaveBeenCalledWith('run-in')
    expect(mockRequestCancel).toHaveBeenCalledWith('run-out')
    expect(mockRequestCancel).toHaveBeenCalledTimes(2)
    expect(result.text).toMatch(/inbound.*outbound|outbound.*inbound/)
  })

  test('cancels only the named mode', async () => {
    mockListRuns.mockResolvedValue([
      { id: 'run-in', mode: 'inbound', status: 'running' },
      { id: 'run-out', mode: 'outbound', status: 'running' },
    ])
    await runPipelineCancel('Jarvis, cancela o pipeline inbound', 'pt')
    expect(mockRequestCancel).toHaveBeenCalledWith('run-in')
    expect(mockRequestCancel).toHaveBeenCalledTimes(1)
  })

  test('reports "nothing running" without error when there is nothing to cancel', async () => {
    mockListRuns.mockResolvedValue([])
    const result = await runPipelineCancel('cancel the pipeline', 'en')
    expect(mockRequestCancel).not.toHaveBeenCalled()
    expect(result.text).toMatch(/no pipeline run is currently running/i)
  })

  test('"nothing running" message names the mode when one was given', async () => {
    mockListRuns.mockResolvedValue([{ id: 'run-out', mode: 'outbound', status: 'running' }])
    const result = await runPipelineCancel('cancela o pipeline inbound', 'pt')
    expect(mockRequestCancel).not.toHaveBeenCalled()
    expect(result.text).toMatch(/pipeline inbound/i)
  })
})

describe('runPipelineMarkSubmitted', () => {
  function opp(overrides: Record<string, unknown> = {}) {
    return {
      id: 'opp-1', title: 'Senior Backend Engineer', client_name: 'Acme BV',
      approval_status: 'APPROVED', submission_status: 'NOT_SUBMITTED',
      ...overrides,
    }
  }

  test('resolves the single eligible opportunity when no name is given', async () => {
    mockListAllInbound.mockResolvedValue([opp()])
    mockMarkSubmitted.mockResolvedValue({ submission_status: 'SUBMITTED', submitted_at: 'x', idempotent: false })

    const result = await runPipelineMarkSubmitted('Jarvis, marca a candidatura como submetida', 'pt')

    expect(mockMarkSubmitted).toHaveBeenCalledWith('opp-1', { actorEmail: 'voice' })
    expect(result.text).toContain('Senior Backend Engineer')
  })

  test('matches a named company against client_name', async () => {
    mockListAllInbound.mockResolvedValue([
      opp({ id: 'opp-a', client_name: 'Acme BV' }),
      opp({ id: 'opp-b', client_name: 'Other Co', title: 'Frontend Dev' }),
    ])
    mockMarkSubmitted.mockResolvedValue({ submission_status: 'SUBMITTED', submitted_at: 'x', idempotent: false })

    await runPipelineMarkSubmitted('Jarvis, marca a candidatura de Acme como submetida', 'pt')

    expect(mockMarkSubmitted).toHaveBeenCalledWith('opp-a', { actorEmail: 'voice' })
  })

  test('matches a named title when client_name does not match', async () => {
    mockListAllInbound.mockResolvedValue([opp({ id: 'opp-c', title: 'Senior Backend Engineer', client_name: null })])
    mockMarkSubmitted.mockResolvedValue({ submission_status: 'SUBMITTED', submitted_at: 'x', idempotent: false })

    await runPipelineMarkSubmitted("Jarvis, mark Backend Engineer's application as submitted", 'en')

    expect(mockMarkSubmitted).toHaveBeenCalledWith('opp-c', { actorEmail: 'voice' })
  })

  test('ignores opportunities not APPROVED+NOT_SUBMITTED even if the name matches', async () => {
    mockListAllInbound.mockResolvedValue([opp({ approval_status: 'PENDING' })])
    await expect(runPipelineMarkSubmitted('marca a candidatura de Acme como submetida', 'pt')).rejects.toThrow(/no approved application/i)
    expect(mockMarkSubmitted).not.toHaveBeenCalled()
  })

  test('0 eligible with no name given is a clear error, not a silent no-op', async () => {
    mockListAllInbound.mockResolvedValue([])
    await expect(runPipelineMarkSubmitted('marca a candidatura como submetida', 'pt')).rejects.toThrow(/no approved application is awaiting/i)
  })

  test('2+ eligible with no name given asks to be specific instead of guessing', async () => {
    mockListAllInbound.mockResolvedValue([opp({ id: 'opp-a' }), opp({ id: 'opp-b', title: 'Other Role' })])
    await expect(runPipelineMarkSubmitted('marca a candidatura como submetida', 'pt')).rejects.toThrow(/name the company or job title/i)
    expect(mockMarkSubmitted).not.toHaveBeenCalled()
  })

  test('2+ matches for a given name also asks to be specific', async () => {
    mockListAllInbound.mockResolvedValue([
      opp({ id: 'opp-a', title: 'Backend Engineer A' }),
      opp({ id: 'opp-b', title: 'Backend Engineer B' }),
    ])
    await expect(runPipelineMarkSubmitted('marca a candidatura de Backend Engineer como submetida', 'pt')).rejects.toThrow(/be more specific/i)
  })

  test('summarizes in English', async () => {
    mockListAllInbound.mockResolvedValue([opp()])
    mockMarkSubmitted.mockResolvedValue({ submission_status: 'SUBMITTED', submitted_at: 'x', idempotent: false })
    const result = await runPipelineMarkSubmitted('mark the application as submitted', 'en')
    expect(result.text).toMatch(/marked.*as submitted/i)
  })
})
