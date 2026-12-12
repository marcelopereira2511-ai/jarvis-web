import type { SecurityAlertEvent } from '../types'

interface Props {
  alert: SecurityAlertEvent
  onBlock: (ip: string, hours: number | null) => void
  onDismiss: () => void
}

const TYPE_LABELS: Record<SecurityAlertEvent['type'], string> = {
  suspicious: 'SUSPICIOUS',
  attack: 'ATTACK',
  brute_force: 'BRUTE_FORCE',
  scan: 'SCAN',
  auto_ban: 'AUTO_BAN',
}

const TYPE_COLORS: Record<SecurityAlertEvent['type'], string> = {
  suspicious: '#FF6680',
  attack: '#FF6680',
  brute_force: '#FF6680',
  scan: '#FFD700',
  auto_ban: '#FF6680',
}

let styleInjected = false

function injectFlashStyle(): void {
  if (styleInjected) return
  styleInjected = true
  const style = document.createElement('style')
  style.textContent = `@keyframes jarvis-flash { 0%,100%{opacity:1} 50%{opacity:0.4} }`
  document.head.appendChild(style)
}

export function SecurityAlert({ alert, onBlock, onDismiss }: Props) {
  injectFlashStyle()

  const borderColor = TYPE_COLORS[alert.type] ?? '#FF6680'
  const typeLabel = TYPE_LABELS[alert.type] ?? alert.type.toUpperCase()
  const isAutoban = !alert.requires_confirmation

  const formattedTime = (() => {
    try {
      return new Date(alert.timestamp).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    } catch {
      return alert.timestamp
    }
  })()

  return (
    <div style={{
      background: '#050A14',
      border: `1px solid ${borderColor}`,
      borderLeft: `3px solid ${borderColor}`,
      padding: '0.6rem 0.75rem',
      fontFamily: 'monospace',
      fontSize: 'var(--fs-sm)',
      color: '#E0E8FF',
      position: 'relative',
      animation: 'jarvis-flash 1.5s ease-in-out 3',
    }}>
      {/* Header row */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
        <span style={{
          fontSize: 'var(--fs-xs)',
          color: borderColor,
          background: `${borderColor}18`,
          border: `1px solid ${borderColor}50`,
          padding: '0.1rem 0.35rem',
          letterSpacing: '0.08em',
          flexShrink: 0,
        }}>
          {typeLabel}
        </span>
        <span style={{ color: borderColor, fontWeight: 'bold', letterSpacing: '0.05em' }}>
          {alert.ip}
        </span>
      </div>

      {/* Details */}
      <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', marginBottom: '0.3rem' }}>
        {alert.details}
      </div>

      {/* Action taken (auto_ban) */}
      {isAutoban && (
        <div style={{ marginBottom: '0.35rem' }}>
          <span style={{
            color: '#FFD700',
            fontSize: 'var(--fs-sm)',
            letterSpacing: '0.06em',
            fontWeight: 'bold',
          }}>
            BLOQUEADO AUTOMATICAMENTE
          </span>
          {alert.action_taken && (
            <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginLeft: '0.4rem' }}>
              — {alert.action_taken}
            </span>
          )}
        </div>
      )}

      {/* Confirmation buttons */}
      {alert.requires_confirmation && (
        <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.25rem' }}>
          <button
            onClick={() => onBlock(alert.ip, 1)}
            style={{
              background: '#FF336618',
              border: '1px solid #FF3366',
              color: '#FF6680',
              fontSize: 'var(--fs-xs)',
              letterSpacing: '0.1em',
              padding: '0.25rem 0.6rem',
              cursor: 'pointer',
              fontFamily: 'monospace',
            }}
          >
            BLOQUEAR
          </button>
          <button
            onClick={onDismiss}
            style={{
              background: 'transparent',
              border: '1px solid rgba(160,200,224,0.3)',
              color: 'var(--text-secondary)',
              fontSize: 'var(--fs-xs)',
              letterSpacing: '0.1em',
              padding: '0.25rem 0.6rem',
              cursor: 'pointer',
              fontFamily: 'monospace',
            }}
          >
            IGNORAR
          </button>
        </div>
      )}

      {/* Timestamp */}
      <div style={{
        position: 'absolute',
        bottom: '0.4rem',
        right: '0.6rem',
        fontSize: 'var(--fs-xs)',
        color: 'var(--text-secondary)',
      }}>
        {formattedTime}
      </div>
    </div>
  )
}
