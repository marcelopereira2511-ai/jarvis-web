import { useEffect, useState } from 'react'
import type { LeadFilters, LeadKind, LeadSummary, PipelineRunItemEvent } from '../../types'
import { usePipelineLeads } from '../../hooks/usePipelineLeads'
import { usePipelineStats } from '../../hooks/usePipelineStats'
import { formatDate, formatDateTime } from '../../lib/format'
import { RunsPanel } from './RunsPanel'
import { CYAN, BORDER, selectStyle, actionButtonStyle, DecisionBadge, SourceAttribution } from './shared'

interface FilterOption { value: string; label: string }

const KIND_OPTIONS: FilterOption[] = [{ value: '', label: 'All kinds' }, { value: 'outbound', label: 'Outbound' }, { value: 'inbound', label: 'Inbound' }]
const OPPORTUNITY_TYPE_OPTIONS: FilterOption[] = [
  { value: '', label: 'All types' }, { value: 'outbound_pitch', label: 'Outbound pitch' },
  { value: 'inbound_freelance', label: 'Inbound freelance' }, { value: 'inbound_employment', label: 'Inbound employment' },
]
const NORMALIZED_STATUS_OPTIONS: FilterOption[] = ['', 'PENDING', 'SUBMITTED', 'REPLIED', 'WON', 'CLOSED'].map(v => ({ value: v, label: v || 'All statuses' }))
const MATCH_STATUS_OPTIONS: FilterOption[] = ['', 'PENDING', 'QUALIFIED', 'MATCH', 'REVIEW', 'REJECTED'].map(v => ({ value: v, label: v || 'All match statuses' }))
const APPROVAL_STATUS_OPTIONS: FilterOption[] = ['', 'PENDING', 'APPROVED', 'REJECTED', 'EDITED', 'NEEDS_MANUAL_EMAIL'].map(v => ({ value: v, label: v || 'All approval statuses' }))
const DECISION_OPTIONS: FilterOption[] = ['', 'ACCEPTED', 'REVIEW', 'REJECTED', 'PENDING'].map(v => ({ value: v, label: v || 'All decisions' }))
const QUEUE_OPTIONS: FilterOption[] = ['', 'review', 'approve', 'draft', 'manual_email', 'send', 'send_failed', 'submit'].map(v => ({ value: v, label: v || 'All queues' }))

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: FilterOption[]; onChange: (v: string) => void }) {
  return (
    <div>
      <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', letterSpacing: '0.1em', marginBottom: '0.25rem' }}>{label}</div>
      <select value={value} onChange={e => onChange(e.target.value)} style={{ ...selectStyle, minWidth: 150 }}>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )
}

function scoreLabel(lead: LeadSummary): string {
  return lead.match_score != null ? String(lead.match_score) : 'not scored'
}

interface Props {
  token: string | undefined
  onSelectLead: (kind: LeadKind, id: string) => void
  /** Bumped by the Application tab after an action that can change a lead's decision/queue
   *  (approve/reject/edit/promote/generate/mark-submitted) — triggers a silent refetch here so
   *  the list doesn't go stale while the human is working in the other tab. */
  refreshTick: number
  pipelineRunFeed: Record<string, PipelineRunItemEvent[]>
}

