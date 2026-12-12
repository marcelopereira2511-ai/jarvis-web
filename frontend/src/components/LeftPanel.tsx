import type { ReactNode } from 'react'
import type { SessionStats, LifetimeStats, ModelStats } from '../hooks/useSocket'
import type { SystemState, McpStatusEvent, TotalStatsEvent } from '../types'
import { ToolUsagePanel } from './ToolUsagePanel'
import { ManusLogo } from './ManusLogo'
import { useToolUsage } from '../hooks/useToolUsage'
import { useLifetimeTotals } from '../hooks/useLifetimeTotals'
import { reconcileOpenRouter } from '../lib/costTracker'
import { useModelNames, type ModelDisplay } from '../hooks/useModelNames'

interface Props {
  sessionStats: SessionStats
  lifetimeStats: LifetimeStats
  systemState: SystemState
  mcpStatus: McpStatusEvent
  token: string | undefined
  /** Socket-driven refresh signal for the TOOLS section (run finished / tool call done). */
  toolUsageTick: number
  onLifetimeTotals: (data: TotalStatsEvent) => void
}


const MCP_TOOLS: { name: string; color: string; key: keyof McpStatusEvent }[] = [
  { name: 'OBSIDIAN', color: '#9A8BFF', key: 'obsidian' },
  { name: 'N8N',      color: '#FF6B35', key: 'n8n' },
  { name: 'GITHUB',   color: '#E8E8E8', key: 'github' },
  { name: 'SUPABASE', color: '#3ECF8E', key: 'supabase' },
  { name: 'MANUS',    color: '#00D4FF', key: 'manus' },
]

const MODEL_COLOR = '#00D4FF'
const AUDIO_COLOR = '#3ECF8E'
const EXECUTOR_COLOR = '#A0A8FF'

interface BreakdownRow {
  id: string
  label: string
  session: ModelStats | undefined
  lifetime: ModelStats | undefined
}

function hasUsage(stats: ModelStats | undefined): boolean {
  return !!stats && (stats.cost > 0 || stats.tokens > 0 || stats.unpriced > 0)
}

/** One row per real jarvis_usage.model value. Executor names (mcp_*, manus_api, pipeline_*,
 *  composites) go to their own list; rows with 0 tokens and 0 cost are left out entirely. */
function buildBreakdown(
  session: Record<string, ModelStats>,
  lifetime: Record<string, ModelStats>,
  names: Record<string, ModelDisplay>
): { models: BreakdownRow[]; audio: BreakdownRow[]; executors: BreakdownRow[] } {
  const ids = [...new Set([...Object.keys(session), ...Object.keys(lifetime)])]
  const rows = ids
    .filter(id => hasUsage(session[id]) || hasUsage(lifetime[id]))
    .map(id => ({ id, label: names[id]?.name ?? id, session: session[id], lifetime: lifetime[id] }))
    .sort((a, b) => (b.lifetime?.cost ?? 0) - (a.lifetime?.cost ?? 0))
  return {
    models: rows.filter(row => ['openrouter', 'openai'].includes(kindOf(row.id, names))),
    audio: rows.filter(row => kindOf(row.id, names) === 'audio'),
    executors: rows.filter(row => kindOf(row.id, names) === 'executor'),
  }
}

// Same rule as backend modelNames.classifyUsageModel, used until (or if) names don't resolve.
const OPENROUTER_ID = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9._:-]+$/
const OPENAI_BARE_ID = /^(gpt-|chatgpt-|o\d)/
const AUDIO_ID = /^(whisper-|tts-)/

function kindOf(rawId: string, names: Record<string, ModelDisplay>): ModelDisplay['kind'] {
  if (names[rawId]) return names[rawId].kind
  const id = rawId.replace(/\([a-z]+\)$/, '')
  if (OPENROUTER_ID.test(id)) return 'openrouter'
  if (AUDIO_ID.test(id)) return 'audio'
  if (OPENAI_BARE_ID.test(id)) return 'openai'
  return 'executor'
}

