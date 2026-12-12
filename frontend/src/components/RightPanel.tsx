import { useState, useRef, useEffect } from 'react'
import type { RoutingDecisionEvent, SecurityAlertEvent } from '../types'
import type { ActiveToolCall } from '../hooks/useSocket'
import { SecurityAlert } from './SecurityAlert'
import { BACKEND_URL } from '../lib/config'
import { formatDateTime } from '../lib/format'

interface Props {
  routingDecisions: RoutingDecisionEvent[]
  activeToolCalls: ActiveToolCall[]
  securityAlerts: SecurityAlertEvent[]
  onBlockIp: (ip: string, hours: number | null) => void
  token?: string
  connected: boolean
  /** While the Agent Dashboard is open only Routing Decisions and Active Tool Calls show. */
  dashboardOpen: boolean
}

interface SessionRecord {
  id: string
  started_at: string
  last_active: string
  summary: string | null
}

const EXECUTOR_META: Record<string, { label: string; color: string; tag: string }> = {
  claude_sonnet_self:   { label: 'CLAUDE SONNET', color: '#00D4FF', tag: 'REASON' },
  gpt_4o_mini:         { label: 'GPT-4o-mini',   color: '#00FF88', tag: 'EXECUTE' },
  gpt_4o_mini_tavily:  { label: 'TAVILY',         color: '#4D94FF', tag: 'SEARCH' },
  manus_api:           { label: 'MANUS API',      color: '#9A8BFF', tag: 'BROWSER' },
  codex:               { label: 'CODEX',          color: '#FFD700', tag: 'CODE' },
  mcp_obsidian:        { label: 'OBSIDIAN',       color: '#9A8BFF', tag: 'MCP' },
  mcp_n8n:             { label: 'N8N',            color: '#FF6B35', tag: 'MCP' },
  mcp_github:          { label: 'GITHUB',         color: '#E8E8E8', tag: 'MCP' },
  mcp_supabase:        { label: 'SUPABASE',       color: '#3ECF8E', tag: 'MCP' },
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}


function SectionLabel({ children, onClick }: { children: string; onClick?: () => void }) {
  return (
    <div
      onClick={onClick}
      title={onClick ? 'Open Agent Dashboard' : undefined}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        fontSize: 'var(--fs-md)', letterSpacing: '0.22em', color: 'var(--text-cyan-secondary)',
        borderBottom: '1px solid rgba(0,212,255,0.12)', paddingBottom: '0.3rem', marginBottom: '0.6rem',
        cursor: onClick ? 'pointer' : undefined,
      }}
    >
      {children}
      {onClick && <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>⤢</span>}
    </div>
  )
}

/** Fetches on mount AND whenever `connected` flips back to true — a plain
 *  mount-only fetch (the original design) permanently got stuck showing
 *  "Requires Supabase" if that first request landed before the backend was
 *  actually up (e.g. right after a backend restart): nothing ever retried it,
 *  even though the backend/Supabase side was fine the whole time. Socket
 *  reconnection is the signal the backend just became reachable again. */
function useSessionHistory(connected: boolean, token: string | undefined) {
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!connected) return
    setLoading(true)
    fetch(`${BACKEND_URL}/sessions`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then(r => r.json())
      .then(data => setSessions(data.sessions ?? []))
      .catch(() => setSessions([]))
      .finally(() => setLoading(false))
  }, [connected, token])

  return { sessions, loading }
}

