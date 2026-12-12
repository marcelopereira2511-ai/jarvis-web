import { useRef, useState } from 'react'
import { formatDateTime } from '../lib/format'
import type { CodexSession } from '../types'

interface Props {
  sessions: CodexSession[]
  open: boolean
  onClose: () => void
  onContinue: (prevCode: string, instruction: string) => void
  onDeleteSession: (id: string) => void
}

const BORDER = '1px solid rgba(0,212,255,0.2)'
const CYAN = '#00D4FF'
const GREEN = '#00FF88'
const YELLOW = '#FFD700'
const RED = '#FF6680'

function formatTime(iso: string): string {
  try {
    return formatDateTime(iso)
  } catch { return iso }
}

function statusColor(status: CodexSession['status']): string {
  if (status === 'streaming') return YELLOW
  if (status === 'done') return GREEN
  return RED
}

function statusLabel(status: CodexSession['status']): string {
  if (status === 'streaming') return 'STREAMING...'
  if (status === 'done') return 'COMPLETE'
  return 'ERROR'
}

const actionBtnStyle: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid rgba(0,212,255,0.25)',
  color: '#A0E8FF',
  fontSize: 'var(--fs-xs)',
  letterSpacing: '0.12em',
  padding: '0.35rem 0.7rem',
  cursor: 'pointer',
  fontFamily: 'inherit',
}

