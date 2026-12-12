import type { VoiceState } from '../hooks/useVoice'
import { BOTTOM_BAR_HEIGHT } from '../lib/layout'

interface Props {
  currentModel: string
  voiceState: VoiceState
  requests: number
  studioOpen: boolean
  onOpenStudio: () => void
}

const VOICE_COLOR: Record<VoiceState, string> = {
  idle:       '#78ADC2',
  listening:  '#00D4FF',
  recording:  '#00FF88',
  processing: '#FFD700',
  responding: '#4D94FF',
}

function Segment({ icon, label, value, valueColor }: { icon: string; label: string; value: string; valueColor: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <span style={{ color: 'var(--text-secondary)' }}>{icon}</span>
      <div>
        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>{label}</div>
        <div style={{ color: valueColor }}>{value}</div>
      </div>
    </div>
  )
}

export function BottomBar({ currentModel, voiceState, requests, studioOpen, onOpenStudio }: Props) {
  return (
    <footer style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-evenly',
      height: BOTTOM_BAR_HEIGHT, flexShrink: 0,
      borderTop: '1px solid rgba(0,212,255,0.15)',
      background: 'rgba(0,10,20,0.95)',
      fontSize: 'var(--fs-sm)', letterSpacing: '0.15em',
    }}>
      <Segment icon="⚙" label="SYSTEM" value="ALL SYSTEMS NOMINAL" valueColor="#00FF88" />
      <div style={{ width: 1, height: '60%', background: 'rgba(0,212,255,0.2)' }} />
      <Segment icon="AI" label="MODEL" value={currentModel} valueColor="#00D4FF" />
      <div style={{ width: 1, height: '60%', background: 'rgba(0,212,255,0.2)' }} />
      <Segment icon="🎤" label="VOICE" value={voiceState.toUpperCase()} valueColor={VOICE_COLOR[voiceState]} />
      <div style={{ width: 1, height: '60%', background: 'rgba(0,212,255,0.2)' }} />
      <Segment icon="#" label="REQUESTS" value={String(requests)} valueColor="#A0E8FF" />
      <div style={{ width: 1, height: '60%', background: 'rgba(0,212,255,0.2)' }} />
      <button
        onClick={onOpenStudio}
        style={{
          background: studioOpen ? 'rgba(0,212,255,0.1)' : 'transparent',
          border: `1px solid ${studioOpen ? '#00D4FF' : 'rgba(0,212,255,0.3)'}`,
          color: studioOpen ? '#00D4FF' : '#A0E8FF',
          fontSize: 'var(--fs-xs)',
          letterSpacing: '0.2em',
          padding: '0.28rem 0.85rem',
          cursor: 'pointer',
          fontFamily: 'inherit',
          transition: 'all 0.15s',
          boxShadow: studioOpen ? '0 0 8px rgba(0,212,255,0.2)' : 'none',
        }}
      >
        {'</>'} CODE STUDIO
      </button>
    </footer>
  )
}
