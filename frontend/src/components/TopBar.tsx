import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { McpStatusEvent } from '../types'
import { supabase, supabaseConfigured } from '../lib/supabase'
import { TOP_BAR_HEIGHT } from '../lib/layout'
import { formatDate } from '../lib/format'
import { UI_SIZES, type UiSize } from '../hooks/useUiScale'

interface Props {
  connected: boolean
  mcpStatus: McpStatusEvent
  /** Viewport x of the reactor's axis; the clock is centred on it (null = page centre). */
  clockCenterX: number | null
  uiSize: UiSize
  onUiSizeChange: (size: UiSize) => void
}

// Local network only (browser online/offline) — does not tell whether the backend is up.
function useBrowserOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

function StatusDot({ label: l, sub, online }: { label: string; sub: string; online: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.35rem', whiteSpace: 'nowrap' }}>
      <span style={{
        display: 'inline-block', width: 9, height: 9, borderRadius: '50%', alignSelf: 'center',
        background: online ? '#00FF88' : '#FF6680',
        boxShadow: online ? '0 0 6px #00FF88' : 'none',
        flexShrink: 0,
      }} />
      <span style={{ fontSize: 'var(--fs-sm)', letterSpacing: '0.08em', color: online ? '#00FF88' : '#FF6680' }}>{l}</span>
      <span style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.06em', color: 'var(--text-secondary)' }}>{sub}</span>
    </div>
  )
}

function UiSizeControl({ size, onChange }: { size: UiSize; onChange: (size: UiSize) => void }) {
  return (
    <div role="group" aria-label="UI size" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
      <div style={{ display: 'flex' }}>
        {UI_SIZES.map(option => {
          const active = option === size
          return (
            <button
              key={option}
              type="button"
              className="hud-menu-trigger"
              aria-pressed={active}
              title={`UI size ${option}`}
              onClick={() => onChange(option)}
              style={{
                background: active ? 'rgba(0,212,255,0.16)' : 'transparent',
                border: `1px solid ${active ? 'rgba(0,212,255,0.6)' : 'rgba(0,212,255,0.25)'}`,
                marginLeft: option === UI_SIZES[0] ? 0 : -1,
                color: active ? 'var(--text-cyan)' : 'var(--text-secondary)',
                fontFamily: 'inherit', fontSize: 'var(--fs-xs)', fontWeight: active ? 'bold' : 'normal',
                letterSpacing: '0.08em', padding: '4px 9px', cursor: 'pointer',
              }}
            >
              {option}
            </button>
          )
        })}
      </div>
    </div>
  )
}

const CLOCK_EDGE_GAP = 16

/** Centre of the clock: on the reactor axis when there is room, otherwise pushed clear of the logo and the right-hand controls. */
function useClockLeft(
  desired: number | null,
  header: React.RefObject<HTMLElement | null>,
  logo: React.RefObject<HTMLElement | null>,
  right: React.RefObject<HTMLElement | null>,
  clock: React.RefObject<HTMLElement | null>,
): number | null {
  const [left, setLeft] = useState<number | null>(desired)

  useLayoutEffect(() => {
    const headerEl = header.current, logoEl = logo.current, rightEl = right.current, clockEl = clock.current
    if (!headerEl || !logoEl || !rightEl || !clockEl) return
    const update = () => {
      const half = clockEl.offsetWidth / 2
      const target = desired ?? headerEl.clientWidth / 2
      const min = logoEl.getBoundingClientRect().right + half + CLOCK_EDGE_GAP
      const max = rightEl.getBoundingClientRect().left - half - CLOCK_EDGE_GAP
      setLeft(Math.max(min, Math.min(target, max)))
    }
    update()
    const observer = new ResizeObserver(update)
    ;[headerEl, logoEl, rightEl, clockEl].forEach(el => observer.observe(el))
    return () => observer.disconnect()
  }, [desired, header, logo, right, clock])

  return left
}

