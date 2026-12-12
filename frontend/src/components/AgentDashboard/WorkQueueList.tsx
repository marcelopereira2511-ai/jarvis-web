import { useEffect, useRef } from 'react'
import type { LeadKind, LeadSummary, WorkQueue } from '../../types'
import { usePipelineLeads } from '../../hooks/usePipelineLeads'
import { usePipelineStats } from '../../hooks/usePipelineStats'
import { CYAN, YELLOW, RED, BORDER, SectionTitle, DecisionBadge, SourceAttribution } from './shared'

// Everything still waiting on the human: undecided (review/approve/draft/manual_email) plus
// approved-but-not-done (send/send_failed outbound, submit inbound). Rejected and completed
// opportunities have queue === null and only appear with "Histórico" on.
const WORK_QUEUES: WorkQueue[] = ['review', 'approve', 'draft', 'manual_email', 'send', 'send_failed', 'submit']
const LIST_PAGE_SIZE = 100

const QUEUE_LABELS: Record<WorkQueue, string> = {
  review: 'REVIEW', approve: 'TO APPROVE', draft: 'NEEDS DRAFT', manual_email: 'NEEDS EMAIL',
  send: 'APPROVED · TO SEND', send_failed: 'SEND FAILED', submit: 'APPROVED · TO SUBMIT',
}

function queueColor(queue: WorkQueue | null): string {
  if (queue === 'send_failed') return RED
  if (queue === 'manual_email' || queue === 'review') return YELLOW
  return CYAN
}

interface RowProps {
  lead: LeadSummary
  selected: boolean
  onSelect: (kind: LeadKind, id: string) => void
}

/** One label per row: a REVIEW item in the review queue says it once, with its reason; every
 *  other queue keeps its own label next to the decision badge. */
function QueueLabel({ lead }: { lead: LeadSummary }) {
  if (lead.queue === 'review' && lead.decision === 'REVIEW') {
    return <span style={{ color: YELLOW, letterSpacing: '0.06em' }}>REVIEW{lead.review_reason ? ` · ${lead.review_reason}` : ''}</span>
  }
  return (
    <>
      <span style={{ color: queueColor(lead.queue), letterSpacing: '0.06em' }}>{lead.queue ? QUEUE_LABELS[lead.queue] : 'DONE / REJECTED'}</span>
      <DecisionBadge decision={lead.decision} />
    </>
  )
}

function QueueRow({ lead, selected, onSelect }: RowProps) {
  return (
    <button
      type="button"
      className="hud-menu-item"
      onClick={() => onSelect(lead.ref.kind, lead.id)}
      aria-current={selected ? 'true' : undefined}
      style={{
        display: 'flex', flexDirection: 'column', gap: '0.2rem', width: '100%', textAlign: 'left',
        background: selected ? 'rgba(0,102,255,0.18)' : 'transparent',
        border: 'none', borderLeft: `2px solid ${selected ? '#0066FF' : 'transparent'}`,
        borderBottom: '1px solid rgba(0,212,255,0.06)',
        color: '#A0E8FF', padding: '0.5rem 0.6rem', cursor: 'pointer', fontFamily: 'inherit',
      }}
    >
      <span style={{ fontSize: 'var(--fs-sm)', fontWeight: 'bold' }}>{lead.display_name}</span>
      <span style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: 'var(--fs-xs)' }}>
        <QueueLabel lead={lead} />
        <span style={{ color: 'var(--text-secondary)' }}>{lead.match_score != null ? `score ${lead.match_score}` : 'not scored'}</span>
      </span>
      <SourceAttribution sourceType={lead.source_type} originalUrl={lead.original_url} />
    </button>
  )
}

function Section({ title, leads, selectedKey, onSelect }: { title: string; leads: LeadSummary[]; selectedKey: string | null; onSelect: RowProps['onSelect'] }) {
  return (
    <div style={{ marginBottom: '1.2rem' }}>
      <SectionTitle>{title} ({leads.length})</SectionTitle>
      {leads.length === 0 ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', padding: '0.5rem 0.6rem' }}>Nothing waiting.</div>
      ) : (
        leads.map(lead => (
          <QueueRow key={`${lead.ref.kind}:${lead.id}`} lead={lead} selected={selectedKey === `${lead.ref.kind}:${lead.id}`} onSelect={onSelect} />
        ))
      )}
    </div>
  )
}

interface Props {
  token: string | undefined
  history: boolean
  onToggleHistory: () => void
  selected: { kind: LeadKind; id: string } | null
  onSelect: (kind: LeadKind, id: string) => void
  refreshTick: number
}

export function WorkQueueList({ token, history, onToggleHistory, selected, onSelect, refreshTick }: Props) {
  const { leads, total, loading, error, updateFilters, refetch } = usePipelineLeads(token, {
    queues: WORK_QUEUES.join(','),
    page_size: LIST_PAGE_SIZE,
  })

  // Flag unknown while stats load: show everything until the backend says outbound is paused.
  const { stats } = usePipelineStats(token, refreshTick)
  const outboundPaused = stats?.outbound_enabled === false

  const appliedHistory = useRef(history)
  useEffect(() => {
    if (appliedHistory.current === history) return
    appliedHistory.current = history
    updateFilters({ queues: history ? undefined : WORK_QUEUES.join(',') })
  }, [history, updateFilters])

  useEffect(() => {
    if (refreshTick > 0) refetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick])

  // With history on, the waiting ones keep their sections; everything else goes to "History".
  const waiting = leads.filter(l => l.queue !== null)
  const done = leads.filter(l => l.queue === null)
  const waitingOutbound = waiting.filter(l => l.ref.kind === 'outbound')
  const selectedKey = selected ? `${selected.kind}:${selected.id}` : null

  return (
    <div style={{ border: BORDER, padding: '0.8rem', background: 'rgba(0,212,255,0.02)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.8rem' }}>
        <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', letterSpacing: '0.1em' }}>WORK QUEUE</span>
        <button
          type="button"
          className="hud-menu-item"
          onClick={onToggleHistory}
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
      </div>

      {error && <div style={{ color: RED, fontSize: 'var(--fs-xs)', marginBottom: '0.6rem' }}>{error}</div>}
      {loading && leads.length === 0 ? (
        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>LOADING…</div>
      ) : (
        <>
          <Section title="INBOUND" leads={waiting.filter(l => l.ref.kind === 'inbound')} selectedKey={selectedKey} onSelect={onSelect} />
          {outboundPaused ? (
            <div style={{ marginBottom: '1.2rem', color: YELLOW, fontSize: 'var(--fs-xs)', letterSpacing: '0.06em' }}>
              Outbound paused · {waitingOutbound.length} item{waitingOutbound.length === 1 ? '' : 's'} hidden
            </div>
          ) : (
            <Section title="OUTBOUND" leads={waitingOutbound} selectedKey={selectedKey} onSelect={onSelect} />
          )}
          {history && <Section title="HISTORY (rejected / done)" leads={outboundPaused ? done.filter(l => l.ref.kind !== 'outbound') : done} selectedKey={selectedKey} onSelect={onSelect} />}
          {total > leads.length && (
            <div style={{ fontSize: 'var(--fs-xs)', color: YELLOW }}>Showing the newest {leads.length} of {total}.</div>
          )}
        </>
      )}
    </div>
  )
}
