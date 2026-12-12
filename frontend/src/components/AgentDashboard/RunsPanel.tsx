import { useState } from 'react'
import type { LaunchMode, RunRow, PipelineRunItemEvent, SourceFunnel, SkippedEntry } from '../../types'
import { sourceLabel } from '../../lib/sourceAttribution'
import { usePipelineRun } from '../../hooks/usePipelineRun'
import { CYAN, GREEN, YELLOW, RED, BORDER, inputStyle, selectStyle, actionButtonStyle, FieldGroup, ErrorBanner } from './shared'

const STATUS_COLORS: Record<RunRow['status'], string> = {
  running: CYAN, completed: GREEN, failed: RED, cancelled: YELLOW, interrupted: RED,
}

const MAX_SEED_TERMS = 4

// Must match Remotive's own `category` strings — same keys as TITLE_FILTER_BY_CATEGORY in backend remotive.ts.
const SUGGESTED_CATEGORIES = ['Software Development', 'Customer Service', 'Artificial Intelligence'] as const

function parseTerms(raw: string): string[] {
  return raw.split(',').map(s => s.trim()).filter(Boolean).slice(0, MAX_SEED_TERMS)
}

function containsTerm(raw: string, term: string): boolean {
  const key = term.toLowerCase()
  return raw.split(',').some(s => s.trim().toLowerCase() === key)
}

function appendTerm(raw: string, term: string): string {
  const existing = raw.split(',').map(s => s.trim()).filter(Boolean)
  return [...existing, term].join(', ')
}

function CategoryChips({ value, onAdd }: { value: string; onAdd: (term: string) => void }) {
  const full = parseTerms(value).length >= MAX_SEED_TERMS
  return (
    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
      {SUGGESTED_CATEGORIES.map(category => {
        const added = containsTerm(value, category)
        const disabled = added || full
        return (
          <button
            key={category}
            type="button"
            className="hud-menu-item"
            disabled={disabled}
            aria-pressed={added}
            onClick={() => onAdd(category)}
            style={{
              background: added ? 'rgba(0,102,255,0.18)' : 'transparent',
              border: `1px solid ${added ? '#0066FF' : 'rgba(0,212,255,0.3)'}`,
              color: added ? '#FFFFFF' : '#A0E8FF',
              fontSize: 'var(--fs-xs)', letterSpacing: '0.05em', padding: '0.25rem 0.55rem',
              fontFamily: 'inherit', cursor: disabled ? 'default' : 'pointer',
              opacity: !added && full ? 0.55 : 1,
            }}
          >
            {added ? '✓ ' : '+ '}{category}
          </button>
        )
      })}
    </div>
  )
}

