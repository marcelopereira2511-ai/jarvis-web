import { useEffect, useState, useRef, type ReactNode } from 'react'
import { ArcReactor } from './ArcReactor'
import type { SystemState, FileAttachment, ModelCatalog, ModelOption, ModelOverride } from '../types'
import { ModelSelector } from './ModelSelector'
import { ManusLogo } from './ManusLogo'
import { uiScaleFactor, type UiSize } from '../hooks/useUiScale'
import type { VoiceState, TranscriptResult } from '../hooks/useVoice'

export interface LogEntry extends TranscriptResult {
  receivedAt: string
}

type ModelChoice = 'auto' | 'claude_sonnet_self' | 'gpt_4o_mini'
type McpChoice = 'none' | 'mcp_github' | 'mcp_supabase' | 'mcp_n8n' | 'manus_api'

interface Props {
  systemState: SystemState
  voiceState: VoiceState
  log: LogEntry[]
  error: string | null
  onStart: () => void
  onStop: () => void
  onSendText?: (text: string, attachments?: FileAttachment[], forcedExecutor?: string, forcedModel?: ModelOverride) => Promise<void>
  lastLatencyMs?: number | null
  totalTokens: number
  requests: number
  /** Rendered in its own column to the right of the reactor (the Lead Pipeline orb). */
  orbSlot?: ReactNode
  modelCatalog: ModelCatalog | null
  modelCatalogError: string | null
  /** The model picked in the ANTHROPIC / OPENAI / OTHER MODELS dropdowns (chat + voice). */
  modelOverride: ModelOption | null
  onModelOverrideChange: (option: ModelOption | null) => void
  /** Viewport x of the reactor's vertical axis — the TopBar centres the clock on it. */
  onReactorCenterXChange?: (x: number) => void
  uiSize: UiSize
}

const REACTOR_SIZE = 300

// The orb stays in its own column only while that column can keep the orb at full size
// (ORB_FULL_SIZE + its 8 px gap, on both sides of the reactor so the reactor stays centred).
// The stat boxes grow with the UI size; STAT_BOX_WIDTH is measured at scale 1.
const ORB_FULL_SIZE = 150
const ORB_GAP = 8
const STAT_BOX_WIDTH = 100
const STAGE_MEDIUM_MIN = 480
type StageMode = 'wide' | 'medium' | 'narrow'

function stageModeFor(width: number, scale: number): StageMode {
  const wideMin = REACTOR_SIZE + 2 * (STAT_BOX_WIDTH * scale + ORB_FULL_SIZE + ORB_GAP)
  if (width >= wideMin) return 'wide'
  return width >= STAGE_MEDIUM_MIN ? 'medium' : 'narrow'
}

const STATE_COLOR: Record<SystemState, string> = {
  standby:    '#78ADC2',
  listening:  '#00D4FF',
  processing: '#FFD700',
  responding: '#4D94FF',
  error:      '#FF6680',
}

const WAVE_L = [3, 5, 10, 18, 26, 16, 30, 22, 14, 7, 11, 20, 28, 18, 9, 5, 13, 24, 20, 12]
const WAVE_R = [10, 22, 28, 16, 8, 14, 24, 18, 6, 12, 26, 20, 10, 18, 28, 14, 6, 20, 16, 8]

const MODEL_OPTIONS: { value: ModelChoice; label: string; color: string }[] = [
  { value: 'auto',              label: 'AUTO (ROUTE)',  color: '#78ADC2' },
  { value: 'claude_sonnet_self', label: 'SONNET',       color: '#00D4FF' },
  { value: 'gpt_4o_mini',      label: 'GPT-4o-MINI',   color: '#00FF88' },
]

const MCP_OPTIONS: { value: McpChoice; label: string; color: string; icon?: 'manus' }[] = [
  { value: 'none',         label: 'NONE',     color: '#78ADC2' },
  { value: 'mcp_github',   label: 'GITHUB',   color: '#E8E8E8' },
  { value: 'mcp_supabase', label: 'SUPABASE', color: '#3ECF8E' },
  { value: 'mcp_n8n',      label: 'N8N',      color: '#FF6B35' },
  { value: 'manus_api',    label: 'MANUS',    color: '#9A8BFF', icon: 'manus' as const },
]

