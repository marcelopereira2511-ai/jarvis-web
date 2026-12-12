// Sessão A6 — voice/chat entry points for the Sales Pipeline. agents/sales is
// mocked wholesale: this file only checks that each tool parses the command
// correctly and calls the right pipeline function, and formats a PT/EN result.

const mockListPending = jest.fn()
const mockFindPendingByCompany = jest.fn()
const mockApprove = jest.fn()
const mockReject = jest.fn()
const mockEdit = jest.fn()

jest.mock('../../../src/services/agents/sales', () => ({
  listPending: mockListPending,
  findPendingByCompany: mockFindPendingByCompany,
  approve: mockApprove,
  reject: mockReject,
  edit: mockEdit,
}))

const mockStartRunAndWait = jest.fn()
jest.mock('../../../src/services/agents/pipeline/runs', () => ({ startRunAndWait: mockStartRunAndWait }))

import { runSalesRun, runSalesList, runSalesApprove, runSalesReject, runSalesEdit } from '../../../src/services/tools/sales'
import { PipelineError } from '../../../src/services/agents/pipeline/errors'

beforeEach(() => {
  jest.clearAllMocks()
})

describe('runSalesRun', () => {
  test('runs the pipeline (via the pipeline/runs.ts lock) and summarizes the result in Portuguese', async () => {
    mockStartRunAndWait.mockResolvedValue({ run_id: 'run-1', summary: { seeded: 5, processed: 5, qualified: 2, rejected: 3, errors: 0, leads: [] } })
    const result = await runSalesRun('Jarvis, corre o pipeline', 'pt')
    expect(mockStartRunAndWait).toHaveBeenCalledWith({ mode: 'outbound', triggeredBy: 'voice' })
    expect(result.text).toMatch(/5 seedados.*2 qualificados.*3 rejeitados/)
  })

  test('tells the user outbound is paused instead of failing (PT and EN)', async () => {
    mockStartRunAndWait.mockRejectedValue(new PipelineError(409, 'OUTBOUND_PAUSED', 'Outbound is paused'))

    const pt = await runSalesRun('Jarvis, corre o pipeline', 'pt')
    const en = await runSalesRun('Jarvis, run the pipeline', 'en')

    expect(pt.text).toMatch(/outbound.*pausa/i)
    expect(en.text).toMatch(/outbound.*paused/i)
  })

  test('summarizes in English', async () => {
    mockStartRunAndWait.mockResolvedValue({ run_id: 'run-1', summary: { seeded: 1, processed: 1, qualified: 1, rejected: 0, errors: 0, leads: [] } })
    const result = await runSalesRun('Jarvis, run the pipeline', 'en')
    expect(result.text).toMatch(/1 seeded.*1 qualified.*0 rejected/)
  })

  test('appends a visible warning when the run fell back to the default seed (configWarning set)', async () => {
    mockStartRunAndWait.mockResolvedValue({
      run_id: 'run-1',
      summary: {
        seeded: 1, processed: 1, qualified: 0, rejected: 1, errors: 0, leads: [],
        configWarning: 'Configuração não encontrada (relation does not exist) — a usar seed por omissão (SBI 8230, Amsterdam).',
      },
    })
    const result = await runSalesRun('Jarvis, corre o pipeline', 'pt')
    expect(result.text).toMatch(/Aviso:.*seed por omissão/)
  })

  test('says nothing extra when configWarning is null', async () => {
    mockStartRunAndWait.mockResolvedValue({ run_id: 'run-1', summary: { seeded: 1, processed: 1, qualified: 1, rejected: 0, errors: 0, leads: [], configWarning: null } })
    const result = await runSalesRun('Jarvis, corre o pipeline', 'pt')
    expect(result.text).not.toMatch(/Aviso/)
  })

  describe('etapa 1c: concurrency guard via pipeline/runs.ts', () => {
    test('a lock conflict (voice vs. a run already in progress) reports a friendly message instead of throwing', async () => {
      mockStartRunAndWait.mockRejectedValue(new PipelineError(409, 'RUN_IN_PROGRESS', 'A outbound run is already in progress'))
      const result = await runSalesRun('Jarvis, corre o pipeline', 'pt')
      expect(result.text).toMatch(/já há um pipeline.*a correr/i)
    })

    test('the friendly message is in English when language is "en"', async () => {
      mockStartRunAndWait.mockRejectedValue(new PipelineError(409, 'RUN_IN_PROGRESS', 'A outbound run is already in progress'))
      const result = await runSalesRun('Jarvis, run the pipeline', 'en')
      expect(result.text).toMatch(/already in progress/i)
    })

    test('any other failure still propagates (not swallowed as a friendly message)', async () => {
      mockStartRunAndWait.mockRejectedValue(new Error('Supabase down'))
      await expect(runSalesRun('Jarvis, corre o pipeline', 'pt')).rejects.toThrow('Supabase down')
    })
  })
})

