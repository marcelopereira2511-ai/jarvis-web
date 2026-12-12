import type { CSSProperties, ReactNode } from 'react'
import type { Decision } from '../../types'
import { attributionFor } from '../../lib/sourceAttribution'

export const CYAN = '#00D4FF'
export const GREEN = '#00FF88'
export const YELLOW = '#FFD700'
export const RED = '#FF6680'
export const BLUE = '#0066FF'
export const BORDER = '1px solid rgba(0,212,255,0.15)'

const DECISION_COLORS: Record<Decision, string> = {
  ACCEPTED: GREEN,
  REVIEW: YELLOW,
  REJECTED: RED,
  PENDING: CYAN,
}

export function decisionColor(decision: Decision): string {
  return DECISION_COLORS[decision] ?? '#A0E8FF'
}

export const inputStyle: CSSProperties = {
  width: '100%', background: 'rgba(0,212,255,0.06)', border: '1px solid rgba(0,212,255,0.3)',
  color: '#A0E8FF', fontSize: 'var(--fs-sm)', padding: '0.5rem 0.7rem', fontFamily: 'inherit', outline: 'none',
}

export const selectStyle: CSSProperties = { ...inputStyle, cursor: 'pointer' }

export function actionButtonStyle(color: string, disabled?: boolean): CSSProperties {
  return {
    background: `${color}18`, border: `1px solid ${color}60`, color,
    fontSize: 'var(--fs-sm)', letterSpacing: '0.05em', padding: '0.5rem 1.2rem',
    cursor: disabled ? 'default' : 'pointer', fontFamily: 'inherit', opacity: disabled ? 0.55 : 1,
  }
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.2em', color: 'var(--text-cyan-secondary)', borderBottom: BORDER, paddingBottom: '0.3rem' }}>
      {children}
    </div>
  )
}

export function FieldGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', letterSpacing: '0.12em', marginBottom: '0.35rem' }}>{label}</div>
      {children}
    </div>
  )
}

export function DecisionBadge({ decision }: { decision: Decision }) {
  const color = decisionColor(decision)
  return (
    <span style={{
      fontSize: 'var(--fs-xs)', letterSpacing: '0.08em', color,
      background: `${color}18`, border: `1px solid ${color}40`, padding: '0.15rem 0.4rem', borderRadius: 2,
    }}>
      {decision}
    </span>
  )
}

export function ErrorBanner({ message, code }: { message: string; code?: string }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: '0.6rem', marginBottom: '1rem',
      fontSize: 'var(--fs-sm)', lineHeight: 1.5, color: RED,
      background: 'rgba(255,51,102,0.08)', border: '1px solid rgba(255,51,102,0.35)',
      padding: '0.7rem 0.9rem',
    }}>
      <span style={{ flexShrink: 0 }}>⚠</span>
      <span>{code ? `[${code}] ` : ''}{message}</span>
    </div>
  )
}

export function WarningBanner({ message }: { message: string }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: '0.6rem', marginBottom: '1rem',
      fontSize: 'var(--fs-sm)', lineHeight: 1.5, color: YELLOW,
      background: 'rgba(255,215,0,0.08)', border: '1px solid rgba(255,215,0,0.35)',
      padding: '0.7rem 0.9rem',
    }}>
      <span style={{ flexShrink: 0 }}>⚠</span>
      <span>{message}</span>
    </div>
  )
}

/** Every inbound opportunity must show its source's credit (see lib/sourceAttribution.ts) and a
 *  link to the original listing; never republish a listing as our own content. Renders nothing for
 *  sources that need no credit (outbound). */
export function SourceAttribution({ sourceType, originalUrl }: { sourceType: string; originalUrl: string | null }) {
  const attribution = attributionFor(sourceType)
  if (!attribution) return null
  const creditHref = attribution.creditHref(originalUrl)
  const credit = `Source: ${attribution.label}`
  const creditStyle = { color: YELLOW, border: `1px solid ${YELLOW}40`, background: `${YELLOW}18`, padding: '0.1rem 0.35rem', borderRadius: 2 }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
      {creditHref ? (
        <a href={creditHref} target="_blank" rel="noreferrer" style={{ ...creditStyle, textDecoration: 'none' }}>{credit} ↗</a>
      ) : (
        <span style={creditStyle}>{credit}</span>
      )}
      {originalUrl && (
        <a href={originalUrl} target="_blank" rel="noreferrer" style={{ color: CYAN }}>
          Original listing ↗
        </a>
      )}
    </span>
  )
}
