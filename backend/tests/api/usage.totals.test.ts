const mockLoadTotalStats = jest.fn()
jest.mock('../../src/services/memory', () => ({ loadTotalStats: mockLoadTotalStats }))
jest.mock('../../src/services/toolUsage', () => ({ getToolUsage: jest.fn() }))
jest.mock('../../src/services/modelNames', () => ({ resolveDisplayNames: jest.fn() }))

import request from 'supertest'
import express from 'express'
import usageRouter from '../../src/routes/usage'

const app = express()
app.use('/usage', usageRouter)

const TOTALS = {
  totalCost: 1.9831,
  totalTokens: 1000,
  totalRequests: 132,
  unpricedRequests: 0,
  estimated: { cost: 0.5, tokens: 10, requests: 3 },
  byModel: { 'anthropic/claude-sonnet-5.5': { cost: 1.9831, tokens: 1000, requests: 132, unpriced: 0 } },
}

beforeEach(() => jest.clearAllMocks())

describe('GET /usage/totals', () => {
  test('returns the ALL-TIME totals exactly as the socket event carries them', async () => {
    mockLoadTotalStats.mockResolvedValue(TOTALS)
    const res = await request(app).get('/usage/totals')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(TOTALS)
    expect(mockLoadTotalStats).toHaveBeenCalledTimes(1)
  })

  test('a failure is a 500 with a generic message, never the error text', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    mockLoadTotalStats.mockRejectedValue(new Error('secret-ish detail'))
    const res = await request(app).get('/usage/totals')
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Usage totals unavailable' })
    errorSpy.mockRestore()
  })
})

describe('index.ts mounts /usage behind jwtGuard', () => {
  test('the guard is registered on the /usage prefix before the router', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const source: string = require('fs').readFileSync(require('path').join(__dirname, '../../src/index.ts'), 'utf8')
    const guard = source.indexOf("app.use('/usage', jwtGuard)")
    const router = source.indexOf("app.use('/usage', usageRouter)")
    expect(guard).toBeGreaterThan(-1)
    expect(router).toBeGreaterThan(guard)
  })
})