export function TopBar({ connected, mcpStatus, clockCenterX, uiSize, onUiSizeChange }: Props) {
  const netOnline = useBrowserOnline()
  const mcpOnline = mcpStatus.obsidian || mcpStatus.n8n || mcpStatus.github
  const [now, setNow] = useState(new Date())
  const headerRef = useRef<HTMLElement>(null)
  const logoRef = useRef<HTMLDivElement>(null)
  const rightRef = useRef<HTMLDivElement>(null)
  const clockRef = useRef<HTMLDivElement>(null)
  const clockLeft = useClockLeft(clockCenterX, headerRef, logoRef, rightRef, clockRef)

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const date = formatDate(now).toUpperCase()

  return (
    <header ref={headerRef} style={{
      position: 'relative',
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '0 1.5rem', height: TOP_BAR_HEIGHT, flexShrink: 0,
      borderBottom: '1px solid rgba(0,212,255,0.18)',
      background: 'rgba(0,10,25,0.97)',
    }}>
      {/* Logo */}
      <div ref={logoRef} style={{ display: 'flex', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 'calc(19.2px * var(--ui-scale))', letterSpacing: '0.35em', color: '#00D4FF', fontWeight: 'bold', lineHeight: 1, textShadow: '0 0 8px #00D4FF' }}>
            JARVIS
          </div>
          <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.18em', color: 'var(--text-secondary)' }}>
            AI AGENT MODEL
          </div>
        </div>
      </div>

      {/* Clock — centred on the reactor's vertical axis */}
      <div ref={clockRef} style={{
        position: 'absolute', top: '50%', left: clockLeft ?? clockCenterX ?? '50%',
        transform: 'translate(-50%, -50%)', textAlign: 'center', pointerEvents: 'none',
      }}>
        <div style={{ fontSize: 'calc(23.2px * var(--ui-scale))', letterSpacing: '0.12em', color: '#A0E8FF', lineHeight: 1 }}>{time}</div>
        <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.15em', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>{date}</div>
      </div>

      <div ref={rightRef} style={{ display: 'flex', alignItems: 'center', gap: '1.2rem' }}>
      {/* Status dots — 2×2 grid, next to SIGN OUT */}
      <div style={{ display: 'grid', gridTemplateColumns: 'auto auto', gap: '0.25rem 1rem' }}>
        <StatusDot label="CLAUDE"   sub="CONNECTED" online={connected} />
        <StatusDot label="OPENAI"   sub="CONNECTED" online={mcpStatus.openai} />
        <StatusDot label="MCP"      sub="ACTIVE"    online={mcpOnline} />
        <StatusDot label="NET"      sub={netOnline ? 'ONLINE' : 'OFFLINE'} online={netOnline} />
      </div>

      <UiSizeControl size={uiSize} onChange={onUiSizeChange} />

      {/* Sign out */}
      <button
        onClick={() => supabaseConfigured && supabase.auth.signOut()}
        style={{
          background: 'transparent',
          border: '1px solid rgba(255,51,102,0.4)',
          color: '#FF6680',
          fontFamily: 'monospace',
          fontSize: 'var(--fs-xs)',
          letterSpacing: '0.12em',
          padding: '4px 10px',
          cursor: 'pointer',
          transition: 'all 0.2s',
        }}
        onMouseEnter={e => {
          (e.currentTarget as HTMLButtonElement).style.borderColor = '#FF6680'
          ;(e.currentTarget as HTMLButtonElement).style.color = '#FF6680'
          ;(e.currentTarget as HTMLButtonElement).style.boxShadow = '0 0 8px rgba(255,51,102,0.3)'
        }}
        onMouseLeave={e => {
          (e.currentTarget as HTMLButtonElement).style.borderColor = 'rgba(255,51,102,0.4)'
          ;(e.currentTarget as HTMLButtonElement).style.color = '#FF6680'
          ;(e.currentTarget as HTMLButtonElement).style.boxShadow = 'none'
        }}
      >
        SIGN OUT
      </button>
      </div>
    </header>
  )
}