function ToolIcon({ name, color, active }: { name: string; color: string; active: boolean }) {
  const opacity = active ? 1 : 0.3
  const size = 36

  if (name === 'OBSIDIAN') {
    return (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={{ opacity }}>
        <path d="M50 5 L85 25 L85 75 L50 95 L15 75 L15 25 Z" fill={`${color}18`} stroke={color} strokeWidth="2" />
        <path d="M50 20 L70 35 L65 60 L50 75 L35 60 L30 35 Z" fill={color} opacity="0.6" />
        <circle cx="50" cy="50" r="8" fill={color} />
      </svg>
    )
  }

  if (name === 'N8N') {
    return (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={{ opacity }}>
        <rect x="8" y="8" width="84" height="84" rx="16" fill={`${color}18`} stroke={color} strokeWidth="2" />
        <circle cx="30" cy="50" r="10" fill={color} />
        <circle cx="70" cy="50" r="10" fill={color} />
        <line x1="40" y1="50" x2="60" y2="50" stroke={color} strokeWidth="4" />
        <circle cx="50" cy="30" r="7" fill={color} opacity="0.7" />
        <line x1="50" y1="37" x2="50" y2="43" stroke={color} strokeWidth="3" />
        <line x1="40" y1="50" x2="50" y2="43" stroke={color} strokeWidth="3" />
        <line x1="60" y1="50" x2="50" y2="43" stroke={color} strokeWidth="3" />
      </svg>
    )
  }

  if (name === 'GITHUB') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill={color} style={{ opacity }}>
        <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/>
      </svg>
    )
  }

  if (name === 'SUPABASE') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ opacity }}>
        <path d="M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C.111 12.957.674 14.25 1.824 14.25h9.579a.596.596 0 0 1 .592.68l-1.065 7.99c-.148 1.016 1.096 1.453 1.71.68l9.264-11.653c.652-.906.089-2.197-1.061-2.197H11.865a.596.596 0 0 1-.592-.68l.627-7.034z" fill={color} />
      </svg>
    )
  }

  if (name === 'MANUS') return <ManusLogo size={size} color={color} opacity={opacity} />

  return <div style={{ width: size, height: size, background: `${color}20`, borderRadius: 4, opacity }} />
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

// Providers bill in USD; shown as-is, never converted with an assumed rate.
function fmtUsd(usd: number, decimals = 4): string {
  return `$${usd.toFixed(decimals)}`
}

function Heartbeat() {
  return (
    <svg width="56" height="14" viewBox="0 0 56 14" style={{ display: 'block' }}>
      <polyline
        points="0,7 8,7 11,2 14,12 17,3 20,10 23,7 56,7"
        fill="none" stroke="#00FF88" strokeWidth="1.5"
        className="heartbeat-line"
      />
    </svg>
  )
}

function CostBarChart({ value }: { value: number }) {
  const max = Math.max(value, 0.0001)
  const bars = [0.2, 0.4, 0.3, 0.6, 0.5, 0.7, 0.45, 0.8, 0.65, 1.0].map(f => f * (value / max) * 28)
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 28, marginTop: '0.4rem' }}>
      {bars.map((h, i) => (
        <div key={i} style={{
          width: 6, height: `${Math.max(h, 2)}px`,
          background: i === bars.length - 1 ? '#00D4FF' : 'rgba(0,212,255,0.35)',
          borderRadius: '1px 1px 0 0',
          boxShadow: i === bars.length - 1 ? '0 0 4px #00D4FF' : 'none',
        }} />
      ))}
    </div>
  )
}

function SectionLabel({ children, action }: { children: string; action?: ReactNode }) {
  return (
    <div style={{
      fontSize: 'var(--fs-md)', letterSpacing: '0.22em', color: 'var(--text-cyan-secondary)',
      borderBottom: '1px solid rgba(0,212,255,0.12)', paddingBottom: '0.3rem', marginBottom: '0.6rem',
      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    }}>
      <span>{children}</span>
      {action}
    </div>
  )
}