export function MatchingTab({ token, onSelectLead, refreshTick, pipelineRunFeed }: Props) {
  const { leads, total, page, page_size, loading, error, filters, updateFilters, setPage, refetch } = usePipelineLeads(token, { undecided: true })
  const [history, setHistory] = useState(false)
  const [statsKey, setStatsKey] = useState(0)
  const { stats } = usePipelineStats(token, statsKey)
  // No run_id on opportunities: "new since the last run" = created_at >= that run's started_at.
  const lastRunStartedAt = stats?.last_run?.started_at

  useEffect(() => {
    const target = history ? { undecided: undefined, since: undefined } : { undecided: true, since: lastRunStartedAt }
    if (filters.undecided === target.undecided && filters.since === target.since) return
    updateFilters(target)
  }, [history, lastRunStartedAt, filters.undecided, filters.since, updateFilters])

  function handleRunFinished() {
    refetch()
    setStatsKey(k => k + 1)
  }

  useEffect(() => {
    if (refreshTick > 0) refetch()
    // refetch is stable per filters (useCallback) — only the external tick should retrigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick])

  const filterField = <K extends keyof LeadFilters>(key: K) => ({
    value: (filters[key] as string | undefined) ?? '',
    onChange: (v: string) => updateFilters({ [key]: v || undefined } as Partial<LeadFilters>),
  })

  const totalPages = Math.max(1, Math.ceil(total / page_size))

  return (
    <div>
      <RunsPanel token={token} outboundEnabled={stats?.outbound_enabled !== false} onAnyRunFinished={handleRunFinished} liveFeed={pipelineRunFeed} />

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', marginBottom: '0.8rem', fontSize: 'var(--fs-xs)' }}>
        <button
          type="button"
          className="hud-menu-item"
          onClick={() => setHistory(h => !h)}
          aria-pressed={history}
          style={{
            background: history ? 'rgba(0,102,255,0.18)' : 'transparent',
            border: `1px solid ${history ? '#0066FF' : 'rgba(0,212,255,0.3)'}`,
            color: history ? '#FFFFFF' : '#A0E8FF', fontSize: 'var(--fs-xs)', padding: '0.25rem 0.6rem',
            cursor: 'pointer', fontFamily: 'inherit', letterSpacing: '0.08em',
          }}
        >
          HISTORY: {history ? 'ON' : 'OFF'}
        </button>
        <span style={{ color: 'var(--text-secondary)' }}>
          {history
            ? 'Showing everything, including rejected and completed.'
            : lastRunStartedAt
              ? `Showing undecided + anything new since the last run (${formatDateTime(lastRunStartedAt)}).`
              : 'Showing undecided only — rejected and completed are hidden.'}
        </span>
      </div>

      <div style={{ display: 'flex', gap: '0.7rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
        <FilterSelect label="KIND" options={KIND_OPTIONS} {...filterField('kind')} />
        <FilterSelect label="OPPORTUNITY TYPE" options={OPPORTUNITY_TYPE_OPTIONS} {...filterField('opportunity_type')} />
        <FilterSelect label="NORMALIZED STATUS" options={NORMALIZED_STATUS_OPTIONS} {...filterField('normalized_status')} />
        <FilterSelect label="MATCH STATUS" options={MATCH_STATUS_OPTIONS} {...filterField('match_status')} />
        <FilterSelect label="APPROVAL STATUS" options={APPROVAL_STATUS_OPTIONS} {...filterField('approval_status')} />
        <FilterSelect label="DECISION" options={DECISION_OPTIONS} {...filterField('decision')} />
        <FilterSelect label="QUEUE" options={QUEUE_OPTIONS} {...filterField('queue')} />
      </div>

      {error && <div style={{ color: '#FF6680', fontSize: 'var(--fs-sm)', marginBottom: '0.8rem' }}>{error}</div>}

      {loading ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)' }}>LOADING…</div>
      ) : leads.length === 0 ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)' }}>NO LEADS MATCH THESE FILTERS</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-sm)' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: BORDER, color: 'var(--text-secondary)' }}>
                <th style={{ padding: '0.5rem' }}>Title / Company</th>
                <th style={{ padding: '0.5rem' }}>Kind</th>
                <th style={{ padding: '0.5rem' }}>Type</th>
                <th style={{ padding: '0.5rem' }}>Decision</th>
                <th style={{ padding: '0.5rem' }}>Score</th>
                <th style={{ padding: '0.5rem' }}>Hard filter</th>
                <th style={{ padding: '0.5rem' }}>Created</th>
              </tr>
            </thead>
            <tbody>
              {leads.map(lead => {
                const kind = lead.ref.kind
                return (
                  <tr
                    key={`${kind}:${lead.id}`}
                    onClick={() => onSelectLead(kind, lead.id)}
                    style={{ borderBottom: '1px solid rgba(0,212,255,0.06)', cursor: 'pointer' }}
                    onMouseEnter={e => { e.currentTarget.style.background = 'rgba(0,212,255,0.04)' }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
                  >
                    <td style={{ padding: '0.5rem', fontWeight: 'bold' }}>
                      <div>{lead.display_name}</div>
                      <SourceAttribution sourceType={lead.source_type} originalUrl={lead.original_url} />
                    </td>
                    <td style={{ padding: '0.5rem', textTransform: 'capitalize' }}>{kind}</td>
                    <td style={{ padding: '0.5rem' }}>{lead.opportunity_type ?? '—'}</td>
                    <td style={{ padding: '0.5rem' }}><DecisionBadge decision={lead.decision} /></td>
                    <td style={{ padding: '0.5rem' }}>{scoreLabel(lead)}</td>
                    <td style={{ padding: '0.5rem' }}>{lead.hard_filter_triggered ?? '—'}</td>
                    <td style={{ padding: '0.5rem', color: 'var(--text-secondary)' }}>{formatDate(lead.created_at)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
            <span>{total} total · page {page} of {totalPages}</span>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button disabled={page <= 1} onClick={() => setPage(page - 1)} style={actionButtonStyle(CYAN, page <= 1)}>← PREV</button>
              <button disabled={page >= totalPages} onClick={() => setPage(page + 1)} style={actionButtonStyle(CYAN, page >= totalPages)}>NEXT →</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