export function CodexWorkspace({ sessions, open, onClose, onContinue, onDeleteSession }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [continueInput, setContinueInput] = useState('')
  const [showContinue, setShowContinue] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)

  const selected = sessions.find(s => s.id === selectedId) ?? sessions[0] ?? null

  if (!open) return null

  function handleExportCode(session: CodexSession) {
    const blob = new Blob([session.output], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `codex-output-${session.id}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleExportJson(session: CodexSession) {
    const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `codex-session-${session.id}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleExportAll() {
    const blob = new Blob([JSON.stringify(sessions, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `codex-sessions-${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target?.result as string)
        const toImport: CodexSession[] = Array.isArray(parsed) ? parsed : [parsed]
        const valid = toImport.filter(s => s.id && s.task && typeof s.output === 'string')
        if (valid.length === 0) return
        const existing: CodexSession[] = JSON.parse(localStorage.getItem('jarvis_codex_sessions') ?? '[]')
        const existingIds = new Set(existing.map(s => s.id))
        const merged = [...existing, ...valid.filter(s => !existingIds.has(s.id))].slice(0, 50)
        localStorage.setItem('jarvis_codex_sessions', JSON.stringify(merged))
        window.location.reload()
      } catch { /* invalid JSON */ }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  function handleContinueSubmit() {
    if (!selected || !continueInput.trim()) return
    onContinue(selected.output, continueInput.trim())
    setContinueInput('')
    setShowContinue(false)
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 1000,
      background: 'rgba(0,0,0,0.8)',
      display: 'flex', alignItems: 'stretch',
    }}>
      <div style={{
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'rgba(2,8,22,0.98)',
        borderLeft: `3px solid ${CYAN}`,
        boxShadow: `inset 0 0 60px rgba(0,212,255,0.03)`,
      }}>
        {/* Header */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '0.75rem 1.5rem',
          borderBottom: BORDER,
          background: 'rgba(0,10,25,0.97)',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
            <div style={{ width: 10, height: 10, borderRadius: '50%', background: CYAN, boxShadow: `0 0 8px ${CYAN}` }} />
            <span style={{ fontSize: 'var(--fs-md)', letterSpacing: '0.3em', color: CYAN, fontWeight: 'bold' }}>
              CODEX WORKSPACE
            </span>
            <span style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.15em', color: 'var(--text-secondary)' }}>
              {sessions.length} SESSION{sessions.length !== 1 ? 'S' : ''}
            </span>
          </div>
          <button
            onClick={onClose}
            style={{ ...actionBtnStyle, borderColor: 'rgba(255,51,102,0.4)', color: RED }}
          >
            ✕ CLOSE
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '280px 1fr', overflow: 'hidden' }}>
          {/* Session list */}
          <div style={{ borderRight: BORDER, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{
              padding: '0.6rem 1rem',
              fontSize: 'var(--fs-xs)', letterSpacing: '0.2em', color: 'var(--text-secondary)',
              borderBottom: BORDER, flexShrink: 0,
            }}>
              SESSIONS
            </div>

            <div style={{ flex: 1, overflowY: 'auto' }}>
              {sessions.length === 0 ? (
                <div style={{ padding: '1.5rem 1rem', fontSize: 'var(--fs-sm)', color: 'var(--text-secondary)', textAlign: 'center' }}>
                  NO SESSIONS YET
                </div>
              ) : (
                sessions.map(s => {
                  const isSelected = selected?.id === s.id
                  return (
                    <div
                      key={s.id}
                      onClick={() => setSelectedId(s.id)}
                      style={{
                        padding: '0.65rem 1rem',
                        borderBottom: '1px solid rgba(0,212,255,0.07)',
                        cursor: 'pointer',
                        background: isSelected ? 'rgba(0,212,255,0.07)' : 'transparent',
                        borderLeft: isSelected ? `2px solid ${CYAN}` : '2px solid transparent',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.2rem' }}>
                        <span style={{ fontSize: 'var(--fs-xs)', color: statusColor(s.status), letterSpacing: '0.1em' }}>
                          {statusLabel(s.status)}
                        </span>
                        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
                          {formatTime(s.timestamp)}
                        </span>
                      </div>
                      <div style={{
                        fontSize: 'var(--fs-sm)',
                        color: isSelected ? CYAN : 'var(--text-secondary)',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      }}>
                        {s.task}
                      </div>
                      {s.tokens > 0 && (
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                          {s.tokens.toLocaleString()} tokens
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>

            {/* Left footer */}
            <div style={{ borderTop: BORDER, padding: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.4rem', flexShrink: 0 }}>
              <button onClick={() => importRef.current?.click()} style={actionBtnStyle}>↑ IMPORT</button>
              <button onClick={handleExportAll} disabled={sessions.length === 0} style={{ ...actionBtnStyle, opacity: sessions.length === 0 ? 0.55 : 1 }}>
                ↓ EXPORT ALL
              </button>
              <input ref={importRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImportFile} />
            </div>
          </div>

          {/* Session detail */}
          <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {selected ? (
              <>
                {/* Session meta */}
                <div style={{
                  padding: '0.65rem 1.2rem',
                  borderBottom: BORDER, flexShrink: 0,
                  display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem',
                }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.2em', color: 'var(--text-cyan-secondary)', marginBottom: '0.2rem' }}>TASK</div>
                    <div style={{ fontSize: 'var(--fs-md)', color: '#A0E8FF' }}>{selected.task}</div>
                    <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                      {selected.model} · {formatTime(selected.timestamp)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexShrink: 0 }}>
                    <button onClick={() => handleExportCode(selected)} style={actionBtnStyle}>↓ CODE</button>
                    <button onClick={() => handleExportJson(selected)} style={actionBtnStyle}>↓ JSON</button>
                    <button
                      onClick={() => { onDeleteSession(selected.id); setSelectedId(null) }}
                      style={{ ...actionBtnStyle, borderColor: 'rgba(255,51,102,0.3)', color: RED }}
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {/* Code output */}
                <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
                  <pre style={{
                    position: 'absolute', inset: 0,
                    margin: 0, padding: '1rem 1.2rem',
                    fontSize: 'var(--fs-sm)', lineHeight: 1.65,
                    color: '#A0E8FF',
                    fontFamily: 'monospace',
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    background: 'transparent',
                  }}>
                    {selected.output || (
                      <span style={{ color: YELLOW }}>AWAITING OUTPUT...</span>
                    )}
                    {selected.status === 'streaming' && (
                      <span style={{
                        display: 'inline-block', width: 8, height: '1em',
                        background: CYAN, opacity: 0.85, marginLeft: 2,
                        verticalAlign: 'text-bottom',
                        animation: 'cursorblink 0.7s step-end infinite',
                      }} />
                    )}
                  </pre>
                </div>

                {/* Continue bar */}
                <div style={{ borderTop: BORDER, padding: '0.6rem 1.2rem', flexShrink: 0 }}>
                  {showContinue ? (
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <input
                        autoFocus
                        value={continueInput}
                        onChange={e => setContinueInput(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') handleContinueSubmit()
                          if (e.key === 'Escape') setShowContinue(false)
                        }}
                        placeholder="What to add or continue..."
                        style={{
                          flex: 1,
                          background: 'rgba(0,212,255,0.04)',
                          border: '1px solid rgba(0,212,255,0.25)',
                          color: '#A0E8FF', fontSize: 'var(--fs-sm)',
                          padding: '0.4rem 0.7rem', outline: 'none',
                          fontFamily: 'inherit', caretColor: CYAN,
                        }}
                      />
                      <button
                        onClick={handleContinueSubmit}
                        disabled={!continueInput.trim()}
                        style={{ ...actionBtnStyle, opacity: continueInput.trim() ? 1 : 0.55 }}
                      >
                        SEND
                      </button>
                      <button onClick={() => setShowContinue(false)} style={{ ...actionBtnStyle, color: '#78ADC2' }}>
                        CANCEL
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setShowContinue(true)}
                      disabled={selected.status === 'streaming'}
                      style={{
                        ...actionBtnStyle,
                        opacity: selected.status === 'streaming' ? 0.55 : 1,
                        borderColor: 'rgba(0,255,136,0.35)',
                        color: GREEN,
                        letterSpacing: '0.2em',
                      }}
                    >
                      ▶ CONTINUE SESSION
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div style={{
                flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 'var(--fs-sm)', letterSpacing: '0.2em', color: 'var(--text-secondary)',
              }}>
                SELECT A SESSION
              </div>
            )}
          </div>
        </div>
      </div>

      <style>{`
        @keyframes cursorblink { 0%,100% { opacity: 0.85 } 50% { opacity: 0 } }
      `}</style>
    </div>
  )
}