function StatRow({ label, session, lifetime, isCost = false }: {
  label: string
  session: number
  lifetime: number
  isCost?: boolean
}) {
  const fmtSession  = isCost ? fmtUsd(session, 5) : formatTokens(session)
  const fmtLifetime = isCost ? fmtUsd(lifetime, 4) : formatTokens(lifetime)

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', alignItems: 'center', marginBottom: '0.45rem' }}>
      <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>{label}</span>
      <span style={{ fontSize: 'var(--fs-md)', color: isCost ? '#FFD700' : '#00D4FF', textAlign: 'right' }}>{fmtSession}</span>
      <span style={{ fontSize: 'var(--fs-md)', color: isCost ? '#FFA500' : '#3ECF8E', textAlign: 'right' }}>{fmtLifetime}</span>
    </div>
  )
}

function ModelCostRow({
  label,
  color,
  sessionStats,
  lifetimeStats,
}: {
  label: string
  color: string
  sessionStats: ModelStats | undefined
  lifetimeStats: ModelStats | undefined
}) {
  const sCost = sessionStats?.cost ?? 0
  const lCost = lifetimeStats?.cost ?? 0
  const hasAny = hasUsage(sessionStats) || hasUsage(lifetimeStats)
  const labelColor = hasAny ? color : 'var(--text-secondary)'
  const sessColor = hasAny ? '#FFD700' : 'var(--text-secondary)'
  const lifeColor = hasAny ? '#FFA500' : 'var(--text-secondary)'
  const cell = (cost: number, stats: ModelStats | undefined) =>
    cost > 0 ? fmtUsd(cost, 4) : (stats?.unpriced ?? 0) > 0 ? 'n/a' : '—'

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr 1fr', alignItems: 'start', columnGap: '0.3rem', marginBottom: '0.25rem' }}>
      <span title={label} style={{ fontSize: 'var(--fs-xs)', color: labelColor, letterSpacing: '0.04em', overflowWrap: 'anywhere', lineHeight: 1.25 }}>{label}</span>
      <span style={{ fontSize: 'var(--fs-xs)', color: sessColor, textAlign: 'right' }}>
        {cell(sCost, sessionStats)}
      </span>
      <span style={{ fontSize: 'var(--fs-xs)', color: lifeColor, textAlign: 'right' }}>
        {cell(lCost, lifetimeStats)}
      </span>
    </div>
  )
}

