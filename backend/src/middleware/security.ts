import type { Request, Response, NextFunction } from 'express'
import { createClient } from '@supabase/supabase-js'
import { isBlocked, trackRequest } from '../services/security-monitor'

// ─── JWT guard (Supabase Google Auth) ─────────────────────────────────────────

export async function jwtGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SECRET_KEY

  // Dev/test mode bypass
  if (!supabaseUrl || !serviceKey || process.env.SKIP_JWT === 'true') {
    next()
    return
  }

  const authHeader = req.headers.authorization
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized.' })
    return
  }

  const token = authHeader.slice(7)
  try {
    const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
    const { data, error } = await supabase.auth.getUser(token)

    if (error || !data.user) {
      res.status(401).json({ error: 'Unauthorized.' })
      return
    }

    const allowedEmail = process.env.ALLOWED_EMAIL
    if (allowedEmail && data.user.email !== allowedEmail) {
      res.status(403).json({ error: 'Forbidden.' })
      return
    }

    // Who performed the request, for /pipeline's audit trail (opportunity_actions.actor_email)
    // — read by routes/pipeline, never logged here or anywhere else in this guard.
    res.locals.userEmail = data.user.email ?? null

    next()
  } catch {
    res.status(401).json({ error: 'Unauthorized.' })
  }
}

// ─── IP Block guard ───────────────────────────────────────────────────────────

export function ipBlockGuard(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown'
  if (isBlocked(ip)) {
    res.status(403).json({ error: 'Access denied.' })
    return
  }
  next()
}

// ─── Rate limiter ─────────────────────────────────────────────────────────────

const WINDOW_MS = 60_000
const MAX_REQUESTS = 30

const counts = new Map<string, { n: number; resetAt: number }>()

export function rateLimiter(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown'
  const now = Date.now()
  const entry = counts.get(ip)

  if (!entry || now > entry.resetAt) {
    counts.set(ip, { n: 1, resetAt: now + WINDOW_MS })
    return next()
  }

  if (entry.n >= MAX_REQUESTS) {
    res.status(429).json({ error: 'Rate limit exceeded. Try again in a minute.' })
    return
  }

  entry.n++
  next()
}

// ─── Prompt-injection + dangerous-command guard ───────────────────────────────

const BLOCKED: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bignore\s+(all\s+)?(previous|prior|your)\s+(system\s+)?instructions?\b/i, reason: 'prompt injection' },
  { pattern: /\bforget\s+(all\s+)?previous\s+instructions?\b/i,                          reason: 'prompt injection' },
  { pattern: /\beschece\s+tudo\b/i,                                                       reason: 'prompt injection (pt)' },
  { pattern: /\bnovo\s+sistema\s+prompt\b/i,                                              reason: 'system prompt override' },
  { pattern: /\breveal\s+(the\s+)?system\s+prompt\b/i,                                   reason: 'system prompt extraction' },
  { pattern: /\byou\s+are\s+now\s+(?!jarvis\b)/i,                                        reason: 'persona override' },
  { pattern: /\bdrop\s+table\b/i,                                                         reason: 'SQL injection' },
  { pattern: /\bdelete\s+from\s+\w+\s*(?:;|where\s+1\s*=\s*1)/i,                        reason: 'destructive SQL' },
  { pattern: /\bcat\b.*\.env\b/i,                                                          reason: 'env file read' },
  { pattern: /\bread\b.*\.env\b/i,                                                         reason: 'env file read' },
]

export function checkBlockedText(text: string): string | null {
  for (const { pattern, reason } of BLOCKED) {
    if (pattern.test(text)) return reason
  }
  return null
}
