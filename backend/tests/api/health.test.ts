import request from 'supertest'
import express from 'express'
import statusRouter from '../../src/routes/status'

const app = express()
app.use('/health', statusRouter)

describe('GET /health', () => {
  test('returns 200 with status ok', async () => {
    const res = await request(app).get('/health')
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('ok')
    expect(res.body.service).toBe('jarvis-backend')
    expect(typeof res.body.timestamp).toBe('string')
  })

  test('timestamp is a valid ISO date', async () => {
    const res = await request(app).get('/health')
    expect(() => new Date(res.body.timestamp)).not.toThrow()
    expect(new Date(res.body.timestamp).toISOString()).toBe(res.body.timestamp)
  })
})