function FunnelView({ funnel }: { funnel: NonNullable<RunRow['summary']>['funnel'] }) {
  if (!funnel) return null
  const stages: [string, number][] = [
    ['fetched', funnel.fetched], ['after_job_type', funnel.after_job_type], ['after_category', funnel.after_category],
    ['after_title', funnel.after_title], ['new_after_dedup', funnel.new_after_dedup], ['scored', funnel.scored],
  ]
  return (
    <div style={{ marginTop: '0.5rem' }}>
      <div style={{ display: 'flex', gap: '0.9rem', flexWrap: 'wrap', color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
        {stages.map(([label, value]) => (
          <span key={label}>{label}: <strong style={{ color: CYAN }}>{value}</strong></span>
        ))}
      </div>
      {(funnel.capped || funnel.category_mismatch || funnel.quota_blocked) && (
        <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
          {funnel.capped && <span style={{ fontSize: 'var(--fs-xs)', color: YELLOW }}>CAPPED (deferred: {funnel.deferred_count})</span>}
          {funnel.category_mismatch && <span style={{ fontSize: 'var(--fs-xs)', color: YELLOW }}>CATEGORY_MISMATCH</span>}
          {funnel.quota_blocked && <span style={{ fontSize: 'var(--fs-xs)', color: RED }}>QUOTA_BLOCKED</span>}
        </div>
      )}
    </div>
  )
}

const SOURCE_STAGES: [string, keyof SourceFunnel][] = [
  ['fetched', 'fetched'], ['job type', 'after_job_type'], ['eligible', 'after_eligibility'], ['filters', 'after_filters'],
  ['new', 'after_dedup'], ['scored', 'scored'],
]

/** The run reads `completed` (pipeline_runs.status has no state for this), so the failure gets its own red strip. */
function AllSourcesFailedBanner() {
  return (
    <div role="alert" style={{
      marginTop: '0.5rem', padding: '0.45rem 0.7rem', color: RED, letterSpacing: '0.14em', fontWeight: 'bold',
      fontSize: 'var(--fs-sm)', background: 'rgba(255,51,102,0.14)', border: `1px solid ${RED}`,
    }}>
      ALL SOURCES FAILED
    </div>
  )
}

function formatReasons(reasons: Record<string, number>): string {
  return Object.entries(reasons).map(([reason, count]) => `${reason} ×${count}`).join(', ')
}

/** Per-source breakdown of an inbound run (summary.funnel_by_source): one row per source, so a
 *  source that returned nothing or was quota-blocked is visible instead of hidden in the total. */
function SourceFunnelView({ bySource }: { bySource: Record<string, SourceFunnel> | undefined }) {
  const entries = Object.entries(bySource ?? {})
  if (entries.length === 0) return null
  return (
    <div style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
      {entries.map(([platform, funnel]) => (
        <div key={platform} style={{ display: 'flex', gap: '0.9rem', flexWrap: 'wrap', alignItems: 'baseline', color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
          <span style={{ color: YELLOW, minWidth: 80 }}>{sourceLabel(platform)}</span>
          {SOURCE_STAGES.map(([label, key]) => (
            <span key={key}>{label}: <strong style={{ color: CYAN }}>{funnel[key] as number}</strong></span>
          ))}
          {funnel.dedup_cross_source !== undefined && <span>cross-source dupes: <strong style={{ color: CYAN }}>{funnel.dedup_cross_source}</strong></span>}
          {funnel.capped && <span style={{ color: YELLOW }}>CAPPED</span>}
          {funnel.quota_blocked && <span style={{ color: RED }}>QUOTA_BLOCKED</span>}
          {funnel.failed && <span style={{ color: RED }}>FAILED ({funnel.failed})</span>}
          {funnel.skipped_malformed ? <span style={{ color: YELLOW }}>skipped (malformed): {funnel.skipped_malformed}</span> : null}
          {funnel.prefilter_reasons && (
            <span>scored, passed pre-filter via: {formatReasons(funnel.prefilter_reasons)}</span>
          )}
          {funnel.prefilter_reasons_before_eligibility && (
            <span>before eligibility: {formatReasons(funnel.prefilter_reasons_before_eligibility)}</span>
          )}
        </div>
      ))}
    </div>
  )
}

const SKIP_REASON_COLORS: Record<SkippedEntry['reason'], string> = { capped: YELLOW, ineligible: RED, filter: RED, dedup: 'var(--text-secondary)' }

/** Collapsible list of the postings of an inbound run that were not scored (summary.funnel_by_source[*].skipped). */
function SkippedSection({ bySource }: { bySource: Record<string, SourceFunnel> | undefined }) {
  const groups = Object.entries(bySource ?? {}).filter(([, funnel]) => funnel.skipped && funnel.skipped.length > 0)
  if (groups.length === 0) return null
  const total = groups.reduce((sum, [, funnel]) => sum + (funnel.skipped?.length ?? 0), 0)
  return (
    <details style={{ marginTop: '0.5rem' }}>
      <summary style={{ cursor: 'pointer', color: YELLOW, fontSize: 'var(--fs-xs)' }}>skipped ({total})</summary>
      {groups.map(([platform, funnel]) => (
        <div key={platform} style={{ marginTop: '0.4rem' }}>
          <div style={{ color: YELLOW, fontSize: 'var(--fs-xs)' }}>
            {sourceLabel(platform)}
            {funnel.dedup_dropped ? ` · dedup_dropped ${funnel.dedup_dropped}` : ''}
            {funnel.skipped_omitted ? ` · ${funnel.skipped_omitted} more not listed` : ''}
          </div>
          {funnel.skipped?.map((entry, i) => (
            <div key={i} style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
              <span style={{ color: SKIP_REASON_COLORS[entry.reason] }}>{entry.reason}</span>
              {' · '}{entry.title}{entry.company ? ` — ${entry.company}` : ''}
              {entry.date ? ` · ${entry.date}` : ''}{entry.via ? ` · ${entry.via}` : ''}
            </div>
          ))}
        </div>
      ))}
    </details>
  )
}

const ITEM_STATUS_COLORS: Record<string, string> = { QUALIFIED: GREEN, MATCH: GREEN, REJECTED: RED, REVIEW: YELLOW }

/** Live "watch it happen" feed — supplementary to the 5s status poll above, fed by
 *  marketing_opportunity_processed / sales_lead_processed over the socket (useSocket.ts's
 *  pipelineRunFeed, filtered by this run's id). Purely additive; never the source of truth for
 *  status or the funnel, which always come from GET /pipeline/runs/:id. */
function LiveFeed({ items }: { items: PipelineRunItemEvent[] | undefined }) {
  if (!items || items.length === 0) return null
  return (
    <div style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
      {items.map((item, i) => (
        <div key={i} style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
          {item.label} — <span style={{ color: ITEM_STATUS_COLORS[item.status] ?? 'inherit' }}>{item.status}</span>
          {item.score != null ? ` (${item.score})` : ''}
        </div>
      ))}
    </div>
  )
}

/** "qualified N · review N · rejected N". Runs saved before `review` existed have no such field
 *  and counted REVIEW inside `rejected`: they keep the legacy two-number summary. */
function outcomeCounts(summary: NonNullable<RunRow['summary']>): string {
  if (summary.review === undefined) return `qualified ${summary.qualified ?? 0} · rejected ${summary.rejected ?? 0}`
  return `qualified ${summary.qualified ?? 0} · review ${summary.review} · rejected ${summary.rejected ?? 0}`
}

function RunCard({ run, onCancel, liveFeed }: { run: RunRow; onCancel: (id: string) => void; liveFeed: PipelineRunItemEvent[] | undefined }) {
  const color = STATUS_COLORS[run.status]
  return (
    <div style={{ border: BORDER, padding: '0.7rem 0.9rem', background: 'rgba(0,212,255,0.03)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 'var(--fs-sm)' }}>
          <strong style={{ textTransform: 'uppercase' }}>{run.mode}</strong>
          {' · '}
          <span style={{ color }}>{run.status.toUpperCase()}</span>
        </span>
        {run.status === 'running' && (
          <button onClick={() => onCancel(run.id)} style={{ ...actionButtonStyle(RED), padding: '0.25rem 0.7rem', fontSize: 'var(--fs-xs)' }}>
            CANCEL
          </button>
        )}
      </div>
      {run.error && <div style={{ fontSize: 'var(--fs-xs)', color: RED, marginTop: '0.4rem' }}>{run.error}</div>}
      {run.status === 'running' && <LiveFeed items={liveFeed} />}
      {run.summary?.all_sources_failed && <AllSourcesFailedBanner />}
      {run.summary && (
        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginTop: '0.4rem' }}>
          {run.mode === 'outbound' ? (
            <span>seeded {run.summary.seeded ?? 0} · processed {run.summary.processed ?? 0} · {outcomeCounts(run.summary)}</span>
          ) : (
            <span>eligible {run.summary.total_fetched ?? 0} · matched {run.summary.total_matched ?? 0} (urgent {run.summary.urgent ?? 0}, high {run.summary.high ?? 0}, low {run.summary.low ?? 0})</span>
          )}
          {run.summary.cancelled && <span style={{ color: YELLOW }}> · cancelled mid-run</span>}
          {run.summary.cost && (
            <div style={{ marginTop: '0.3rem' }}>
              <span>cost: <strong style={{ color: CYAN }}>${run.summary.cost.usd.toFixed(4)}</strong> ({run.summary.cost.calls} call{run.summary.cost.calls === 1 ? '' : 's'}{run.summary.cost.unpriced_calls ? `, ${run.summary.cost.unpriced_calls} without price` : ''})</span>
              {run.summary.cost.note && <div style={{ fontSize: 'var(--fs-xs)', color: YELLOW, marginTop: '0.2rem' }}>{run.summary.cost.note}</div>}
            </div>
          )}
          <FunnelView funnel={run.summary.funnel} />
          <SourceFunnelView bySource={run.summary.funnel_by_source} />
          <SkippedSection bySource={run.summary.funnel_by_source} />
        </div>
      )}
    </div>
  )
}

interface RunsPanelProps {
  token: string | undefined
  /** False while the backend's OUTBOUND_ENABLED is off: Outbound and Both cannot be launched. */
  outboundEnabled: boolean
  onAnyRunFinished: () => void
  liveFeed: Record<string, PipelineRunItemEvent[]>
}

export function RunsPanel({ token, outboundEnabled, onAnyRunFinished, liveFeed }: RunsPanelProps) {
  const { runs, launch, launching, launchError, clearLaunchError, cancel } = usePipelineRun(token, onAnyRunFinished)
  const [mode, setMode] = useState<LaunchMode>('inbound')
  const [seedMode, setSeedMode] = useState<'categories' | 'keywords'>('categories')
  const [seedInput, setSeedInput] = useState('')

  // A paused outbound can never be the effective mode, even if it was picked before the flag loaded.
  const effectiveMode: LaunchMode = outboundEnabled ? mode : 'inbound'
  const needsSeeds = effectiveMode !== 'outbound'
  const terms = parseTerms(seedInput)
  const canLaunch = !launching && (!needsSeeds || terms.length > 0)

  function handleLaunch() {
    clearLaunchError()
    const opts = needsSeeds ? (seedMode === 'categories' ? { categories: terms } : { keywords: terms }) : undefined
    launch(effectiveMode, opts)
  }

  const runList = Object.values(runs).sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime())

  return (
    <div style={{ marginBottom: '1.5rem', border: BORDER, padding: '1rem', background: 'rgba(0,212,255,0.02)' }}>
      <div style={{ display: 'flex', gap: '0.8rem', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <FieldGroup label="MODE">
          <select value={effectiveMode} onChange={e => setMode(e.target.value as LaunchMode)} style={{ ...selectStyle, width: 140 }}>
            <option value="inbound">Inbound</option>
            <option value="outbound" disabled={!outboundEnabled}>Outbound</option>
            <option value="both" disabled={!outboundEnabled}>Both</option>
          </select>
          {!outboundEnabled && <div style={{ color: YELLOW, fontSize: 'var(--fs-xs)', marginTop: '0.3rem' }}>Outbound paused</div>}
        </FieldGroup>

        {needsSeeds && (
          <>
            <FieldGroup label="SEED TYPE">
              <select value={seedMode} onChange={e => setSeedMode(e.target.value as 'categories' | 'keywords')} style={{ ...selectStyle, width: 130 }}>
                <option value="categories">Categories</option>
                <option value="keywords">Keywords</option>
              </select>
            </FieldGroup>
            <FieldGroup label={`${seedMode.toUpperCase()} (comma-separated, max ${MAX_SEED_TERMS})`}>
              <input
                value={seedInput}
                onChange={e => setSeedInput(e.target.value)}
                placeholder="Software Development, Customer Service"
                style={{ ...inputStyle, width: 320 }}
              />
              {seedMode === 'categories' && (
                <CategoryChips value={seedInput} onAdd={term => setSeedInput(prev => containsTerm(prev, term) ? prev : appendTerm(prev, term))} />
              )}
            </FieldGroup>
          </>
        )}

        <button disabled={!canLaunch} onClick={handleLaunch} style={actionButtonStyle(CYAN, !canLaunch)}>
          {launching ? 'STARTING…' : '▶ RUN PIPELINE'}
        </button>
      </div>

      {launchError && <div style={{ marginTop: '0.8rem' }}><ErrorBanner message={launchError.error} code={launchError.code} /></div>}

      {runList.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '1rem' }}>
          {runList.map(run => <RunCard key={run.id} run={run} onCancel={cancel} liveFeed={liveFeed[run.id]} />)}
        </div>
      )}
    </div>
  )
}