export function LeftPanel({ sessionStats, lifetimeStats, systemState, mcpStatus, token, toolUsageTick, onLifetimeTotals }: Props) {
  const isActive = systemState !== 'standby'
  const usageIds = [...new Set([...Object.keys(sessionStats.byModel), ...Object.keys(lifetimeStats.byModel)])]
  const modelNames = useModelNames(token, usageIds)
  const breakdown = buildBreakdown(sessionStats.byModel, lifetimeStats.byModel, modelNames)
  const toolUsage = useToolUsage(token, toolUsageTick)
  // Same end-of-run trigger as the TOOLS panel; the socket only sends the totals once per connection.
  const totals = useLifetimeTotals(token, toolUsageTick, onLifetimeTotals)
  const openRouterTool = toolUsage.tools?.find(tool => tool.id === 'openrouter') ?? null
  const reconciliation = reconcileOpenRouter(openRouterTool, lifetimeStats.byModel, model => kindOf(model, modelNames) === 'openrouter')

  return (
    <aside style={{
      padding: '1.25rem', borderRight: '1px solid rgba(0,212,255,0.12)',
      background: 'rgba(0,15,35,0.6)',
      display: 'flex', flexDirection: 'column', gap: '1.25rem', overflowY: 'auto',
    }}>

      {/* Model & Memory */}
      <section>
        <SectionLabel>MODEL & MEMORY</SectionLabel>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
          <div style={{
            width: 36, height: 36, borderRadius: '50%',
            border: '1.5px solid #00D4FF', boxShadow: '0 0 6px rgba(0,212,255,0.4)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 'var(--fs-xs)', letterSpacing: '0.05em', color: '#00D4FF', flexShrink: 0,
          }}>AI</div>
          <div>
            <div style={{ fontSize: 'var(--fs-xl)', letterSpacing: '0.08em', color: '#00D4FF', lineHeight: 1 }}>
              CLAUDE SONNET
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.2rem' }}>
              <div style={{
                width: 8, height: 8, borderRadius: '50%',
                background: isActive ? '#00FF88' : '#666',
                boxShadow: isActive ? '0 0 6px #00FF88' : 'none',
              }} />
              <span style={{ fontSize: 'var(--fs-sm)', color: isActive ? '#00FF88' : '#78ADC2', letterSpacing: '0.1em' }}>
                {isActive ? 'ACTIVE' : 'STANDBY'}
              </span>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
          <MetricPill label="CONTEXT" value="128K" />
          <MetricPill label="TEMP" value="0.8" />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 'var(--fs-sm)', letterSpacing: '0.1em', color: '#3ECF8E' }}>SUPABASE</span>
          <Heartbeat />
        </div>
        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
          MEMORY SYSTEM: HEALTHY
        </div>
      </section>

      {/* MCP Tools */}
      <section>
        <SectionLabel>MCP TOOLS</SectionLabel>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem' }}>
          {MCP_TOOLS.map(tool => {
            const active = mcpStatus[tool.key]
            return (
              <div key={tool.name} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.25rem' }}>
                <ToolIcon name={tool.name} color={tool.color} active={active} />
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.2rem' }}>
                  <div style={{
                    width: 5, height: 5, borderRadius: '50%', flexShrink: 0,
                    background: active ? '#00FF88' : '#444',
                    boxShadow: active ? '0 0 4px #00FF88' : 'none',
                  }} />
                  <span style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.04em', color: active ? tool.color : 'var(--text-tertiary)' }}>
                    {tool.name}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Cost Tracker */}
      <section>
        <SectionLabel
          action={
            <button
              type="button"
              className="hud-menu-item"
              onClick={totals.refresh}
              disabled={totals.loading || !token}
              aria-label="Refresh cost totals"
              title={totals.error ?? 'Reload the ALL-TIME totals from the server'}
              style={{
                background: 'transparent', border: `1px solid ${totals.error ? '#FF3366' : 'rgba(0,212,255,0.25)'}`, color: totals.error ? '#FF3366' : '#A0E8FF',
                fontSize: 'var(--fs-xs)', letterSpacing: '0.1em', padding: '0.1rem 0.4rem',
                cursor: totals.loading ? 'default' : 'pointer', fontFamily: 'inherit', opacity: totals.loading ? 0.55 : 1,
              }}
            >
              {totals.loading ? '…' : 'REFRESH'}
            </button>
          }
        >
          COST TRACKER
        </SectionLabel>

        {/* Column headers */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', marginBottom: '0.5rem' }}>
          <span />
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-cyan-secondary)', letterSpacing: '0.1em', textAlign: 'right' }}>SESSION</span>
          <span style={{ fontSize: 'var(--fs-xs)', color: '#3ECF8E', letterSpacing: '0.1em', textAlign: 'right' }}>ALL-TIME</span>
        </div>

        <StatRow label="COST"     session={sessionStats.totalCost}   lifetime={lifetimeStats.totalCost}     isCost />
        <StatRow label="TOKENS"   session={sessionStats.totalTokens}  lifetime={lifetimeStats.totalTokens} />
        <StatRow label="REQUESTS" session={sessionStats.requests}     lifetime={lifetimeStats.totalRequests} />
        {lifetimeStats.estimated.requests > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', marginBottom: '0.45rem', fontSize: 'var(--fs-xs)', color: '#FF8C00' }}>
            <span style={{ letterSpacing: '0.06em' }} title="Historical Obsidian rows with invented tokens and composite executors: priced from a table, not measured. Not part of ALL-TIME COST.">ESTIMATED (NOT IN COST)</span>
            <span style={{ textAlign: 'right', whiteSpace: 'nowrap', flexShrink: 0 }}>~{fmtUsd(lifetimeStats.estimated.cost, 4)} · {lifetimeStats.estimated.requests} calls</span>
          </div>
        )}
        {reconciliation && (
          <div style={{ marginBottom: '0.45rem', fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
            {[
              ['OPENROUTER KEY TOTAL', reconciliation.keyTotal],
              ['TRACKED BY JARVIS', reconciliation.tracked],
              ['UNTRACKED', reconciliation.untracked],
            ].map(([label, value]) => (
              <div key={label as string} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                <span style={{ letterSpacing: '0.06em' }}>{label}</span>
                <span style={{ textAlign: 'right', whiteSpace: 'nowrap', color: label === 'UNTRACKED' ? '#FF8C00' : '#A0E8FF' }}>{fmtUsd(value as number, 4)}</span>
              </div>
            ))}
          </div>
        )}
        {(sessionStats.unpricedRequests > 0 || lifetimeStats.unpricedRequests > 0) && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', marginBottom: '0.45rem', fontSize: 'var(--fs-xs)', color: '#FF8C00' }}>
            <span style={{ letterSpacing: '0.06em' }}>CALLS WITHOUT PRICE</span>
            <span style={{ textAlign: 'right' }}>{sessionStats.unpricedRequests} calls</span>
            <span style={{ textAlign: 'right' }}>{lifetimeStats.unpricedRequests} calls</span>
          </div>
        )}

        <CostBarChart value={sessionStats.totalCost} />

        {/* Model breakdown */}
        <div style={{
          marginTop: '0.6rem',
          borderTop: '1px solid rgba(0,212,255,0.08)',
          paddingTop: '0.45rem',
        }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', marginBottom: '0.3rem' }}>
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-cyan-secondary)', letterSpacing: '0.12em' }}>MODEL</span>
            <span style={{ fontSize: 'var(--fs-xs)', color: '#FFD700', letterSpacing: '0.1em', textAlign: 'right' }}>SESS</span>
            <span style={{ fontSize: 'var(--fs-xs)', color: '#FFA500', letterSpacing: '0.1em', textAlign: 'right' }}>ALL</span>
          </div>
          {breakdown.models.length === 0 && (
            <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>no model usage yet</div>
          )}
          {breakdown.models.map(row => (
            <ModelCostRow key={row.id} label={row.label} color={MODEL_COLOR} sessionStats={row.session} lifetimeStats={row.lifetime} />
          ))}
          {breakdown.audio.length > 0 && (
            <>
              <div style={{ fontSize: 'var(--fs-xs)', color: AUDIO_COLOR, letterSpacing: '0.12em', margin: '0.4rem 0 0.2rem' }}>AUDIO</div>
              {breakdown.audio.map(row => (
                <ModelCostRow key={row.id} label={row.label} color={AUDIO_COLOR} sessionStats={row.session} lifetimeStats={row.lifetime} />
              ))}
            </>
          )}
          {breakdown.executors.length > 0 && (
            <>
              <div style={{ fontSize: 'var(--fs-xs)', color: EXECUTOR_COLOR, letterSpacing: '0.12em', margin: '0.4rem 0 0.2rem' }}>EXECUTORS</div>
              {breakdown.executors.map(row => (
                <ModelCostRow key={row.id} label={row.label} color={EXECUTOR_COLOR} sessionStats={row.session} lifetimeStats={row.lifetime} />
              ))}
            </>
          )}
        </div>

        <ToolUsagePanel usage={toolUsage} />
      </section>

    </aside>
  )
}

function MetricPill({ label, value }: { label: string; value: string }) {
  return (
    <div style={{
      background: 'rgba(0,212,255,0.06)', border: '1px solid rgba(0,212,255,0.18)',
      padding: '0.25rem 0.5rem', borderRadius: 2,
    }}>
      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', letterSpacing: '0.1em' }}>{label}</div>
      <div style={{ fontSize: 'var(--fs-lg)', color: '#00D4FF' }}>{value}</div>
    </div>
  )
}
