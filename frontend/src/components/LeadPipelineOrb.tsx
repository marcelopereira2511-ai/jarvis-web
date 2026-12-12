import type { PipelineLastRun, PipelineStatsSummary } from '../types'

type OrbState = 'idle' | 'running' | 'waiting' | 'error'

const ORANGE = '#FF8C00'
const DIM = 'var(--text-secondary)'

interface Props {
  stats: PipelineStatsSummary | null
  statsError: string | null
  /** Outbound config fell back to the default seed (sales_config unreadable). */
  configWarning: string | null
  onOpen: () => void
}

function quotaExhausted(stats: PipelineStatsSummary | null): boolean {
  const quota = stats?.remotive_quota
  return quota != null && quota.used >= quota.limit
}

function runFailed(run: PipelineLastRun | null | undefined): boolean {
  return run?.status === 'failed' || run?.status === 'interrupted'
}

/** The last launch: both sides of a "both" run, otherwise the single newest run. */
function lastRunsOf(stats: PipelineStatsSummary | null | undefined): PipelineLastRun[] {
  if (stats?.last_runs && stats.last_runs.length > 0) return stats.last_runs
  return stats?.last_run ? [stats.last_run] : []
}

/** Items waiting on the human. Outbound ones stop counting while outbound is paused. */
function awaitingOf(stats: PipelineStatsSummary): number {
  if (stats.outbound_enabled !== false) return stats.work_queue.total
  return stats.work_queue_by_kind?.inbound ?? stats.work_queue.total
}

/** running > last run failed > waiting on the human > quota exhausted > idle. */
function orbStateOf(stats: PipelineStatsSummary | null, statsError: string | null): { state: OrbState; message: string } {
  if (statsError || !stats) return { state: statsError ? 'error' : 'idle', message: statsError ? 'STATS UNAVAILABLE' : 'LOADING…' }
  const runs = lastRunsOf(stats)
  const running = runs.filter(run => run.status === 'running')
  if (running.length > 0) return { state: 'running', message: `RUNNING (${running.map(run => run.mode.toUpperCase()).join(' + ')})` }
  if (runs.some(runFailed)) return { state: 'error', message: 'LAST RUN FAILED' }
  const awaiting = awaitingOf(stats)
  if (awaiting > 0) return { state: 'waiting', message: `${awaiting} AWAITING` }
  if (quotaExhausted(stats)) return { state: 'error', message: 'REMOTIVE QUOTA EXHAUSTED' }
  return { state: 'idle', message: 'IDLE' }
}

function scoredLabel(run: PipelineLastRun): string {
  const summary = run.summary as { funnel?: { scored?: number }; processed?: number } | null
  if (run.mode === 'inbound') {
    const scored = summary?.funnel?.scored
    return typeof scored === 'number' ? `${scored} jobs scored` : 'scored n/a'
  }
  const processed = summary?.processed
  return typeof processed === 'number' ? `${processed} leads scored` : 'scored n/a'
}

function runDetail(run: PipelineLastRun): string {
  return run.status === 'running' ? 'running' : scoredLabel(run)
}

function lastRunLabel(runs: PipelineLastRun[]): string {
  if (runs.length === 0) return 'none'
  const time = new Date(runs[0].started_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  if (runs.length === 1) return `${time} · ${runDetail(runs[0])}`
  // A "both" launch: name each side so neither is mistaken for the whole run.
  return `${time} · ${runs.map(run => `${run.mode} ${runDetail(run)}`).join(' · ')}`
}

function Line({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <div style={{ lineHeight: 1.3 }}>
      <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.12em', color: DIM }}>{label}</div>
      <div style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.04em', color: alert ? ORANGE : '#A0E8FF' }}>{value}</div>
    </div>
  )
}

export function LeadPipelineOrb({ stats, statsError, configWarning, onOpen }: Props) {
  const { state, message } = orbStateOf(stats, statsError)
  const waitingIn = stats?.work_queue_by_kind?.inbound
  const waitingOut = stats?.work_queue_by_kind?.outbound
  const outboundPaused = stats?.outbound_enabled === false
  const lastRuns = lastRunsOf(stats)
  const awaiting = stats ? awaitingOf(stats) : 0
  const quota = stats?.remotive_quota
  const attention = state === 'waiting' || state === 'error'

  return (
    <div className="lp-orb">
      <div className="lp-orb-title" style={{ fontSize: 'var(--fs-xs)', letterSpacing: '0.22em', color: 'var(--text-cyan-secondary)' }}>LEAD PIPELINE</div>

      <button
        type="button"
        className={`lp-orb-button lp-orb--${state}`}
        onClick={onOpen}
        aria-label={`Lead Pipeline: ${message}. Open the Agent Dashboard`}
        title="Open the Agent Dashboard"
        style={{
          position: 'relative', width: '100%', maxWidth: 150, aspectRatio: '1 / 1',
          background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
        }}
      >
        <span className="lp-orb-halo" aria-hidden="true" />
        <img className="lp-orb-img" src="/lead-pipeline-orb.jpg" alt="" draggable={false} />
        {state === 'waiting' && stats && (
          <span
            aria-hidden="true"
            style={{
              position: 'absolute', top: '6%', right: '6%', minWidth: 22, height: 22, padding: '0 5px',
              borderRadius: 11, background: 'rgba(5,10,20,0.85)', border: `1px solid ${ORANGE}`,
              color: ORANGE, fontSize: 'var(--fs-xs)', lineHeight: '20px', textAlign: 'center',
            }}
          >
            {awaiting}
          </span>
        )}
      </button>

      <div className="lp-orb-details">
        <Line label="STATUS" value={message} alert={attention} />
        <Line label="LAST RUN" value={statsError ? 'unavailable' : lastRunLabel(lastRuns)} alert={lastRuns.some(runFailed)} />
        <Line
          label="AWAITING APPROVAL"
          value={
            waitingIn == null || waitingOut == null
              ? 'unavailable'
              : outboundPaused
                ? `${waitingIn} (in ${waitingIn} · outbound paused)`
                : `${waitingIn + waitingOut} (in ${waitingIn} · out ${waitingOut})`
          }
          alert={awaiting > 0}
        />
        <Line
          label="REMOTIVE QUOTA TODAY"
          value={quota ? `${quota.used}/${quota.limit}` : 'unavailable'}
          alert={quotaExhausted(stats)}
        />
        {configWarning && <Line label="CONFIG OUTBOUND" value="default seed" alert />}
      </div>
    </div>
  )
}
