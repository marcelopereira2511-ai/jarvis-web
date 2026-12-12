jest.mock('../../src/middleware/security', () => ({
  checkBlockedText: jest.fn().mockReturnValue(null),
  rateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  jwtGuard: (_req: unknown, _res: unknown, next: () => void) => next(),
}))

jest.mock('../../src/services/orchestrator', () => ({
  orchestrate: jest.fn().mockResolvedValue({
    text: 'Test response from Jarvis.',
    model: 'anthropic/claude-sonnet-4-6',
    executor: 'claude_sonnet_self',
    routing: {
      intent: 'chat_simple',
      executor: 'claude_sonnet_self',
      requiresReview: false,
      confidence: 'high',
      reasoning: 'test',
    },
    inputTokens: 100,
    outputTokens: 50,
    durationMs: 500,
  }),
}))

jest.mock('../../src/socket', () => ({
  getIo: () => ({ emit: jest.fn() }),
}))

jest.mock('../../src/services/memory', () => ({
  logUsage: jest.fn().mockResolvedValue(undefined),
  touchSession: jest.fn().mockResolvedValue(undefined),
  estimateCost: jest.fn().mockReturnValue(0.001),
  getMemoryContext: jest.fn().mockReturnValue(''),
  recordInteraction: jest.fn().mockReturnValue(1),
  shouldAutoSummarize: jest.fn().mockReturnValue(false),
}))

jest.mock('../../src/routes/voice', () => ({
  getSessionId: jest.fn().mockReturnValue('test-session-id'),
}))

jest.mock('../../src/services/summarizer', () => ({
  triggerAutoSummary: jest.fn().mockResolvedValue(undefined),
}))

import request from 'supertest'
import express from 'express'
import chatRouter from '../../src/routes/chat'

const app = express()
app.use(express.json())
app.use('/chat', chatRouter)

// This file is consistently slow (real supertest HTTP round-trips through a
// real express app) and, under full-suite CPU contention across all worker
// processes, individual tests can occasionally exceed Jest's 5000ms default
// and fail with a timeout rather than a real assertion failure. Raised well
// above what any of these tests need in isolation (~a few hundred ms each).
jest.setTimeout(30000)

// Regression fix: mock call history (e.g. orchestrate.mock.calls) was leaking
// across tests within this describe block — a later test asserting on
// toHaveBeenCalledWith saw calls from every earlier test too, not just its
// own. clearAllMocks() resets call history but not the mockResolvedValue/
// mockReturnValue implementations set above, so the mocks stay usable.
beforeEach(() => {
  jest.clearAllMocks()
})

describe('POST /chat', () => {
  test('returns 400 when text is missing', async () => {
    const res = await request(app).post('/chat').send({})
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('No text provided')
  })

  test('returns 400 when text is empty string', async () => {
    const res = await request(app).post('/chat').send({ text: '   ' })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('No text provided')
  })

  test('returns response with expected fields', async () => {
    const res = await request(app)
      .post('/chat')
      .send({ text: 'Hello Jarvis', language: 'en' })
    expect(res.status).toBe(200)
    expect(res.body.response).toBe('Test response from Jarvis.')
    expect(res.body.model).toBe('anthropic/claude-sonnet-4-6')
    expect(res.body.executor).toBe('claude_sonnet_self')
    expect(typeof res.body.cost_usd).toBe('number')
    expect(typeof res.body.duration_ms).toBe('number')
  })

  test('defaults language to pt when not provided', async () => {
    const { orchestrate } = require('../../src/services/orchestrator')
    await request(app).post('/chat').send({ text: 'Olá' })
    // 5 args: text, language, memory context, attachments, forcedExecutor — the
    // last two are undefined here since this request sends neither.
    expect(orchestrate).toHaveBeenCalledWith('Olá', 'pt', expect.any(String), undefined, undefined)
  })
})

describe('POST /chat — usage without a session', () => {
  test('still records the usage row (session_id null) but skips session-only work', async () => {
    const voice = jest.requireMock('../../src/routes/voice') as { getSessionId: jest.Mock }
    const memory = jest.requireMock('../../src/services/memory') as { logUsage: jest.Mock; touchSession: jest.Mock; recordInteraction: jest.Mock }
    voice.getSessionId.mockReturnValueOnce(null)
    memory.logUsage.mockClear()
    memory.touchSession.mockClear()
    memory.recordInteraction.mockClear()

    const res = await request(app).post('/chat').send({ text: 'hello', language: 'en' })

    expect(res.status).toBe(200)
    expect(memory.logUsage).toHaveBeenCalledWith(expect.objectContaining({ sessionId: null, model: 'anthropic/claude-sonnet-4-6', taskType: 'chat_simple' }))
    expect(memory.touchSession).not.toHaveBeenCalled()
    expect(memory.recordInteraction).not.toHaveBeenCalled()
  })
})

describe('POST /chat — UI model selector', () => {
  const orchestrateMock = () => (jest.requireMock('../../src/services/orchestrator') as { orchestrate: jest.Mock }).orchestrate

  test('a well-formed forcedModel is passed as the 5th argument', async () => {
    orchestrateMock().mockClear()
    await request(app).post('/chat').send({ text: 'hi', language: 'en', forcedModel: { provider: 'openai', model_id: 'gpt-6-sol' } })
    expect(orchestrateMock()).toHaveBeenCalledWith('hi', 'en', expect.any(String), undefined, { provider: 'openai', model_id: 'gpt-6-sol' })
  })

  test('with an MCP active the MCP wins and the model choice is ignored', async () => {
    orchestrateMock().mockClear()
    await request(app).post('/chat').send({ text: 'hi', language: 'en', forcedExecutor: 'mcp_github', forcedModel: { provider: 'openai', model_id: 'gpt-6-sol' } })
    expect(orchestrateMock()).toHaveBeenCalledWith('hi', 'en', expect.any(String), undefined, 'mcp_github')
  })

  test.each([
    ['an unknown provider', { provider: 'anthropic-direct', model_id: 'claude' }],
    ['a malformed id', { provider: 'openai', model_id: 'gpt 6; drop' }],
    ['a non-string id', { provider: 'openai', model_id: 42 }],
  ])('%s is ignored (AUTO)', async (_label, forcedModel) => {
    orchestrateMock().mockClear()
    await request(app).post('/chat').send({ text: 'hi', language: 'en', forcedModel })
    expect(orchestrateMock()).toHaveBeenCalledWith('hi', 'en', expect.any(String), undefined, undefined)
  })
})