function WaveformBar({ h, active, delay }: { h: number; active: boolean; delay: string }) {
  return (
    <div
      className={active ? 'waveform-bar' : ''}
      style={{
        width: 4,
        height: active ? undefined : `${h * 0.2 + 2}px`,
        background: '#00D4FF',
        borderRadius: 2,
        opacity: active ? 0.75 : 0.18,
        flexShrink: 0,
        animationDelay: delay,
      }}
    />
  )
}

interface DropdownProps<T extends string> {
  options: { value: T; label: string; color: string; icon?: 'manus' }[]
  value: T
  onChange: (v: T) => void
  label: string
  open: boolean
  onToggle: () => void
  dropdownRef: React.RefObject<HTMLDivElement | null>
}

function Dropdown<T extends string>({ options, value, onChange, label, open, onToggle, dropdownRef }: DropdownProps<T>) {
  const current = options.find(o => o.value === value)
  const isActive = current !== undefined && value !== options[0].value

  return (
    <div ref={dropdownRef} style={{ position: 'relative' }}>
      <button
        className="hud-menu-trigger"
        onClick={onToggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          background: isActive && current ? `${current.color}18` : 'transparent',
          border: `1px solid ${isActive && current ? current.color : 'rgba(0,212,255,0.2)'}`,
          color: isActive && current ? current.color : '#A0E8FF',
          fontSize: 'var(--fs-xs)',
          letterSpacing: '0.15em',
          padding: '0.2rem 0.5rem',
          cursor: 'pointer',
          fontFamily: 'inherit',
          display: 'flex', alignItems: 'center', gap: '0.3rem',
          transition: 'all 0.15s',
          boxShadow: isActive && current ? `0 0 6px ${current.color}40` : 'none',
        }}
      >
        <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>{label}:</span>
        {current?.icon === 'manus' && <ManusLogo size={14} color={isActive ? current.color : '#A0E8FF'} />}
        <span>{current ? current.label : '—'}</span>
        <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>▾</span>
      </button>

      {open && (
        <div style={{
          position: 'absolute', top: '100%', left: 0, zIndex: 100,
          background: 'rgba(2,8,22,0.98)',
          border: '1px solid rgba(0,212,255,0.2)',
          boxShadow: '0 4px 20px rgba(0,0,0,0.6)',
          minWidth: '140px',
          marginTop: '3px',
        }}>
          {options.map(opt => (
            <button
              key={opt.value}
              className="hud-menu-item"
              onClick={() => { onChange(opt.value); onToggle() }}
              style={{
                display: 'flex', alignItems: 'center', gap: '0.5rem',
                width: '100%',
                background: value === opt.value ? `${opt.color}12` : 'transparent',
                border: 'none',
                borderLeft: `2px solid ${value === opt.value ? opt.color : 'transparent'}`,
                color: value === opt.value ? opt.color : '#A0E8FF',
                fontSize: 'var(--fs-xs)',
                letterSpacing: '0.12em',
                padding: '0.45rem 0.75rem',
                cursor: 'pointer',
                fontFamily: 'inherit',
                textAlign: 'left',
              }}
            >
              <span style={{ opacity: value === opt.value ? 1 : 0, fontSize: 'var(--fs-xs)', flexShrink: 0 }}>✓</span>
              {opt.icon === 'manus' && <ManusLogo size={14} color={value === opt.value ? opt.color : '#A0E8FF'} />}
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function CenterPanel({ systemState, voiceState, log, error, onStart, onStop, onSendText, lastLatencyMs, totalTokens, requests, orbSlot, onReactorCenterXChange, uiSize, modelCatalog, modelCatalogError, modelOverride, onModelOverrideChange }: Props) {
  const reactorRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageMode, setStageMode] = useState<StageMode>('wide')

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = () => setStageMode(stageModeFor(el.getBoundingClientRect().width, uiScaleFactor(uiSize)))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [uiSize])

  useEffect(() => {
    const el = reactorRef.current
    if (!el || !onReactorCenterXChange) return
    const report = () => {
      const rect = el.getBoundingClientRect()
      onReactorCenterXChange(rect.left + rect.width / 2)
    }
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    if (el.parentElement) observer.observe(el.parentElement)
    window.addEventListener('resize', report)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [onReactorCenterXChange])
  const isActive   = voiceState !== 'idle'
  const waveActive = voiceState === 'recording' || voiceState === 'listening'
  const isTyping   = voiceState === 'processing'
  const color      = STATE_COLOR[systemState]

  const [uptime, setUptime] = useState(0)
  const [chatInput, setChatInput] = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [attachments, setAttachments] = useState<FileAttachment[]>([])
  const [selectedModel, setSelectedModel] = useState<ModelChoice>('auto')
  const [selectedMcp, setSelectedMcp] = useState<McpChoice>('none')
  const [modelOpen, setModelOpen] = useState(false)
  const [mcpOpen, setMcpOpen] = useState(false)
  const chatInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const modelRef = useRef<HTMLDivElement>(null)
  const mcpRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const t = setInterval(() => setUptime(s => s + 1), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!modelOpen && !mcpOpen) return
    function handleClick(e: MouseEvent) {
      if (modelOpen && modelRef.current && !modelRef.current.contains(e.target as Node)) {
        setModelOpen(false)
      }
      if (mcpOpen && mcpRef.current && !mcpRef.current.contains(e.target as Node)) {
        setMcpOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [modelOpen, mcpOpen])

  function readFileAsAttachment(file: File): Promise<FileAttachment> {
    return new Promise((resolve, reject) => {
      const mimeType = file.type || 'application/octet-stream'
      if (mimeType.startsWith('image/')) {
        const reader = new FileReader()
        reader.onload = (e) => resolve({ name: file.name, mimeType, data: e.target?.result as string, type: 'image', previewUrl: e.target?.result as string })
        reader.onerror = reject
        reader.readAsDataURL(file)
      } else if (mimeType === 'application/pdf') {
        const reader = new FileReader()
        reader.onload = (e) => {
          const buffer = e.target?.result as ArrayBuffer
          const bytes = new Uint8Array(buffer)
          let binary = ''
          for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i])
          resolve({ name: file.name, mimeType, data: btoa(binary), type: 'pdf' })
        }
        reader.onerror = reject
        reader.readAsArrayBuffer(file)
      } else {
        const reader = new FileReader()
        reader.onload = (e) => resolve({ name: file.name, mimeType, data: e.target?.result as string, type: 'text' })
        reader.onerror = reject
        reader.readAsText(file)
      }
    })
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    if (files.length === 0) return
    const parsed = await Promise.all(files.map(readFileAsAttachment))
    setAttachments(prev => [...prev, ...parsed].slice(0, 5))
    e.target.value = ''
  }

  // An MCP (or Manus) keeps its own fixed model; otherwise a catalog pick wins over MODEL.
  const mcpActive = selectedMcp !== 'none'
  const activeOverride = !mcpActive ? modelOverride : null
  const activeForcedExecutor: string | undefined =
    mcpActive ? selectedMcp :
    activeOverride ? undefined :
    selectedModel !== 'auto' ? selectedModel :
    undefined
  const mcpLabel = MCP_OPTIONS.find(o => o.value === selectedMcp)?.label
  const activeModelLabel = mcpActive
    ? `MCP ACTIVE: FIXED MODEL (${mcpLabel})`
    : activeOverride
      ? activeOverride.name
      : MODEL_OPTIONS.find(o => o.value === selectedModel)?.label ?? 'AUTO (ROUTE)'

  function chooseModel(choice: ModelChoice) {
    setSelectedModel(choice)
    onModelOverrideChange(null)
  }

  function chooseCatalogModel(option: ModelOption) {
    setSelectedModel('auto')
    onModelOverrideChange(option)
  }

  const handleSend = async () => {
    const text = chatInput.trim()
    if ((!text && attachments.length === 0) || chatLoading || !onSendText) return
    const toSend = [...attachments]
    setChatInput('')
    setAttachments([])
    setChatLoading(true)
    try {
      await onSendText(
        text,
        toSend.length > 0 ? toSend : undefined,
        activeForcedExecutor,
        activeOverride ? { provider: activeOverride.provider, model_id: activeOverride.model_id } : undefined,
      )
    } catch {
      // error surfaced via transcript
    } finally {
      setChatLoading(false)
      chatInputRef.current?.focus()
    }
  }

  const fmtUptime = `${String(Math.floor(uptime / 60)).padStart(2, '0')}:${String(uptime % 60).padStart(2, '0')}`
  const fmtTokens = totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}K` : String(totalTokens)

  return (
    <main style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      padding: '1.25rem 1.5rem', gap: '0.8rem',
      background: 'rgba(0,8,22,0.4)', overflowY: 'auto',
    }}>

      {/* State label */}
      <div style={{
        fontSize: 'var(--fs-lg)', letterSpacing: '0.35em', fontWeight: 'bold',
        color, textShadow: `0 0 10px ${color}`,
      }}>
        {systemState.toUpperCase()}
        {error && <span style={{ color: '#FF6680', marginLeft: '1rem' }}>{error}</span>}
      </div>

      {/* Reactor + stats grid. With the orb, two equal outer columns keep the reactor on the
          panel's centre line; the orb sits in the right one, against the column edge. */}
      <div
        ref={stageRef}
        className="hud-stage"
        data-orb={orbSlot ? 'true' : 'false'}
        data-mode={orbSlot ? stageMode : 'wide'}
        style={{ ['--reactor-size' as string]: `${REACTOR_SIZE}px` }}
      >
        <StatBox area="tl" label="API LATENCY" value={lastLatencyMs != null ? String(lastLatencyMs) : '—'} unit={lastLatencyMs != null ? 'ms' : undefined} />
        <StatBox area="tr" label="CONTEXT" value={fmtTokens} unit="tok" />
        <StatBox area="bl" label="UPTIME" value={fmtUptime} />
        <StatBox area="br" label="REQUESTS" value={String(requests)} />

        <div ref={reactorRef} className="hud-stage-reactor" style={{ gridArea: 'center', display: 'flex', justifyContent: 'center' }}>
          <ArcReactor state={systemState} size={REACTOR_SIZE} />
        </div>

        {orbSlot && (
          <div className="hud-orb-slot">
            {orbSlot}
          </div>
        )}
      </div>

      {/* Conversation transcript */}
      <div style={{ width: '100%', borderTop: '1px solid rgba(0,212,255,0.15)', paddingTop: '0.5rem' }}>

        {/* Header with model/MCP selectors */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.6rem', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 'var(--fs-sm)', letterSpacing: '0.25em', color: 'var(--text-cyan-secondary)' }}>
            CONVERSATION TRANSCRIPT
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <Dropdown
              options={MODEL_OPTIONS}
              value={activeOverride ? 'catalog' as ModelChoice : selectedModel}
              onChange={chooseModel}
              label="MODEL"
              open={modelOpen}
              onToggle={() => { setModelOpen(o => !o); setMcpOpen(false) }}
              dropdownRef={modelRef}
            />
            <Dropdown
              options={MCP_OPTIONS}
              value={selectedMcp}
              onChange={setSelectedMcp}
              label="MCP"
              open={mcpOpen}
              onToggle={() => { setMcpOpen(o => !o); setModelOpen(false) }}
              dropdownRef={mcpRef}
            />
            <ModelSelector
              catalog={modelCatalog}
              catalogError={modelCatalogError}
              selected={activeOverride}
              onSelect={chooseCatalogModel}
              locked={mcpActive}
            />
          </div>
        </div>

        {/* Active model — always shown */}
        {(
          <div style={{
            display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
            background: 'rgba(0,212,255,0.06)',
            border: '1px solid rgba(0,212,255,0.2)',
            padding: '0.15rem 0.5rem',
            fontSize: 'var(--fs-xs)', letterSpacing: '0.15em',
            color: '#00D4FF', marginBottom: '0.4rem',
          }}>
            <span style={{
              width: 5, height: 5, borderRadius: '50%',
              background: '#00D4FF', display: 'inline-block',
              boxShadow: '0 0 4px #00D4FF',
            }} />
            <span style={{ color: activeOverride?.expensive ? '#FF8C00' : undefined }}>ACTIVE MODEL: {activeModelLabel}</span>
          </div>
        )}

        <div style={{
          maxHeight: '220px', overflowY: 'auto',
          display: 'flex', flexDirection: 'column', gap: '0.6rem',
        }}>
          {isTyping && (
            <div style={{ fontSize: 'var(--fs-md)', color: 'var(--text-cyan-secondary)' }}>
              <span className="typing-dots">PROCESSING</span>
            </div>
          )}
          {log.map((r, i) => (
            <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
              <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-secondary)' }}>[{r.receivedAt}]</span>
              <p style={{ fontSize: 'var(--fs-lg)', color: '#A0E8FF', margin: 0, paddingLeft: '0.5rem' }}>
                <span style={{ color: '#78ADC2' }}>YOU: </span>{r.rawText}
              </p>
              {r.response && (
                <p style={{
                  fontSize: 'var(--fs-lg)', color: '#00D4FF', margin: 0,
                  paddingLeft: '0.5rem', borderLeft: '2px solid rgba(0,212,255,0.4)',
                }}>
                  <span style={{ color: '#00FF88' }}>JARVIS: </span>{r.response}
                </p>
              )}
              {r.costUsd != null && r.costUsd > 0 && (
                <div style={{ fontSize: 'var(--fs-xs)', color: '#FFD700', paddingLeft: '0.5rem' }}>
                  → CLAUDE SONNET &nbsp; ${r.costUsd.toFixed(6)}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Waveform + mic button */}
      <div style={{ width: '100%', marginTop: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 2 }}>
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 2 }}>
            {WAVE_L.map((h, i) => (
              <WaveformBar key={i} h={h} active={waveActive} delay={`${(WAVE_L.length - i) * 0.05}s`} />
            ))}
          </div>

          <button
            onClick={isActive ? onStop : onStart}
            style={{
              width: 64, height: 64, borderRadius: '50%', flexShrink: 0,
              background: 'rgba(0,212,255,0.08)',
              border: `2px solid ${isActive ? color : '#00D4FF'}`,
              boxShadow: isActive ? `0 0 16px ${color}, inset 0 0 10px rgba(0,212,255,0.1)` : '0 0 8px rgba(0,212,255,0.3)',
              cursor: 'pointer', color: isActive ? color : '#00D4FF',
              fontSize: 'calc(20.8px * var(--ui-scale))', display: 'flex', alignItems: 'center', justifyContent: 'center',
              transition: 'all 0.2s',
            }}
          >
            🎤
          </button>

          <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 2 }}>
            {WAVE_R.map((h, i) => (
              <WaveformBar key={i} h={h} active={waveActive} delay={`${i * 0.05}s`} />
            ))}
          </div>
        </div>

        <div style={{
          display: 'flex', justifyContent: 'space-between',
          fontSize: 'var(--fs-sm)', letterSpacing: '0.1em', marginTop: '0.4rem',
        }}>
          <span style={{ color: waveActive ? '#00D4FF' : '#78ADC2' }}>
            VOICE STATUS: {waveActive ? 'ACTIVE' : 'STANDBY'}
          </span>
          <span style={{ color: log.some(r => r.wakeWord) ? '#00FF88' : '#78ADC2' }}>
            WAKE WORD: {log.some(r => r.wakeWord) ? 'ACTIVATED' : 'WAITING'}
          </span>
        </div>
      </div>

      {/* Chat input */}
      <div style={{ width: '100%', borderTop: '1px solid rgba(0,212,255,0.1)', paddingTop: '0.6rem' }}>
        <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.22em', color: 'var(--text-cyan-secondary)', marginBottom: '0.45rem' }}>
          TEXT COMMAND
        </div>

        {attachments.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginBottom: '0.4rem' }}>
            {attachments.map((att, i) => (
              <div key={i} style={{
                display: 'flex', alignItems: 'center', gap: '0.3rem',
                background: 'rgba(0,212,255,0.06)',
                border: '1px solid rgba(0,212,255,0.2)',
                padding: '0.2rem 0.5rem',
                fontSize: 'var(--fs-xs)', color: '#A0E8FF',
              }}>
                <span style={{ color: 'var(--text-secondary)' }}>
                  {att.type === 'image' ? '🖼' : att.type === 'pdf' ? 'PDF' : 'TXT'}
                </span>
                <span style={{ maxWidth: 100, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {att.name}
                </span>
                <button
                  onClick={() => setAttachments(prev => prev.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', color: '#FF6680', cursor: 'pointer', padding: 0, fontSize: 'var(--fs-xs)', lineHeight: 1 }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={chatLoading}
            title="Attach file"
            style={{
              background: 'transparent',
              border: '1px solid rgba(0,212,255,0.2)',
              color: attachments.length > 0 ? '#00D4FF' : 'var(--text-tertiary)',
              fontSize: 'var(--fs-lg)',
              padding: '0 0.55rem',
              cursor: 'pointer',
              flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            📎
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="*/*"
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />

          <input
            ref={chatInputRef}
            type="text"
            value={chatInput}
            onChange={e => setChatInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleSend() }}
            placeholder={activeForcedExecutor
              ? `Command via ${activeForcedExecutor.replace(/_/g, ' ')}...`
              : 'Type a command...'}
            disabled={chatLoading}
            style={{
              flex: 1,
              background: 'rgba(0,212,255,0.04)',
              border: `1px solid ${activeForcedExecutor ? 'rgba(0,212,255,0.35)' : 'rgba(0,212,255,0.2)'}`,
              color: '#A0E8FF',
              fontSize: 'var(--fs-md)',
              letterSpacing: '0.05em',
              padding: '0.45rem 0.7rem',
              outline: 'none',
              fontFamily: 'inherit',
              caretColor: '#00D4FF',
            }}
          />
          <button
            onClick={handleSend}
            disabled={(!chatInput.trim() && attachments.length === 0) || chatLoading}
            style={{
              background: (chatInput.trim() || attachments.length > 0) && !chatLoading ? 'rgba(0,212,255,0.1)' : 'transparent',
              border: '1px solid rgba(0,212,255,0.25)',
              color: (chatInput.trim() || attachments.length > 0) && !chatLoading ? '#00D4FF' : 'var(--text-tertiary)',
              fontSize: 'var(--fs-xs)',
              letterSpacing: '0.12em',
              padding: '0.45rem 1rem',
              cursor: (chatInput.trim() || attachments.length > 0) && !chatLoading ? 'pointer' : 'default',
              fontFamily: 'inherit',
              transition: 'all 0.15s',
              flexShrink: 0,
            }}
          >
            {chatLoading ? '···' : 'SEND'}
          </button>
        </div>
      </div>
    </main>
  )
}

function StatBox({ area, label, value, unit }: { area: string; label: string; value: string; unit?: string }) {
  const isRight = area === 'tr' || area === 'br'
  return (
    <div style={{ gridArea: area, textAlign: isRight ? 'right' : 'left', minWidth: 90 }}>
      <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.15em', color: 'var(--text-secondary)', marginBottom: '0.15rem' }}>
        {label}
      </div>
      <div style={{ fontSize: 'var(--fs-xl)', color: '#00D4FF', letterSpacing: '0.05em', lineHeight: 1 }}>
        {value}
        {unit && <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginLeft: '0.2rem' }}>{unit}</span>}
      </div>
    </div>
  )
}
