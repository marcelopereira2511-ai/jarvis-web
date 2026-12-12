import { useEffect, useRef, useState } from 'react'
import type { ModelCatalog, ModelOption, OtherModelFamily } from '../types'

// ANTHROPIC / OPENAI / OTHER MODELS dropdowns of the chat header. Same look as the MODEL/MCP
// dropdowns (hud-menu classes, B1). Each list shows the newest few, the rest behind "see all".

const ORANGE = '#FF8C00'
const CYAN = '#00D4FF'
const DIM = 'var(--text-secondary)'
const VISIBLE_PER_SECTION = 5
const VISIBLE_PER_FAMILY = 3

const FAMILY_LABELS: Record<OtherModelFamily, string> = { gemini: 'GEMINI', deepseek: 'DEEPSEEK', qwen: 'QWEN', grok: 'GROK' }

export type SelectorId = 'anthropic' | 'openai' | 'other'

function priceLabel(option: ModelOption): string {
  if (option.input_per_m === null || option.output_per_m === null) return 'price n/a'
  return `$${option.input_per_m} / $${option.output_per_m} per 1M`
}

function OptionRow({ option, selected, onPick }: { option: ModelOption; selected: boolean; onPick: (o: ModelOption) => void }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      className="hud-menu-item"
      onClick={() => onPick(option)}
      style={{
        display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0.1rem', width: '100%',
        background: selected ? 'rgba(0,102,255,0.18)' : 'transparent', border: 'none',
        borderLeft: `2px solid ${selected ? '#0066FF' : 'transparent'}`,
        color: option.expensive ? ORANGE : '#A0E8FF', fontSize: 'var(--fs-xs)', letterSpacing: '0.04em',
        padding: '0.35rem 0.7rem', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
      }}
    >
      <span>{option.name}</span>
      <span style={{ fontSize: 'var(--fs-xs)', color: option.expensive ? ORANGE : DIM }}>
        {priceLabel(option)}{option.promo ? ' · PROMO' : ''}
      </span>
    </button>
  )
}

