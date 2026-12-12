import './env'
import express from 'express'
import { createServer } from 'http'
import cors from 'cors'
import voiceRouter, { setSessionId } from './routes/voice'
import chatRouter from './routes/chat'
import studioRouter from './routes/studio'
import sessionsRouter from './routes/sessions'
import pipelineRouter from './routes/pipeline'
import usageRouter from './routes/usage'
import modelsRouter from './routes/models'
import { validateModelConfig } from './services/modelConfig'
import statusRouter from './routes/status'
import salesRouter from './routes/sales'
import { initSocket } from './socket'
import { createSession, loadMemoryContext, setMemoryContext, hasUnsavedInteractions } from './services/memory'
import { markInterruptedRunsOnStartup } from './services/agents/pipeline/runs'
import { triggerAutoSummary } from './services/summarizer'
import { requestLogger } from './middleware/logger'
import { rateLimiter, jwtGuard, ipBlockGuard } from './middleware/security'
import { startMonitor, loadBlocklist, onAlert } from './services/security-monitor'
import { getIo } from './socket'
import { createShutdown } from './shutdown'

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173'
const PORT = Number(process.env.PORT) || 3001

const app = express()
const httpServer = createServer(app)

initSocket(httpServer, FRONTEND_URL)

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || /^http:\/\/localhost(:\d+)?$/.test(origin)) {
      callback(null, true)
    } else {
      callback(null, origin === FRONTEND_URL)
    }
  },
}))
app.use(requestLogger)
app.use(express.json())
app.use('/voice', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '25mb' }))
app.use('/voice', ipBlockGuard)
app.use('/chat', ipBlockGuard)
app.use('/voice', jwtGuard)
app.use('/voice', rateLimiter)
app.use('/chat', jwtGuard)
app.use('/chat', rateLimiter)
app.use('/studio', ipBlockGuard)
app.use('/studio', jwtGuard)
app.use('/studio', rateLimiter)
app.use('/sessions', ipBlockGuard)
app.use('/sessions', jwtGuard)
app.use('/sessions', rateLimiter)
app.use('/pipeline', ipBlockGuard)
app.use('/pipeline', jwtGuard)
app.use('/pipeline', rateLimiter)
app.use('/usage', ipBlockGuard)
app.use('/usage', jwtGuard)
app.use('/usage', rateLimiter)
app.use('/models', ipBlockGuard)
app.use('/models', jwtGuard)
app.use('/models', rateLimiter)
// Only '/sales/*' (leads/approve/reject/edit/stats) is guarded — '/oauth/gmail/*'
// (also served by salesRouter, mounted at '/') is deliberately unauthenticated
// one-time local setup, unaffected by this path-scoped middleware.
app.use('/sales', ipBlockGuard)
app.use('/sales', jwtGuard)
app.use('/sales', rateLimiter)

app.use('/voice', voiceRouter)
app.use('/chat', chatRouter)
app.use('/studio', studioRouter)
app.use('/sessions', sessionsRouter)
app.use('/pipeline', pipelineRouter)
app.use('/usage', usageRouter)
app.use('/models', modelsRouter)
app.use('/health', statusRouter)
app.use('/', salesRouter)

const server = httpServer.listen(PORT, () => {
  validateModelConfig().catch(err => console.error('[Models] startup validation failed:', err instanceof Error ? err.message : err))
  console.log(`[Jarvis] Backend running on http://localhost:${PORT}`)

  if (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
    Promise.all([createSession(), loadMemoryContext()])
      .then(([sessionId, memCtx]) => {
        setSessionId(sessionId)
        setMemoryContext(memCtx)
        currentSessionIdForShutdown = sessionId
        const factCount = memCtx ? memCtx.split('\n').filter(Boolean).length : 0
        console.log(`[Jarvis] Session started: ${sessionId}`)
        console.log(`[Jarvis] Memory loaded: ${factCount} fact(s)`)
      })
      .catch(err => console.error('[Jarvis] Startup error:', err))
  } else {
    console.warn('[Jarvis] Supabase not configured — usage and memory will not be persisted')
  }

  // A run still 'running' from before this process started is orphaned — free its lock.
  markInterruptedRunsOnStartup().catch(err => console.error('[Jarvis] Pipeline runs startup recovery error:', err))

  // Start security monitor
  loadBlocklist().catch(err => console.error('[Jarvis] Blocklist load error:', err))
  onAlert(alert => {
    getIo().emit('security_alert', alert)
  })
  startMonitor()
})

let currentSessionIdForShutdown: string | null = null

const shutdown = createShutdown({
  // Read at signal time: the session id and the unsaved buffer change while the server runs.
  get saveMemory() {
    const sessionId = currentSessionIdForShutdown
    return sessionId && hasUnsavedInteractions() ? () => triggerAutoSummary(sessionId) : null
  },
  closeSockets: () => new Promise<void>(resolve => { getIo().close(() => resolve()) }),
  closeHttp: () => new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  }),
  exit: code => process.exit(code),
  log: message => console.log(message),
})

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
