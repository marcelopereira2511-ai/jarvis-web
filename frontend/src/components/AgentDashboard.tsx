import { useEffect, useState } from 'react'
import type { LeadKind, PipelineRunItemEvent } from '../types'
import { MyProfileTab } from './AgentDashboard/MyProfileTab'
import { MatchingTab } from './AgentDashboard/MatchingTab'
import { ApplicationTab } from './AgentDashboard/ApplicationTab'
import { CYAN, RED, BORDER } from './AgentDashboard/shared'
import { TOP_BAR_HEIGHT, BOTTOM_BAR_HEIGHT, RIGHT_COLUMN_WIDTH } from '../lib/layout'

// Portão 2 — Lead Pipeline dashboard: My Profile / Matching / Application, all against
// /pipeline/*. Replaces the old 5-tab Sales-only dashboard (Overview/Pipeline/Lead
// Detail/Emails/Configurações against /sales/*) — that surface and its endpoints still exist
// and still work (RightPanel's own SALES PIPELINE card is untouched), this component just no
// longer uses them. The tab bodies live in ./AgentDashboard/*.tsx; this file only owns the
// shell (open/close, ESC, tab switching) and the cross-tab selection handoff (Matching → a
// lead id → Application).

interface Props {
  open: boolean
  onClose: () => void
  token?: string
  /** Live per-run_id item feed (useSocket.ts) — passed through to the Matching tab's Runs
   *  panel so a launched run shows items arriving in real time, on top of the 5s status poll. */
  pipelineRunFeed: Record<string, PipelineRunItemEvent[]>
}

type Tab = 'profile' | 'matching' | 'application'

const TABS: { key: Tab; label: string }[] = [
  { key: 'profile', label: 'MY PROFILE' },
  { key: 'matching', label: 'MATCHING' },
  { key: 'application', label: 'APPLICATION' },
]

export function AgentDashboard({ open, onClose, token, pipelineRunFeed }: Props) {
  const [tab, setTab] = useState<Tab>('matching')
  const [selected, setSelected] = useState<{ kind: LeadKind; id: string } | null>(null)
  // Bumped whenever the Application tab mutates a lead (approve/reject/edit/promote/generate/
  // mark-submitted) — Matching tab's list refetches when this changes, so it doesn't go stale
  // while the human works a lead's detail. See MatchingTab's `refreshTick` prop.
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  function selectLead(kind: LeadKind, id: string) {
    setSelected({ kind, id })
    setTab('application')
  }

  return (
    // Covers only the left and centre columns: the top bar, the right column (routing
    // decisions / tool calls) and the bottom bar stay visible while the dashboard is open.
    <div role="dialog" aria-label="Agent Dashboard" style={{
      position: 'fixed', top: TOP_BAR_HEIGHT, left: 0, right: RIGHT_COLUMN_WIDTH, bottom: BOTTOM_BAR_HEIGHT, zIndex: 1000,
      borderRight: '1px solid rgba(0,212,255,0.25)',
      background: 'rgba(2,8,22,0.98)',
      display: 'flex', flexDirection: 'column',
      fontFamily: 'inherit', color: '#A0E8FF',
    }}>
      {/* Header */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '0.8rem 1.5rem', borderBottom: BORDER,
        background: 'rgba(0,3,12,0.98)', flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ width: 8, height: 8, borderRadius: '50%', background: CYAN, boxShadow: `0 0 8px ${CYAN}` }} />
          <span style={{ fontSize: 'var(--fs-md)', letterSpacing: '0.28em', color: CYAN, fontWeight: 'bold' }}>
            AGENT DASHBOARD — LEAD PIPELINE
          </span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close Agent Dashboard (Esc)"
          style={{
            background: 'rgba(255,51,102,0.12)', border: `1px solid ${RED}`, color: RED,
            fontSize: 'var(--fs-sm)', letterSpacing: '0.1em', padding: '0.45rem 1rem', cursor: 'pointer', fontFamily: 'inherit',
            boxShadow: '0 0 8px rgba(255,51,102,0.35)',
          }}
        >
          ✕ CLOSE
        </button>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '0.3rem', padding: '0.6rem 1.5rem', borderBottom: BORDER, flexShrink: 0 }}>
        {TABS.map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            style={{
              background: tab === t.key ? 'rgba(0,212,255,0.12)' : 'transparent',
              border: `1px solid ${tab === t.key ? 'rgba(0,212,255,0.4)' : 'rgba(0,212,255,0.12)'}`,
              color: tab === t.key ? CYAN : 'var(--text-secondary)',
              fontSize: 'var(--fs-xs)', letterSpacing: '0.1em', padding: '0.4rem 0.9rem',
              cursor: 'pointer', fontFamily: 'inherit',
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '1.5rem' }}>
        {tab === 'profile' && <MyProfileTab token={token} />}
        {tab === 'matching' && (
          <MatchingTab token={token} onSelectLead={selectLead} refreshTick={refreshTick} pipelineRunFeed={pipelineRunFeed} />
        )}
        {tab === 'application' && (
          <ApplicationTab
            token={token}
            leadRef={selected}
            onSelectLead={(kind, id) => setSelected({ kind, id })}
            onMutated={() => setRefreshTick(t => t + 1)}
            refreshTick={refreshTick}
          />
        )}
      </div>
    </div>
  )
}
