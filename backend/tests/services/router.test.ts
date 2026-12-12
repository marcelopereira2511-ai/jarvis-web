// Mock OpenAI to simulate API failure so we test the fallback path
jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: {
      completions: {
        create: jest.fn().mockRejectedValue(new Error('Network error')),
      },
    },
  }))
})

import { classifyIntent, detectExplicitExecutor } from '../../src/services/router'

describe('classifyIntent — fallback on API error', () => {
  test('returns claude_sonnet_self with low confidence when OpenAI fails', async () => {
    const decision = await classifyIntent('What is the weather today?', 'en')
    expect(decision.executor).toBe('claude_sonnet_self')
    expect(decision.intent).toBe('reasoning_complex')
    expect(decision.confidence).toBe('low')
    expect(decision.requiresReview).toBe(false)
  })

  test('fallback reasoning mentions classifier error', async () => {
    const decision = await classifyIntent('Escreve um script Python', 'pt')
    expect(decision.reasoning).toMatch(/error|fallback/i)
  })
})

describe('detectExplicitExecutor — sales pipeline (Sessão A6)', () => {
  test('"corre o pipeline" → sales_pipeline', () => {
    expect(detectExplicitExecutor('Jarvis, corre o pipeline')).toBe('sales_pipeline')
  })

  test('"prospeção" → sales_pipeline', () => {
    expect(detectExplicitExecutor('Jarvis, inicia a prospeção')).toBe('sales_pipeline')
  })

  test('"leads de hoje" → sales_list', () => {
    expect(detectExplicitExecutor('Jarvis, quais são os leads de hoje?')).toBe('sales_list')
  })

  test('"mostra leads" → sales_list', () => {
    expect(detectExplicitExecutor('Jarvis, mostra leads')).toBe('sales_list')
  })

  test('"aprova o email de [empresa]" → sales_approve', () => {
    expect(detectExplicitExecutor('Jarvis, aprova o email de Fixers Group')).toBe('sales_approve')
  })

  test('"rejeita o lead de [empresa]" → sales_reject', () => {
    expect(detectExplicitExecutor('Jarvis, rejeita o lead de BigCorp NV')).toBe('sales_reject')
  })

  test('"edita o email de [empresa]" → sales_edit', () => {
    expect(detectExplicitExecutor('Jarvis, edita o email de Pastiche Events: encurta')).toBe('sales_edit')
  })

  test('bare "edita: [instrução]" → sales_edit', () => {
    expect(detectExplicitExecutor('Jarvis, edita: torna mais directo')).toBe('sales_edit')
  })

  test('unrelated text still returns null', () => {
    expect(detectExplicitExecutor('Qual é a capital de Portugal?')).toBeNull()
  })
})

describe('detectExplicitExecutor — unified Lead Pipeline (Bloco 2)', () => {
  test('"corre o pipeline inbound" → pipeline_run_inbound, NOT sales_pipeline', () => {
    expect(detectExplicitExecutor('Jarvis, corre o pipeline inbound para Software Development')).toBe('pipeline_run_inbound')
  })

  test('"run the inbound pipeline" → pipeline_run_inbound', () => {
    expect(detectExplicitExecutor('Jarvis, run the inbound pipeline for Customer Service')).toBe('pipeline_run_inbound')
  })

  test('the plain outbound phrase is unaffected — "corre o pipeline" still → sales_pipeline', () => {
    expect(detectExplicitExecutor('Jarvis, corre o pipeline')).toBe('sales_pipeline')
  })

  test('"cancela o pipeline" → pipeline_cancel', () => {
    expect(detectExplicitExecutor('Jarvis, cancela o pipeline')).toBe('pipeline_cancel')
  })

  test('"cancela o pipeline inbound" → pipeline_cancel (checked before the inbound-run rule)', () => {
    expect(detectExplicitExecutor('Jarvis, cancela o pipeline inbound')).toBe('pipeline_cancel')
  })

  test('"cancel the pipeline" / "stop the pipeline" → pipeline_cancel', () => {
    expect(detectExplicitExecutor('Jarvis, cancel the pipeline')).toBe('pipeline_cancel')
    expect(detectExplicitExecutor('Jarvis, stop the pipeline')).toBe('pipeline_cancel')
  })

  test('"pára o pipeline" → pipeline_cancel', () => {
    expect(detectExplicitExecutor('Jarvis, pára o pipeline')).toBe('pipeline_cancel')
  })

  test('"marca a candidatura de [empresa] como submetida" → pipeline_mark_submitted', () => {
    expect(detectExplicitExecutor('Jarvis, marca a candidatura de Acme como submetida')).toBe('pipeline_mark_submitted')
  })

  test('"mark [company]\'s application as submitted" → pipeline_mark_submitted', () => {
    expect(detectExplicitExecutor("Jarvis, mark Acme's application as submitted")).toBe('pipeline_mark_submitted')
  })

  test('bare "marca a candidatura como submetida" (no company) still → pipeline_mark_submitted', () => {
    expect(detectExplicitExecutor('Jarvis, marca a candidatura como submetida')).toBe('pipeline_mark_submitted')
  })
})