describe('runSalesList', () => {
  test('lists pending leads with score and priority', async () => {
    mockListPending.mockResolvedValue([
      { company_name: 'Pastiche Events', qualification_score: 75, qualification_priority: 'HIGH' },
    ])
    const result = await runSalesList('Jarvis, mostra leads', 'pt')
    expect(result.text).toContain('Pastiche Events')
    expect(result.text).toContain('75/100')
    expect(result.text).toContain('HIGH')
  })

  test('says there are none when the queue is empty', async () => {
    mockListPending.mockResolvedValue([])
    const result = await runSalesList('Jarvis, leads de hoje', 'pt')
    expect(result.text).toBe('Nenhum lead a aguardar aprovação.')
  })
})

describe('runSalesApprove', () => {
  test('extracts the company name and approves that lead', async () => {
    mockFindPendingByCompany.mockResolvedValue({ id: 'lead-1', company_name: 'Fixers Group' })
    mockApprove.mockResolvedValue('APPROVED')

    const result = await runSalesApprove('Jarvis, aprova o email de Fixers Group', 'pt')

    expect(mockFindPendingByCompany).toHaveBeenCalledWith('Fixers Group')
    expect(mockApprove).toHaveBeenCalledWith('lead-1')
    expect(result.text).toContain('Fixers Group')
  })

  test('propagates a resolution error (e.g. no matching lead) instead of swallowing it', async () => {
    mockFindPendingByCompany.mockRejectedValue(new Error('No pending lead matches "Acme"'))
    await expect(runSalesApprove('aprova o email de Acme', 'pt')).rejects.toThrow('No pending lead matches')
  })
})

describe('runSalesReject', () => {
  test('extracts the company name and rejects that lead', async () => {
    mockFindPendingByCompany.mockResolvedValue({ id: 'lead-2', company_name: 'BigCorp NV' })
    mockReject.mockResolvedValue('REJECTED')

    const result = await runSalesReject('Jarvis, rejeita o lead de BigCorp NV', 'pt')

    expect(mockFindPendingByCompany).toHaveBeenCalledWith('BigCorp NV')
    expect(mockReject).toHaveBeenCalledWith('lead-2')
    expect(result.text).toContain('BigCorp NV')
  })
})

describe('runSalesEdit', () => {
  test('extracts both the company name and the instruction after the colon', async () => {
    mockFindPendingByCompany.mockResolvedValue({ id: 'lead-3', company_name: 'Pastiche Events' })
    mockEdit.mockResolvedValue('PENDING')

    const result = await runSalesEdit('Jarvis, edita o email de Pastiche Events: encurta para metade', 'pt')

    expect(mockFindPendingByCompany).toHaveBeenCalledWith('Pastiche Events')
    expect(mockEdit).toHaveBeenCalledWith('lead-3', 'encurta para metade')
    expect(result.text).toContain('Pastiche Events')
  })

  test('a bare "edita: [instrução]" with no company name resolves via the single-pending lead', async () => {
    mockFindPendingByCompany.mockResolvedValue({ id: 'lead-4', company_name: 'Only One BV' })
    mockEdit.mockResolvedValue('PENDING')

    await runSalesEdit('Jarvis, edita: torna mais directo', 'pt')

    expect(mockFindPendingByCompany).toHaveBeenCalledWith(null)
    expect(mockEdit).toHaveBeenCalledWith('lead-4', 'torna mais directo')
  })
})