export function RightPanel({
  routingDecisions, activeToolCalls, securityAlerts, onBlockIp,
  token, connected, dashboardOpen,
}: Props) {
  const [tasks, setTasks] = useState<string[]>([])
  const [inputVisible, setInputVisible] = useState(false)
  const [inputValue, setInputValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const [dismissedAlerts, setDismissedAlerts] = useState<Set<string>>(new Set())
  const { sessions, loading: sessionsLoading } = useSessionHistory(connected, token)

  function dismissAlert(timestamp: string) {
    setDismissedAlerts(prev => new Set([...prev, timestamp]))
  }

  const visibleAlerts = securityAlerts
    .filter(a => !dismissedAlerts.has(a.timestamp))
    .slice(0, 3)

  function addTask() {
    const trimmed = inputValue.trim()
    if (!trimmed) return
    setTasks(prev => [...prev, trimmed])
    setInputValue('')
    setInputVisible(false)
  }

  function removeTask(index: number) {
    setTasks(prev => prev.filter((_, i) => i !== index))
  }

  function handleInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') addTask()
    if (e.key === 'Escape') { setInputVisible(false); setInputValue('') }
  }

  function openInput() {
    setInputVisible(true)
    setTimeout(() => inputRef.current?.focus(), 50)
  }

  return (
    <aside style={{
      padding: '1.25rem', borderLeft: '1px solid rgba(0,212,255,0.12)',
      background: 'rgba(0,15,35,0.6)',
      display: 'flex', flexDirection: 'column', gap: '1rem', overflowY: 'auto',
    }}>

      {/* Security Alerts */}
      {visibleAlerts.length > 0 && (
        <section>
          <SectionLabel>SECURITY ALERTS</SectionLabel>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {visibleAlerts.map(a => (
              <SecurityAlert
                key={a.timestamp}
                alert={a}
                onBlock={onBlockIp}
                onDismiss={() => dismissAlert(a.timestamp)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Routing Decisions */}
      <section>
        <SectionLabel>ROUTING DECISIONS</SectionLabel>
        {routingDecisions.length === 0 ? (
          <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-secondary)', letterSpacing: '0.1em' }}>
            AWAITING INPUT
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {routingDecisions.slice(0, 8).map((d, i) => {
              const meta = EXECUTOR_META[d.executor] ?? { label: d.executor.toUpperCase(), color: '#A0E8FF', tag: 'ROUTE' }
              return (
                <div key={i} style={{
                  display: 'flex', alignItems: 'center', gap: '0.4rem',
                  padding: '0.3rem 0.4rem',
                  background: 'rgba(0,212,255,0.04)',
                  border: '1px solid rgba(0,212,255,0.1)',
                  borderLeft: `2px solid ${meta.color}`,
                }}>
                  <span style={{ fontSize: 'var(--fs-md)', color: meta.color, fontWeight: 'bold', flex: 1 }}>
                    → {meta.label}
                  </span>
                  <span style={{
                    fontSize: 'var(--fs-xs)', color: meta.color,
                    background: `${meta.color}18`, border: `1px solid ${meta.color}40`,
                    padding: '0.1rem 0.3rem', borderRadius: 2, letterSpacing: '0.05em',
                  }}>
                    {meta.tag}
                  </span>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                    {formatTime(d.timestamp)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Active Tool Calls */}
      <section>
        <SectionLabel>ACTIVE TOOL CALLS</SectionLabel>
        {activeToolCalls.length === 0 ? (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>
            NO ACTIVE TOOL CALLS
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {activeToolCalls.map((tc, i) => {
              const meta = EXECUTOR_META[tc.tool] ?? { label: tc.tool.toUpperCase(), color: '#00D4FF', tag: 'CALL' }
              return (
                <div key={i} style={{
                  display: 'flex', alignItems: 'center', gap: '0.4rem',
                  padding: '0.3rem 0.5rem',
                  background: `${meta.color}10`,
                  border: `1px solid ${meta.color}40`,
                  borderLeft: `3px solid ${meta.color}`,
                }}>
                  <div style={{
                    width: 6, height: 6, borderRadius: '50%',
                    background: meta.color,
                    boxShadow: `0 0 6px ${meta.color}`,
                    flexShrink: 0,
                  }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 'var(--fs-sm)', color: meta.color, letterSpacing: '0.06em' }}>{meta.label}</div>
                    {tc.description && (
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: '0.1rem' }}>
                        {tc.description}
                      </div>
                    )}
                  </div>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                    {formatTime(tc.startedAt)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {!dashboardOpen && (<>
      {/* Task Queue */}
      <section>
        <SectionLabel>TASK QUEUE</SectionLabel>
        {tasks.length === 0 && !inputVisible ? (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', letterSpacing: '0.1em', textAlign: 'center', padding: '0.5rem 0' }}>
            NO TASKS IN QUEUE
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', marginBottom: '0.4rem' }}>
            {tasks.map((task, i) => (
              <div key={i} style={{
                display: 'flex', alignItems: 'center', gap: '0.4rem',
                padding: '0.3rem 0.5rem',
                background: 'rgba(0,212,255,0.04)',
                border: '1px solid rgba(0,212,255,0.12)',
              }}>
                <div style={{ width: 5, height: 5, borderRadius: '50%', background: '#00D4FF', flexShrink: 0 }} />
                <span style={{ flex: 1, fontSize: 'var(--fs-sm)', color: '#A0E8FF', letterSpacing: '0.04em' }}>{task}</span>
                <button
                  onClick={() => removeTask(i)}
                  style={{
                    background: 'none', border: 'none', color: '#FF6680', cursor: 'pointer',
                    fontSize: 'var(--fs-sm)', padding: '0 0.2rem', lineHeight: 1,
                  }}
                >&#x2715;</button>
              </div>
            ))}
          </div>
        )}

        {inputVisible && (
          <div style={{ marginBottom: '0.4rem', display: 'flex', gap: '0.3rem' }}>
            <input
              ref={inputRef}
              value={inputValue}
              onChange={e => setInputValue(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="Task description..."
              style={{
                flex: 1, background: 'rgba(0,212,255,0.06)',
                border: '1px solid rgba(0,212,255,0.3)', color: '#A0E8FF',
                fontSize: 'var(--fs-sm)', padding: '0.3rem 0.5rem',
                fontFamily: 'inherit', letterSpacing: '0.04em', outline: 'none',
              }}
            />
            <button
              onClick={addTask}
              style={{
                background: 'rgba(0,212,255,0.12)', border: '1px solid rgba(0,212,255,0.3)',
                color: '#00D4FF', fontSize: 'var(--fs-xs)', padding: '0.3rem 0.5rem',
                cursor: 'pointer', fontFamily: 'inherit',
              }}
            >OK</button>
          </div>
        )}

        <button
          onClick={openInput}
          style={{
            width: '100%', background: 'transparent',
            border: '1px solid rgba(0,212,255,0.2)', color: '#00D4FF',
            fontSize: 'var(--fs-sm)', letterSpacing: '0.15em', padding: '0.35rem',
            cursor: 'pointer', fontFamily: 'inherit',
          }}
        >
          + ADD TASK
        </button>
      </section>

      {/* Session History */}
      <section>
        <SectionLabel>SESSION HISTORY</SectionLabel>
        {sessionsLoading ? (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', letterSpacing: '0.08em' }}>
            LOADING...
          </div>
        ) : sessions.length === 0 ? (
          <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', letterSpacing: '0.08em', lineHeight: 1.5 }}>
            NO SESSIONS RECORDED<br />
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>Requires Supabase</span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {sessions.map((s, i) => (
              <div key={s.id} style={{
                padding: '0.45rem 0.6rem',
                background: i === 0 ? 'rgba(0,212,255,0.05)' : 'rgba(0,212,255,0.02)',
                border: `1px solid ${i === 0 ? 'rgba(0,212,255,0.18)' : 'rgba(0,212,255,0.08)'}`,
                borderLeft: `2px solid ${i === 0 ? '#00D4FF' : 'rgba(0,212,255,0.2)'}`,
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.15rem' }}>
                  <span style={{
                    fontSize: 'var(--fs-xs)', letterSpacing: '0.12em',
                    color: i === 0 ? '#00D4FF' : 'var(--text-secondary)',
                  }}>
                    {i === 0 ? '● CURRENT' : `SESSION ${sessions.length - i}`}
                  </span>
                  <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                    {formatDateTime(s.started_at)}
                  </span>
                </div>
                {s.summary ? (
                  <div style={{
                    fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                    lineHeight: 1.45,
                    overflow: 'hidden',
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                  }}>
                    {s.summary}
                  </div>
                ) : (
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                    no summary
                  </div>
                )}
                <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-tertiary)', marginTop: '0.12rem', fontFamily: 'monospace' }}>
                  {s.id.slice(0, 8)}…
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      </>)}
    </aside>
  )
}
