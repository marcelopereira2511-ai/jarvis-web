import { createClient } from '@supabase/supabase-js'
import { synthesize } from './tts'

// ─── Types ────────────────────────────────────────────────────────────────────

export type AlertType = 'suspicious' | 'attack' | 'brute_force' | 'scan' | 'auto_ban'

export interface SecurityAlertPayload {
  type: AlertType
  ip: string
  details: string
  action_taken: string | null
  requires_confirmation: boolean
  suggested_action: string
  audio_b64?: string
  timestamp: string
}

// ─── Internal state ────────────────────────────────────────────────────────────

interface RequestEntry {
  timestamp: number
  statusCode: number
  path: string
  /** True only for a request whose direct TCP peer is loopback (127.0.0.1/::1/
   *  ::ffff:127.0.0.1) AND carries no X-Forwarded-For/Forwarded header — see
   *  middleware/logger.ts's isSafeLoopback(). A proxy or tunnel relaying a remote
   *  client through localhost fails the header check and is never exempt. */
  safeLoopback: boolean
}

interface BlockEntry {
  reason: string
  expiresAt: Date | null
  blockedBy: string
}

// ip → list of recent requests (rolling 60s window)
const requestMap = new Map<string, RequestEntry[]>()

// ip → block info
const blockMap = new Map<string, BlockEntry>()

// ip → last alert timestamp (to avoid re-alerting within 5 min)
const lastAlertMap = new Map<string, number>()

// registered alert callbacks
const alertCallbacks: Array<(alert: SecurityAlertPayload) => void> = []

// ─── Public registration ───────────────────────────────────────────────────────

export function onAlert(cb: (alert: SecurityAlertPayload) => void): void {
  alertCallbacks.push(cb)
}

// ─── Request tracking ──────────────────────────────────────────────────────────

export function trackRequest(ip: string, statusCode: number, path: string, safeLoopback = false): void {
  const now = Date.now()
  const entry: RequestEntry = { timestamp: now, statusCode, path, safeLoopback }

  const existing = requestMap.get(ip) ?? []
  // Prune entries older than 60s and append new one (immutable pattern)
  const pruned = existing.filter(r => now - r.timestamp < 60_000)
  requestMap.set(ip, [...pruned, entry])
}

// ─── Blocklist ─────────────────────────────────────────────────────────────────

export function isBlocked(ip: string): boolean {
  const entry = blockMap.get(ip)
  if (!entry) return false
  if (entry.expiresAt && entry.expiresAt <= new Date()) {
    blockMap.delete(ip)
    return false
  }
  return true
}

export async function blockIp(
  ip: string,
  expiresAt: Date | null,
  reason: string,
  blockedBy: string
): Promise<void> {
  blockMap.set(ip, { reason, expiresAt, blockedBy })

  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) return

  try {
    const supabase = createClient(url, key, { auth: { persistSession: false } })
    await supabase.from('ip_blocklist').upsert({
      ip_address: ip,
      reason,
      blocked_at: new Date().toISOString(),
      expires_at: expiresAt?.toISOString() ?? null,
      blocked_by: blockedBy,
    }, { onConflict: 'ip_address' })
  } catch (err) {
    console.error('[SecurityMonitor] Failed to persist block to Supabase:', err)
  }
}

export async function unblockIp(ip: string): Promise<void> {
  blockMap.delete(ip)

  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) return

  try {
    const supabase = createClient(url, key, { auth: { persistSession: false } })
    await supabase.from('ip_blocklist').delete().eq('ip_address', ip)
  } catch (err) {
    console.error('[SecurityMonitor] Failed to remove block from Supabase:', err)
  }
}

export async function loadBlocklist(): Promise<void> {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) return

  try {
    const supabase = createClient(url, key, { auth: { persistSession: false } })
    const { data, error } = await supabase
      .from('ip_blocklist')
      .select('ip_address, reason, expires_at, blocked_by')

    if (error) {
      // Table may not exist yet — silently continue
      return
    }

    const now = new Date()
    for (const row of data ?? []) {
      const expiresAt = row.expires_at ? new Date(row.expires_at as string) : null
      if (expiresAt && expiresAt <= now) continue // already expired
      blockMap.set(row.ip_address as string, {
        reason: (row.reason as string) ?? 'unknown',
        expiresAt,
        blockedBy: (row.blocked_by as string) ?? 'auto',
      })
    }
  } catch (err) {
    console.error('[SecurityMonitor] Failed to load blocklist from Supabase:', err)
  }
}

// ─── Supabase event logging ────────────────────────────────────────────────────

async function logSecurityEvent(alert: SecurityAlertPayload): Promise<void> {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) return

  try {
    const supabase = createClient(url, key, { auth: { persistSession: false } })
    await supabase.from('jarvis_memory').insert({
      category: 'security_event',
      key: `${alert.type}_${alert.ip}_${alert.timestamp}`,
      value: JSON.stringify({
        type: alert.type,
        ip: alert.ip,
        details: alert.details,
        action_taken: alert.action_taken,
        suggested_action: alert.suggested_action,
        timestamp: alert.timestamp,
      }),
      source: 'security_monitor',
    })
  } catch {
    // Non-critical
  }
}

// ─── Alert dispatch ────────────────────────────────────────────────────────────

