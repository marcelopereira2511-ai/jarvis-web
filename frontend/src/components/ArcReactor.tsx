import type { SystemState } from '../types'

interface Props {
  state: SystemState
  size?: number
}

function arc(cx: number, cy: number, r: number, startDeg: number, sweepDeg: number): string {
  const rad = (d: number) => (d * Math.PI) / 180
  const sx = cx + r * Math.cos(rad(startDeg))
  const sy = cy + r * Math.sin(rad(startDeg))
  const ex = cx + r * Math.cos(rad(startDeg + sweepDeg))
  const ey = cy + r * Math.sin(rad(startDeg + sweepDeg))
  const large = sweepDeg > 180 ? 1 : 0
  return `M ${sx} ${sy} A ${r} ${r} 0 ${large} 1 ${ex} ${ey}`
}

export function ArcReactor({ state, size = 220 }: Props) {
  const isListening  = state === 'listening'
  const isProcessing = state === 'processing'
  const isResponding = state === 'responding'
  const isError      = state === 'error'
  const isActive     = state !== 'standby'

  const accent = isError ? '#FF3366' : '#00D4FF'
  const mid    = isProcessing ? '#0066FF' : '#00D4FF'
  const o      = `100px 100px`  // transform-origin for viewBox 200×200

  // 270° arc starting from top-right (−60°) going clockwise
  const brightArc = arc(100, 100, 82, -90, 270)

  return (
    <svg width={size} height={size} viewBox="0 0 200 200" style={{ overflow: 'visible', display: 'block' }}>
      <defs>
        <filter id="glow-sm">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <filter id="glow-md">
          <feGaussianBlur stdDeviation="6" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <filter id="glow-lg">
          <feGaussianBlur stdDeviation="12" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <radialGradient id="core-grad" cx="50%" cy="50%" r="50%">
          <stop offset="0%"   stopColor={accent} stopOpacity="0.9" />
          <stop offset="100%" stopColor={mid}    stopOpacity="0.1" />
        </radialGradient>
      </defs>

      {/* === Background === */}
      <circle cx="100" cy="100" r="98" fill="rgba(0,6,18,0.97)" />

      {/* === Outermost tick ring === */}
      {Array.from({ length: 36 }, (_, i) => {
        const a = (i * 10 * Math.PI) / 180
        const r1 = 95, r2 = i % 3 === 0 ? 89 : 92
        return (
          <line key={i}
            x1={100 + r1 * Math.cos(a)} y1={100 + r1 * Math.sin(a)}
            x2={100 + r2 * Math.cos(a)} y2={100 + r2 * Math.sin(a)}
            stroke={accent} strokeWidth="1" opacity="0.35"
          />
        )
      })}

      {/* === Outer dashed ring — slow spin === */}
      <circle cx="100" cy="100" r="88"
        fill="none" stroke={accent} strokeWidth="1" opacity="0.3"
        strokeDasharray="5 8"
        className="arc-spin"
        style={{ transformOrigin: o }}
      />

      {/* === 270° bright arc — the energy ring === */}
      <path d={brightArc}
        fill="none" stroke={accent} strokeWidth="3" opacity="0.9"
        strokeLinecap="round"
        filter="url(#glow-md)"
        className={isProcessing ? 'arc-spin-fast' : isActive ? 'arc-spin' : ''}
        style={{ transformOrigin: o }}
      />
      {/* Thin base circle under the arc */}
      <circle cx="100" cy="100" r="82"
        fill="none" stroke={accent} strokeWidth="0.5" opacity="0.2"
      />

      {/* === Mid dashed ring — counter-spin === */}
      <circle cx="100" cy="100" r="70"
        fill="none" stroke={mid} strokeWidth="1.5" opacity="0.5"
        strokeDasharray="7 6"
        className={isProcessing ? 'arc-spin-fast' : 'arc-spin'}
        style={{ transformOrigin: o, animationDirection: 'reverse' }}
      />

      {/* === Inner solid ring === */}
      <circle cx="100" cy="100" r="56"
        fill="none" stroke={accent} strokeWidth="1.5" opacity="0.6"
        filter="url(#glow-sm)"
        className={isListening || isResponding ? 'arc-pulse' : ''}
      />

      {/* === Core ring === */}
      <circle cx="100" cy="100" r="40"
        fill="rgba(0,10,35,0.95)"
        stroke={accent} strokeWidth="2" opacity="0.8"
        filter="url(#glow-sm)"
        className={isActive ? 'arc-pulse' : ''}
      />

      {/* === Radial core glow === */}
      <circle cx="100" cy="100" r="36"
        fill="url(#core-grad)" opacity={isProcessing ? 0.5 : 0.25}
        className={isActive ? 'arc-pulse' : ''}
        filter="url(#glow-md)"
      />

      {/* === Triangle pointing UP === */}
      <polygon
        points="100,72  121,116  79,116"
        fill="none" stroke={accent} strokeWidth="1.5" opacity="0.95"
        filter="url(#glow-sm)"
      />
      {/* Inner triangle (thinner) */}
      <polygon
        points="100,80  115,110  85,110"
        fill="rgba(0,212,255,0.08)"
        stroke={accent} strokeWidth="0.5" opacity="0.5"
      />

      {/* === Center hot dot === */}
      <circle cx="100" cy="100" r={isProcessing ? 13 : 9}
        fill={accent}
        opacity={isProcessing ? 0.95 : isActive ? 0.8 : 0.55}
        filter="url(#glow-lg)"
        className={isActive ? 'arc-pulse' : ''}
      />

      {/* === Cardinal dots at outer ring === */}
      {[0, 90, 180, 270].map(deg => {
        const a = (deg * Math.PI) / 180
        return (
          <circle key={deg}
            cx={100 + 88 * Math.cos(a)} cy={100 + 88 * Math.sin(a)}
            r="3" fill={accent} opacity="0.7"
            filter="url(#glow-sm)"
          />
        )
      })}
    </svg>
  )
}
