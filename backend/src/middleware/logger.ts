import type { Request, Response, NextFunction } from 'express'
import { trackRequest } from '../services/security-monitor'

// Loopback exemption (Bloco 4, security review): the app never sets Express's `trust proxy`
// (confirmed by grep — it's off), so req.ip already equals req.socket.remoteAddress today. This
// checks the raw socket address specifically anyway, and independently refuses the exemption
// whenever X-Forwarded-For/Forwarded is present, so the exemption stays correct even if a proxy
// or tunnel is ever put in front of this backend later (`trust proxy` turned on, or not) — see
// CLAUDE.md's note to revisit this if that ever happens.
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function isSafeLoopback(req: Request): boolean {
  const socketAddr = req.socket?.remoteAddress
  if (!socketAddr || !LOOPBACK_ADDRESSES.has(socketAddr)) return false
  if (req.headers['x-forwarded-for'] || req.headers['forwarded']) return false
  return true
}

export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now()
  res.on('finish', () => {
    const ms = Date.now() - start
    const ts = new Date().toISOString().slice(0, 19).replace('T', ' ')
    const level = res.statusCode >= 500 ? 'ERR' : res.statusCode >= 400 ? 'WARN' : 'INFO'
    console.log(`[${ts}] [${level}] ${req.method} ${req.path} → ${res.statusCode} (${ms}ms)`)
    trackRequest(req.ip ?? req.socket?.remoteAddress ?? 'unknown', res.statusCode, req.path, isSafeLoopback(req))
  })
  next()
}