async function dispatchAlert(
  type: AlertType,
  ip: string,
  details: string,
  actionTaken: string | null,
  requiresConfirmation: boolean,
  suggestedAction: string,
  voiceText: string
): Promise<void> {
  const now = Date.now()

  // De-duplicate: don't re-alert for same IP within 5 minutes
  const lastAlert = lastAlertMap.get(ip)
  if (lastAlert && now - lastAlert < 5 * 60_000) return
  lastAlertMap.set(ip, now)

  const timestamp = new Date().toISOString()

  let audio_b64: string | undefined
  try {
    const buffer = await synthesize(voiceText, { taskType: 'tts_security_alert' })
    audio_b64 = buffer.toString('base64')
  } catch {
    // TTS failure is non-critical
  }

  const alert: SecurityAlertPayload = {
    type,
    ip,
    details,
    action_taken: actionTaken,
    requires_confirmation: requiresConfirmation,
    suggested_action: suggestedAction,
    audio_b64,
    timestamp,
  }

  for (const cb of alertCallbacks) {
    try {
      cb(alert)
    } catch {
      // Callback failures are non-critical
    }
  }

  logSecurityEvent(alert).catch(() => { /* non-critical */ })
}

// ─── Analysis loop ─────────────────────────────────────────────────────────────

async function analyzeRequests(): Promise<void> {
  const now = Date.now()
  const windowMs = 60_000

  for (const [ip, entries] of requestMap.entries()) {
    const recent = entries.filter(r => now - r.timestamp < windowMs)
    if (recent.length === 0) {
      requestMap.delete(ip)
      continue
    }
    requestMap.set(ip, recent)

    const count = recent.length
    const authFailures = recent.filter(r => r.statusCode === 401 || r.statusCode === 403).length
    const unknownRouteCount = recent.filter(r => r.statusCode === 404).length

    // ── auto_ban: >100 req/min ────────────────────────────────────────────────
    // Loopback exemption (Bloco 4, approved in chat): a local dashboard/voice command polling
    // its own backend must never lock itself out. Exempt ONLY from the block itself — every
    // entry in this window must be safeLoopback (one non-loopback or forwarded-header request
    // in the last 60s revokes the exemption for the whole window). Falls through (no `continue`)
    // to the brute_force/scan/suspicious checks below, so a genuinely high-volume local burst
    // still surfaces as a 'suspicious' alert (and still calls TTS) — only the 1h block is skipped.
    if (count > 100) {
      const allSafeLoopback = recent.every(r => r.safeLoopback)
      if (!allSafeLoopback) {
        const expiresAt = new Date(now + 3_600_000) // 1 hour
        await blockIp(ip, expiresAt, 'auto_ban: >100 req/min', 'auto')
        await dispatchAlert(
          'auto_ban',
          ip,
          `${count} requests in the last minute`,
          'IP blocked for 1 hour',
          false,
          'IP has been automatically blocked for 1 hour',
          `Alerta. Possível ataque em curso. IP ${ip} bloqueado temporariamente por 1 hora.`
        )
        continue
      }
      console.warn(`[SecurityMonitor] Skipped auto-ban for loopback IP ${ip} (${count} req/min) — falling through to the suspicious-activity alert instead.`)
    }

    // ── brute_force: >10 auth failures ───────────────────────────────────────
    if (authFailures > 10) {
      await dispatchAlert(
        'brute_force',
        ip,
        `${authFailures} authentication failures in the last minute`,
        null,
        true,
        'Block this IP to prevent further brute force attempts',
        `Tentativas repetidas de acesso não autorizado detectadas. IP ${ip}. Aguardo instrução.`
      )
      continue
    }

    // ── scan: unknown route accessed >5x ─────────────────────────────────────
    if (unknownRouteCount > 5) {
      await dispatchAlert(
        'scan',
        ip,
        `${unknownRouteCount} requests to unknown routes in the last minute`,
        null,
        true,
        'Consider blocking this IP to stop route scanning',
        `Senhor, possível scan detectado. IP ${ip}. Aguardo instrução.`
      )
      continue
    }

    // ── suspicious: >30 req/min ───────────────────────────────────────────────
    if (count > 30) {
      await dispatchAlert(
        'suspicious',
        ip,
        `${count} requests in the last minute`,
        null,
        true,
        'Monitor or block this IP',
        `Senhor, actividade suspeita detectada. IP ${ip} com ${count} requests no último minuto. Quer que bloqueie?`
      )
    }
  }
}

// ─── Monitor start ─────────────────────────────────────────────────────────────

export function startMonitor(): void {
  // unref: the monitor alone must never keep the process alive after a shutdown.
  setInterval(() => {
    analyzeRequests().catch(err => console.error('[SecurityMonitor] Analysis error:', err))
  }, 60_000).unref()
}

// ─── Security report ──────────────────────────────────────────────────────────

export function getSecurityReport(): string {
  const blockedCount = blockMap.size
  const trackedIps = requestMap.size

  if (blockedCount === 0 && trackedIps === 0) {
    return 'No security threats detected. All systems nominal.'
  }

  const blockedList = Array.from(blockMap.entries())
    .map(([ip, entry]) => {
      const expiry = entry.expiresAt
        ? `expires ${entry.expiresAt.toISOString()}`
        : 'permanent'
      return `${ip} (${entry.reason}, ${expiry})`
    })
    .join('; ')

  return [
    `Security report: ${trackedIps} IP(s) being monitored.`,
    blockedCount > 0
      ? `${blockedCount} IP(s) currently blocked: ${blockedList}.`
      : 'No IPs currently blocked.',
  ].join(' ')
}
