import type { ToolUsage } from '../types'

const CYAN = '#00D4FF'
const ORANGE = '#FF8C00'
const RED = '#FF3366'
const DIM = 'var(--text-secondary)'
const WARN_USED_RATIO = 0.8
const CRITICAL_USED_RATIO = 0.95

const REASON_LABEL: Record<NonNullable<ToolUsage['reason']>, string> = {
  missing_key: 'no key',
  rate_limited: 'rate limited',
  auth_error: 'key rejected',
  unexpected_response: 'unexpected response',
  error: 'error',
}

const DETAIL_LABEL: Record<NonNullable<ToolUsage['detail']>, string> = {
  key_rejected: 'key rejected',
  no_permission: 'no permission',
  network: 'network',
  unknown: 'unknown',
}

/** "key rejected · 401 · unauthenticated": the cause, then the HTTP status and the provider's error code when known. */
export function unavailableLabel(tool: Pick<ToolUsage, 'reason' | 'detail' | 'http_status' | 'error_code'>): string {
  if (!tool.reason) return 'unavailable'
  const cause = tool.detail ? DETAIL_LABEL[tool.detail] : REASON_LABEL[tool.reason]
  const extras = [tool.http_status != null ? String(tool.http_status) : null, tool.error_code ?? null].filter(Boolean)
  return `unavailable (${[cause, ...extras].join(' · ')})`
}

function fmt(value: number, unit: ToolUsage['unit']): string {
  if (unit === 'usd') return `$${value.toFixed(2)}`
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

function barColor(usedRatio: number): string {
  if (usedRatio > CRITICAL_USED_RATIO) return RED
  if (usedRatio > WARN_USED_RATIO) return ORANGE
  return CYAN
}

/** `fill` is what the bar shows; `usedRatio` (share of the maximum consumed) sets the colour. */
function Bar({ fill, usedRatio }: { fill: number; usedRatio: number }) {
  const clamped = Math.max(0, Math.min(1, fill))
  return (
    <div style={{ height: 4, background: 'rgba(255,255,255,0.06)', marginTop: '0.2rem' }}>
      <div style={{ width: `${clamped * 100}%`, height: '100%', background: barColor(usedRatio), transition: 'width 0.4s' }} />
    </div>
  )
}

function ToolRow({ tool }: { tool: ToolUsage }) {
  if (tool.status === 'info') {
    return <div style={{ fontSize: 'var(--fs-xs)', color: DIM, lineHeight: 1.4, marginBottom: '0.45rem' }}>{tool.note}</div>
  }

  let value: string
  let bar: { fill: number; usedRatio: number } | null = null
  if (tool.status === 'unavailable') {
    value = unavailableLabel(tool)
  } else if (tool.used !== null && tool.limit !== null) {
    value = `${fmt(tool.used, tool.unit)} / ${fmt(tool.limit, tool.unit)}`
    bar = tool.limit > 0 ? { fill: tool.used / tool.limit, usedRatio: tool.used / tool.limit } : null
  } else if (tool.used !== null) {
    // OpenAI has no readable limit at all, so "no limit" would be misleading there.
    value = tool.id === 'openai' ? fmt(tool.used, tool.unit) : `${fmt(tool.used, tool.unit)} (no limit)`
  } else if (tool.remaining !== null && tool.limit !== null) {
    value = `balance ${fmt(tool.remaining, tool.unit)} / ${fmt(tool.limit, tool.unit)}`
    bar = tool.limit > 0 ? { fill: tool.remaining / tool.limit, usedRatio: 1 - tool.remaining / tool.limit } : null
  } else if (tool.remaining !== null) {
    value = `balance ${fmt(tool.remaining, tool.unit)}`
  } else {
    value = 'unavailable'
  }

  const extra = [
    tool.period,
    tool.status === 'ok' ? tool.reset_label : null,
    tool.used !== null && tool.remaining !== null ? `remaining ${fmt(tool.remaining, tool.unit)}` : null,
    tool.account_balance !== null ? `account balance ${fmt(tool.account_balance, tool.unit)}` : null,
    tool.note,
  ].filter(Boolean).join(' · ')

  return (
    <div style={{ marginBottom: '0.45rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.4rem' }}>
        <span style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.07em', color: 'var(--text-cyan-secondary)' }}>{tool.label}</span>
        <span style={{ fontSize: 'var(--fs-xs)', color: tool.status === 'unavailable' ? DIM : '#A0E8FF', textAlign: 'right' }}>{value}</span>
      </div>
      {bar && <Bar fill={bar.fill} usedRatio={bar.usedRatio} />}
      {extra && <div style={{ fontSize: 'var(--fs-xs)', color: DIM, marginTop: '0.15rem' }}>{extra}</div>}
    </div>
  )
}

interface ToolUsagePanelProps {
  usage: { tools: ToolUsage[] | null; error: string | null; loading: boolean; refresh: () => void }
}

export function ToolUsagePanel({ usage }: ToolUsagePanelProps) {
  const { tools, error, loading, refresh } = usage

  return (
    <div style={{ marginTop: '0.6rem', borderTop: '1px solid rgba(0,212,255,0.08)', paddingTop: '0.45rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-cyan-secondary)', letterSpacing: '0.12em' }}>TOOLS</span>
        <button
          type="button"
          className="hud-menu-item"
          onClick={refresh}
          disabled={loading}
          aria-label="Refresh tool usage"
          style={{
            background: 'transparent', border: '1px solid rgba(0,212,255,0.25)', color: '#A0E8FF',
            fontSize: 'var(--fs-xs)', letterSpacing: '0.1em', padding: '0.1rem 0.4rem',
            cursor: loading ? 'default' : 'pointer', fontFamily: 'inherit', opacity: loading ? 0.55 : 1,
          }}
        >
          {loading ? '…' : 'REFRESH'}
        </button>
      </div>
      {error && !tools && <div style={{ fontSize: 'var(--fs-xs)', color: DIM }}>unavailable</div>}
      {tools?.map(tool => <ToolRow key={tool.id} tool={tool} />)}
    </div>
  )
}
