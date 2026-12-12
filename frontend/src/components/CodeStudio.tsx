import { useEffect, useRef, useState, KeyboardEvent } from 'react'
import { useStudio } from '../hooks/useStudio'
import type { StudioMessage, StudioModel } from '../types'

interface Props {
  open: boolean
  onClose: () => void
  token: string | undefined
}

const CYAN = '#00D4FF'
const GREEN = '#00FF88'
const YELLOW = '#FFD700'
const RED = '#FF6680'
const BORDER = '1px solid rgba(0,212,255,0.15)'

const MODEL_LABEL: Record<StudioModel, string> = {
  sonnet: 'SONNET',
  codex: 'CODEX',
}

const MODEL_COLOR: Record<StudioModel, string> = {
  sonnet: CYAN,
  codex: YELLOW,
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  } catch { return '' }
}

function renderContent(text: string): React.ReactNode[] {
  const blocks = text.split(/(```[\s\S]*?```)/g)
  return blocks.map((block, i) => {
    if (block.startsWith('```') && block.endsWith('```')) {
      const inner = block.slice(3, -3)
      const nl = inner.indexOf('\n')
      const code = nl >= 0 ? inner.slice(nl + 1) : inner
      return (
        <pre key={i} style={{
          background: 'rgba(0,212,255,0.04)',
          border: '1px solid rgba(0,212,255,0.12)',
          borderLeft: `3px solid ${CYAN}`,
          padding: '0.7rem 0.9rem',
          margin: '0.5rem 0',
          fontSize: 'var(--fs-sm)',
          lineHeight: 1.6,
          overflowX: 'auto',
          whiteSpace: 'pre',
          color: '#A0E8FF',
          fontFamily: 'monospace',
        }}>
          {code}
        </pre>
      )
    }
    const parts = block.split(/(`[^`\n]+`)/g)
    return (
      <span key={i}>
        {parts.map((p, j) =>
          p.startsWith('`') && p.endsWith('`') ? (
            <code key={j} style={{
              background: 'rgba(0,212,255,0.08)',
              border: '1px solid rgba(0,212,255,0.15)',
              padding: '0.05rem 0.3rem',
              fontSize: 'var(--fs-sm)',
              fontFamily: 'monospace',
              color: CYAN,
            }}>
              {p.slice(1, -1)}
            </code>
          ) : p
        )}
      </span>
    )
  })
}

function Message({ msg, isLast, streaming }: {
  msg: StudioMessage
  isLast: boolean
  streaming: boolean
}) {
  const isUser = msg.role === 'user'
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: isUser ? 'flex-end' : 'flex-start',
      marginBottom: '1.1rem',
    }}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.4rem',
        marginBottom: '0.25rem',
        flexDirection: isUser ? 'row-reverse' : 'row',
      }}>
        <span style={{
          fontSize: 'var(--fs-xs)',
          letterSpacing: '0.2em',
          color: isUser ? GREEN : MODEL_COLOR[msg.model],
          fontWeight: 'bold',
        }}>
          {isUser ? 'YOU' : MODEL_LABEL[msg.model]}
        </span>
        <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>
          {formatTime(msg.timestamp)}
        </span>
      </div>

      <div style={{
        maxWidth: '84%',
        padding: '0.65rem 0.9rem',
        background: isUser ? 'rgba(0,255,136,0.05)' : 'rgba(0,212,255,0.03)',
        border: isUser
          ? '1px solid rgba(0,255,136,0.14)'
          : '1px solid rgba(0,212,255,0.12)',
        fontSize: 'var(--fs-md)',
        lineHeight: 1.7,
        color: '#A0E8FF',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontFamily: 'inherit',
      }}>
        {msg.content
          ? renderContent(msg.content)
          : isLast && streaming
            ? null
            : <span style={{ color: 'var(--text-tertiary)' }}>...</span>
        }
        {isLast && streaming && !isUser && (
          <span style={{
            display: 'inline-block',
            width: 7,
            height: '0.85em',
            background: CYAN,
            opacity: 0.8,
            marginLeft: 2,
            verticalAlign: 'text-bottom',
            animation: 'studioblink 0.7s step-end infinite',
          }} />
        )}
      </div>
    </div>
  )
}

function ModelToggle({ value, onChange, disabled }: {
  value: StudioModel
  onChange: (m: StudioModel) => void
  disabled: boolean
}) {
  return (
    <div style={{ display: 'flex', gap: '0.3rem', flexShrink: 0 }}>
      {(['sonnet', 'codex'] as StudioModel[]).map(m => (
        <button
          key={m}
          onClick={() => onChange(m)}
          disabled={disabled}
          style={{
            background: value === m
              ? `rgba(${m === 'sonnet' ? '0,212,255' : '255,215,0'},0.1)`
              : 'transparent',
            border: `1px solid ${value === m ? MODEL_COLOR[m] : 'rgba(0,212,255,0.2)'}`,
            color: value === m ? MODEL_COLOR[m] : '#A0E8FF',
            opacity: disabled ? 0.55 : 1,
            fontSize: 'var(--fs-xs)',
            letterSpacing: '0.2em',
            padding: '0.3rem 0.7rem',
            cursor: disabled ? 'not-allowed' : 'pointer',
            fontFamily: 'inherit',
            transition: 'all 0.15s',
          }}
        >
          {MODEL_LABEL[m]}
        </button>
      ))}
    </div>
  )
}

export function CodeStudio({ open, onClose, token }: Props) {
  const studio = useStudio(token)
  const [input, setInput] = useState('')
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [studio.activeSession?.messages.length])

  useEffect(() => {
    if (open) setTimeout(() => textareaRef.current?.focus(), 50)
  }, [open, studio.activeId])

  if (!open) return null

  const messages = studio.activeSession?.messages ?? []

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  function handleSend() {
    const text = input.trim()
    if (!text || studio.streaming) return
    setInput('')
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
    }
    studio.sendMessage(text)
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 1000,
      background: 'rgba(2,8,22,0.99)',
      display: 'flex',
      flexDirection: 'column',
      fontFamily: '"JetBrains Mono", "Fira Code", "Consolas", monospace',
    }}>
      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '0.7rem 1.5rem',
        borderBottom: BORDER,
        background: 'rgba(0,3,12,0.98)',
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ width: 8, height: 8, borderRadius: '50%', background: CYAN, boxShadow: `0 0 8px ${CYAN}` }} />
          <span style={{ fontSize: 'var(--fs-md)', letterSpacing: '0.38em', color: CYAN, fontWeight: 'bold' }}>
            CODE STUDIO
          </span>
          <span style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.15em', color: 'var(--text-secondary)' }}>
            {studio.sessions.length} SESSION{studio.sessions.length !== 1 ? 'S' : ''}
          </span>
        </div>
        <div style={{ display: 'flex', gap: '0.45rem' }}>
          <button
            onClick={studio.createSession}
            style={{
              background: 'transparent',
              border: '1px solid rgba(0,255,136,0.3)',
              color: GREEN,
              fontSize: 'var(--fs-xs)',
              letterSpacing: '0.15em',
              padding: '0.3rem 0.75rem',
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            + NEW
          </button>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: '1px solid rgba(255,51,102,0.35)',
              color: RED,
              fontSize: 'var(--fs-xs)',
              letterSpacing: '0.15em',
              padding: '0.3rem 0.75rem',
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            ✕ CLOSE
          </button>
        </div>
      </div>

      {/* Body */}
      <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '256px 1fr', overflow: 'hidden' }}>

        {/* Sidebar */}
        <div style={{ borderRight: BORDER, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{
            padding: '0.45rem 0.9rem',
            fontSize: 'var(--fs-xs)', letterSpacing: '0.22em',
            color: 'var(--text-secondary)',
            borderBottom: BORDER, flexShrink: 0,
          }}>
            SESSIONS
          </div>

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {studio.sessions.length === 0 ? (
              <div style={{
                padding: '2rem 1rem',
                fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                textAlign: 'center', letterSpacing: '0.1em',
              }}>
                NO SESSIONS
              </div>
            ) : studio.sessions.map(s => {
              const active = s.id === studio.activeId
              return (
                <div
                  key={s.id}
                  onClick={() => studio.setActiveId(s.id)}
                  style={{
                    padding: '0.6rem 0.9rem',
                    borderBottom: '1px solid rgba(0,212,255,0.06)',
                    borderLeft: `2px solid ${active ? CYAN : 'transparent'}`,
                    background: active ? 'rgba(0,212,255,0.05)' : 'transparent',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{
                    display: 'flex', justifyContent: 'space-between',
                    alignItems: 'center', marginBottom: '0.12rem',
                  }}>
                    <span style={{
                      fontSize: 'var(--fs-xs)', letterSpacing: '0.14em',
                      color: MODEL_COLOR[s.model],
                    }}>
                      {MODEL_LABEL[s.model]}
                    </span>
                    <button
                      onClick={e => { e.stopPropagation(); studio.deleteSession(s.id) }}
                      style={{
                        background: 'transparent', border: 'none',
                        color: 'var(--text-secondary)',
                        fontSize: 'var(--fs-xs)', cursor: 'pointer',
                        padding: '0', lineHeight: 1,
                        transition: 'color 0.1s',
                      }}
                      onMouseEnter={e => (e.currentTarget.style.color = CYAN)}
                      onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-secondary)')}
                    >
                      ✕
                    </button>
                  </div>
                  <div style={{
                    fontSize: 'var(--fs-sm)',
                    color: active ? CYAN : 'var(--text-secondary)',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                    {s.title}
                  </div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                    {s.messages.length} msg{s.messages.length !== 1 ? 's' : ''} · {formatTime(s.updatedAt)}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Chat area */}
        <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

          {/* Messages */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '1.2rem 1.6rem' }}>
            {messages.length === 0 ? (
              <div style={{
                height: '100%', display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: '0.6rem',
              }}>
                <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.25em', color: 'var(--text-cyan-secondary)' }}>
                  CODE STUDIO
                </div>
                <div style={{
                  fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)',
                  textAlign: 'center', maxWidth: 320, lineHeight: 1.7, letterSpacing: '0.05em',
                }}>
                  Direct access to Claude Sonnet and Codex.<br />
                  No routing. No orchestration. Full history.
                </div>
              </div>
            ) : messages.map((msg, i) => (
              <Message
                key={msg.id}
                msg={msg}
                isLast={i === messages.length - 1}
                streaming={studio.streaming}
              />
            ))}
            <div ref={messagesEndRef} />
          </div>

          {/* Input bar */}
          <div style={{
            borderTop: BORDER,
            padding: '0.7rem 1.2rem',
            display: 'flex', alignItems: 'flex-end', gap: '0.7rem',
            background: 'rgba(0,3,12,0.6)',
            flexShrink: 0,
          }}>
            <ModelToggle
              value={studio.model}
              onChange={studio.setModel}
              disabled={studio.streaming}
            />

            <textarea
              ref={textareaRef}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={studio.streaming ? 'Generating...' : 'Ask anything — Shift+Enter for new line'}
              disabled={studio.streaming}
              rows={1}
              style={{
                flex: 1,
                background: 'rgba(0,212,255,0.03)',
                border: '1px solid rgba(0,212,255,0.18)',
                color: '#A0E8FF',
                fontSize: 'var(--fs-sm)',
                padding: '0.48rem 0.75rem',
                outline: 'none',
                fontFamily: 'inherit',
                caretColor: CYAN,
                resize: 'none',
                overflow: 'hidden',
                lineHeight: 1.5,
                minHeight: '36px',
                maxHeight: '120px',
                opacity: studio.streaming ? 0.55 : 1,
              }}
              onInput={e => {
                const el = e.currentTarget
                el.style.height = 'auto'
                el.style.height = `${Math.min(el.scrollHeight, 120)}px`
              }}
            />

            <button
              onClick={handleSend}
              disabled={!input.trim() || studio.streaming}
              style={{
                background: input.trim() && !studio.streaming
                  ? 'rgba(0,212,255,0.1)'
                  : 'transparent',
                border: `1px solid ${input.trim() && !studio.streaming ? CYAN : 'rgba(0,212,255,0.18)'}`,
                color: input.trim() && !studio.streaming ? CYAN : '#A0E8FF',
                opacity: !input.trim() || studio.streaming ? 0.55 : 1,
                fontSize: 'var(--fs-xs)',
                letterSpacing: '0.15em',
                padding: '0.48rem 1rem',
                cursor: input.trim() && !studio.streaming ? 'pointer' : 'not-allowed',
                fontFamily: 'inherit',
                flexShrink: 0,
                transition: 'all 0.15s',
              }}
            >
              {studio.streaming ? '···' : '▶ SEND'}
            </button>
          </div>
        </div>
      </div>

      <style>{`
        @keyframes studioblink { 0%,100% { opacity: 0.8 } 50% { opacity: 0 } }
      `}</style>
    </div>
  )
}