function Section({ title, options, limit, selectedId, onPick }: {
  title: string | null
  options: ModelOption[]
  limit: number
  selectedId: string | null
  onPick: (o: ModelOption) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const primary = options.filter(o => !o.see_all_only)
  const visible = showAll ? options : primary.slice(0, limit)
  const hidden = options.length - visible.length
  return (
    <div style={{ borderTop: '1px solid rgba(0,212,255,0.08)' }}>
      {title && <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.14em', color: DIM, padding: '0.35rem 0.7rem 0.15rem' }}>{title}</div>}
      {options.length === 0 && <div style={{ fontSize: 'var(--fs-xs)', color: DIM, padding: '0.3rem 0.7rem' }}>none</div>}
      {visible.map(o => <OptionRow key={o.model_id} option={o} selected={o.model_id === selectedId} onPick={onPick} />)}
      {hidden > 0 && (
        <button type="button" className="hud-menu-item" onClick={() => setShowAll(true)}
          style={{ width: '100%', background: 'transparent', border: 'none', color: CYAN, fontSize: 'var(--fs-xs)', padding: '0.3rem 0.7rem', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit' }}>
          see all ({hidden} more)
        </button>
      )}
    </div>
  )
}

interface DropdownProps {
  id: SelectorId
  label: string
  open: boolean
  onToggle: (id: SelectorId) => void
  disabled: boolean
  disabledReason: string
  selected: ModelOption | null
  children: React.ReactNode
}

function CatalogDropdown({ id, label, open, onToggle, disabled, disabledReason, selected, children }: DropdownProps) {
  const color = selected ? (selected.expensive ? ORANGE : CYAN) : '#A0E8FF'
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        className="hud-menu-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? disabledReason : undefined}
        onClick={() => onToggle(id)}
        style={{
          background: selected ? `${color}18` : 'transparent',
          border: `1px solid ${selected ? color : 'rgba(0,212,255,0.2)'}`,
          color, fontSize: 'var(--fs-xs)', letterSpacing: '0.12em', padding: '0.2rem 0.5rem',
          cursor: disabled ? 'not-allowed' : 'pointer', fontFamily: 'inherit', opacity: disabled ? 0.55 : 1,
          display: 'flex', alignItems: 'center', gap: '0.3rem', maxWidth: 220,
        }}
      >
        <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>{label}:</span>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selected ? selected.name : '—'}</span>
        <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>▾</span>
      </button>
      {open && !disabled && (
        <div role="listbox" aria-label={label} style={{
          position: 'absolute', top: '100%', right: 0, zIndex: 100, marginTop: 3,
          background: 'rgba(2,8,22,0.98)', border: '1px solid rgba(0,212,255,0.2)', boxShadow: '0 4px 20px rgba(0,0,0,0.6)',
          minWidth: 240, maxHeight: 360, overflowY: 'auto',
        }}>
          {children}
        </div>
      )}
    </div>
  )
}

interface Props {
  catalog: ModelCatalog | null
  catalogError: string | null
  selected: ModelOption | null
  onSelect: (option: ModelOption) => void
  /** With an MCP active the model is fixed: the selectors are disabled. */
  locked: boolean
}

export function ModelSelector({ catalog, catalogError, selected, onSelect, locked }: Props) {
  const [open, setOpen] = useState<SelectorId | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const confirmedExpensive = useRef(new Set<string>())

  useEffect(() => {
    if (!open) return
    function onMouseDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(null)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(null)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  function pick(option: ModelOption) {
    if (option.expensive && !confirmedExpensive.current.has(option.model_id)) {
      const ok = window.confirm(`${option.name} costs $${option.input_per_m} per 1M input tokens (above $5/M). Use it for this session?`)
      if (!ok) return
      confirmedExpensive.current.add(option.model_id)
    }
    onSelect(option)
    setOpen(null)
  }

  const toggle = (id: SelectorId) => setOpen(current => (current === id ? null : id))
  const selectedIn = (id: SelectorId) => {
    if (!selected) return null
    if (id === 'openai') return selected.provider === 'openai' ? selected : null
    const isAnthropic = selected.model_id.startsWith('anthropic/')
    if (id === 'anthropic') return selected.provider === 'openrouter' && isAnthropic ? selected : null
    return selected.provider === 'openrouter' && !isAnthropic ? selected : null
  }
  const lockedReason = 'MCP active: fixed model'
  const unavailable = catalogError ? 'Model list unavailable — using AUTO' : 'Model list unavailable'

  return (
    <div ref={rootRef} style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <CatalogDropdown id="anthropic" label="ANTHROPIC" open={open === 'anthropic'} onToggle={toggle}
        disabled={locked || !catalog?.anthropic} disabledReason={locked ? lockedReason : unavailable} selected={selectedIn('anthropic')}>
        <Section title={null} options={catalog?.anthropic ?? []} limit={VISIBLE_PER_SECTION} selectedId={selected?.model_id ?? null} onPick={pick} />
      </CatalogDropdown>

      <CatalogDropdown id="openai" label="OPENAI" open={open === 'openai'} onToggle={toggle}
        disabled={locked || !catalog?.openai} disabledReason={locked ? lockedReason : unavailable} selected={selectedIn('openai')}>
        <div style={{ fontSize: 'var(--fs-xs)', color: DIM, padding: '0.35rem 0.7rem' }}>
          Prices: {catalog?.openai?.price_source}. GPT-5.6 Sol: promotional price, guaranteed at least until 21 Nov 2026.
        </div>
        <Section title="FEATURED" options={catalog?.openai?.featured ?? []} limit={Number.MAX_SAFE_INTEGER} selectedId={selected?.model_id ?? null} onPick={pick} />
        <Section title="ALL OTHERS" options={catalog?.openai?.others ?? []} limit={0} selectedId={selected?.model_id ?? null} onPick={pick} />
      </CatalogDropdown>

      <CatalogDropdown id="other" label="OTHER MODELS" open={open === 'other'} onToggle={toggle}
        disabled={locked || !catalog?.other} disabledReason={locked ? lockedReason : unavailable} selected={selectedIn('other')}>
        {(Object.keys(FAMILY_LABELS) as OtherModelFamily[]).map(family => (
          <Section key={family} title={FAMILY_LABELS[family]} options={catalog?.other?.[family] ?? []} limit={VISIBLE_PER_FAMILY}
            selectedId={selected?.model_id ?? null} onPick={pick} />
        ))}
      </CatalogDropdown>
    </div>
  )
}
