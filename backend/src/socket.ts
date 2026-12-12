import { existsSync } from 'fs'
import { createClient } from '@supabase/supabase-js'
import { Server } from 'socket.io'
import type { Server as HttpServer } from 'http'
import { loadTotalStats } from './services/memory'
import { blockIp, unblockIp } from './services/security-monitor'

let io: Server

async function pingGithub(): Promise<boolean> {
  const token = process.env.GITHUB_TOKEN_JARVIS ?? process.env.GITHUB_TOKEN_BETAGENT
  if (!token) return false
  try {
    const res = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'jarvis-web' },
      signal: AbortSignal.timeout(3000),
    })
    return res.ok
  } catch {
    return false
  }
}

async function pingSupabase(): Promise<boolean> {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) return false
  try {
    const { error } = await createClient(url, key)
      .from('jarvis_sessions')
      .select('id')
      .limit(1)
    return !error
  } catch {
    return false
  }
}

async function pingN8n(): Promise<boolean> {
  const key = process.env.N8N_API_KEY
  const host = process.env.N8N_HOST ?? 'http://localhost:5678'
  if (!key) return false
  try {
    const res = await fetch(`${host}/api/v1/workflows?limit=1`, {
      headers: { 'X-N8N-API-KEY': key },
      signal: AbortSignal.timeout(2000),
    })
    return res.ok
  } catch {
    return false
  }
}

async function getMcpStatus(): Promise<Record<string, boolean>> {
  const vaultPath = process.env.OBSIDIAN_VAULT_PATH
  const [n8nOnline, githubOnline, supabaseOnline] = await Promise.all([
    pingN8n(),
    pingGithub(),
    pingSupabase(),
  ])
  return {
    obsidian: !!(vaultPath && existsSync(vaultPath)),
    n8n:      n8nOnline,
    github:   githubOnline,
    supabase: supabaseOnline,
    manus:    !!(process.env.MANUS_API_KEY),
    openai:   !!(process.env.OPENAI_API_KEY),
  }
}

export function initSocket(httpServer: HttpServer, frontendUrl: string): Server {
  io = new Server(httpServer, {
    cors: {
      origin: frontendUrl,
      methods: ['GET', 'POST']
    }
  })

  io.on('connection', (socket) => {
    console.log(`[Jarvis] Client connected: ${socket.id}`)

    socket.emit('jarvis_ready', {
      message: 'Jarvis online. All systems nominal.',
      timestamp: new Date().toISOString()
    })

    getMcpStatus().then(status => socket.emit('mcp_status', status))

    // Send all-time totals from DB so the frontend can show persistent stats
    if (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) {
      loadTotalStats()
        .then(stats => {
          // Numbers only: lets a stale HUD figure be compared with what the server actually sent.
          console.log(`[Jarvis] total_stats -> ${socket.id}: ${stats.totalRequests} requests, ${stats.totalCost.toFixed(4)}`)
          socket.emit('total_stats', stats)
        })
        .catch(err => console.error('[Jarvis] Failed to load total stats:', err))
    }

    socket.on('block_ip', async (data: { ip: string; hours: number | null; reason: string }) => {
      const expiresAt = data.hours ? new Date(Date.now() + data.hours * 3_600_000) : null
      await blockIp(data.ip, expiresAt, data.reason ?? 'manual block', 'user')
      io.emit('ip_blocked', { ip: data.ip, expiresAt: expiresAt?.toISOString() ?? null })
    })

    socket.on('unblock_ip', async (data: { ip: string }) => {
      await unblockIp(data.ip)
      io.emit('ip_unblocked', { ip: data.ip })
    })

    socket.on('disconnect', () => {
      console.log(`[Jarvis] Client disconnected: ${socket.id}`)
    })
  })

  return io
}

export function getIo(): Server {
  if (!io) throw new Error('Socket.io not initialised — call initSocket first')
  return io
}
