import { useEffect, useState } from 'react'
import type { LeadAction, LeadKind, OutboundSource, InboundSource } from '../../types'
import { useLeadDetail } from '../../hooks/usePipelineLeads'
import { usePipelineActions } from '../../hooks/usePipelineActions'
import {
  CYAN, GREEN, YELLOW, RED, BLUE, inputStyle, selectStyle, actionButtonStyle,
  SectionTitle, DecisionBadge, ErrorBanner, SourceAttribution,
} from './shared'
import { WorkQueueList } from './WorkQueueList'
import { formatDateTime } from '../../lib/format'

function asOutboundSource(kind: LeadKind, source: OutboundSource | InboundSource): OutboundSource | null {
  return kind === 'outbound' ? (source as OutboundSource) : null
}

/** score_breakdown's keys/count vary by opportunity_type (4 for outbound/freelance, 5 for
 *  employment) — never a fixed dimension list. Bars are scaled against the largest value
 *  present in THIS breakdown, purely for visual proportion; it is not a claim about any
 *  dimension's true maximum. */
function ScoreBreakdown({ breakdown }: { breakdown: Record<string, number | null> | null }) {
  if (!breakdown) return null
  const entries = Object.entries(breakdown)
  const localMax = Math.max(1, ...entries.map(([, v]) => v ?? 0))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', margin: '0.9rem 0 1.5rem' }}>
      {entries.map(([key, value]) => (
        <div key={key} style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
          <span style={{ width: 130, color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>{key.replace(/_/g, ' ')}</span>
          <div style={{ flex: 1, height: 8, background: 'rgba(255,255,255,0.05)' }}>
            <div style={{ width: `${((value ?? 0) / localMax) * 100}%`, height: '100%', background: CYAN }} />
          </div>
          <span style={{ width: 40, color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', textAlign: 'right' }}>{value ?? '—'}</span>
        </div>
      ))}
    </div>
  )
}

function TextBlock({ title, text }: { title: string; text: string | null | undefined }) {
  if (!text) return null
  return (
    <>
      <SectionTitle>{title}</SectionTitle>
      <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', lineHeight: 1.6, margin: '0.7rem 0 1.3rem', whiteSpace: 'pre-wrap' }}>{text}</p>
    </>
  )
}

interface DetailProps {
  token: string | undefined
  leadRef: { kind: LeadKind; id: string } | null
  onMutated: () => void
}

function LeadDetailPanel({ token, leadRef, onMutated }: DetailProps) {
  const { detail, loading, error, refetch } = useLeadDetail(token, leadRef)
  const actions = usePipelineActions(token)

  const [reason, setReason] = useState('')
  const [instruction, setInstruction] = useState('')
  const [editing, setEditing] = useState(false)
  const [sendText, setSendText] = useState('')
  const [sendPreview, setSendPreview] = useState<{ to: string; subject: string | null; text: string } | null>(null)
  const [chosenType, setChosenType] = useState<'inbound_freelance' | 'inbound_employment'>('inbound_freelance')

  useEffect(() => {
    setSendText(detail?.draft_content ?? '')
    setSendPreview(null)
    setEditing(false)
    setInstruction('')
    setReason('')
    // Resets local edit state only when the SELECTED lead changes, not on every detail refetch
    // (a refetch after e.g. approve must not clobber sendText while the human is mid-edit).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id])

  if (!leadRef) return <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-md)' }}>Select an opportunity from the work queue to see its detail and actions.</div>
  if (loading && !detail) return <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)' }}>LOADING…</div>
  if (error) return <ErrorBanner message={error} />
  if (!detail) return null

  const { kind } = leadRef
  const busy = actions.pendingId === detail.id
  const has = (action: LeadAction) => detail.allowed_actions.includes(action)

  async function afterMutation() {
    refetch()
    onMutated()
  }

  async function doApprove() { await actions.approve(kind, detail!.id); afterMutation() }
  async function doReject() { await actions.reject(kind, detail!.id, reason || undefined); afterMutation() }
  async function doPromote() {
    await actions.promote(kind, detail!.id, detail!.promote_requires_opportunity_type ? chosenType : undefined)
    afterMutation()
  }
  async function doGenerate(regenerate: boolean) { await actions.generate(kind, detail!.id, { regenerate }); afterMutation() }
  async function doMarkSubmitted() { await actions.markSubmitted(kind, detail!.id); afterMutation() }
  async function doEdit() {
    if (!instruction.trim()) return
    await actions.edit(kind, detail!.id, instruction.trim())
    setEditing(false)
    setInstruction('')
    afterMutation()
  }
  async function doPreviewSend() {
    const outboundSource = detail!.source as OutboundSource
    if (!outboundSource.outreach_email) return
    const result = await actions.send<{ dry_run: true; would_send: { to: string; subject: string | null; text: string } }>(
      kind, detail!.id, sendText, outboundSource.outreach_email, true
    )
    setSendPreview(result.would_send)
  }

  const hasDraft = detail.queue !== 'draft'
  const isEmployment = detail.opportunity_type === 'inbound_employment'

  return (
    <div style={{ maxWidth: 760 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '0.6rem' }}>
        <span style={{ fontSize: 'var(--fs-xl)', fontWeight: 'bold', color: CYAN }}>{detail.display_name}</span>
        {detail.review_reason ? (
          <span style={{ color: YELLOW, fontSize: 'var(--fs-sm)', letterSpacing: '0.06em' }}>REVIEW · {detail.review_reason}</span>
        ) : (
          <DecisionBadge decision={detail.decision} />
        )}
      </div>

      <div style={{ display: 'flex', gap: '1rem', color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', marginBottom: '1.3rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <span>{kind} · {detail.opportunity_type ?? '—'} · {detail.match_score != null ? `score ${detail.match_score}` : 'not scored'}</span>
        <SourceAttribution sourceType={detail.source_type} originalUrl={detail.original_url} />
        {detail.hard_filter_triggered && <span style={{ color: RED }}>hard filter: {detail.hard_filter_triggered}</span>}
      </div>

      {(() => {
        const outboundSource = asOutboundSource(kind, detail.source)
        if (!outboundSource) return null
        return (
          <div style={{ display: 'flex', gap: '1rem', color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', marginBottom: '1.3rem', flexWrap: 'wrap' }}>
            {outboundSource.company_website && <a href={outboundSource.company_website} target="_blank" rel="noreferrer" style={{ color: CYAN }}>{outboundSource.company_website.replace(/^https?:\/\//, '')}</a>}
            <span style={{ color: outboundSource.outreach_email ? 'inherit' : RED }}>{outboundSource.outreach_email ?? 'No email found'}</span>
            {outboundSource.company_linkedin && <a href={outboundSource.company_linkedin} target="_blank" rel="noreferrer" style={{ color: CYAN }}>LinkedIn</a>}
          </div>
        )
      })()}

      <SectionTitle>SCORE BREAKDOWN</SectionTitle>
      <ScoreBreakdown breakdown={detail.score_breakdown} />

      <TextBlock title="FIT RATIONALE" text={detail.fit_rationale} />
      <TextBlock title="MATCH SUMMARY" text={detail.match_summary} />

      {detail.flags.length > 0 && (
        <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '1.3rem', flexWrap: 'wrap' }}>
          {detail.flags.map(f => (
            <span key={f} style={{ fontSize: 'var(--fs-xs)', color: YELLOW, border: `1px solid ${YELLOW}40`, background: `${YELLOW}18`, padding: '0.15rem 0.4rem' }}>{f}</span>
          ))}
        </div>
      )}

      {kind === 'outbound' && (
        <>
          <SectionTitle>EMAIL DRAFT</SectionTitle>
          {hasDraft ? (
            <textarea
              value={sendText}
              onChange={e => setSendText(e.target.value)}
              rows={10}
              style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.6, margin: '0.9rem 0' }}
            />
          ) : (
            <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', margin: '0.9rem 0' }}>No draft yet — use GENERATE below.</div>
          )}
          {sendPreview && (
            <div style={{ border: `1px solid ${GREEN}40`, background: `${GREEN}0c`, padding: '0.8rem', fontSize: 'var(--fs-xs)', lineHeight: 1.6, whiteSpace: 'pre-wrap', marginBottom: '1rem' }}>
              <div style={{ color: GREEN, marginBottom: '0.4rem' }}>DRY-RUN PREVIEW — nothing was sent (OUTREACH_LIVE_SEND is off)</div>
              <div><strong>To:</strong> {sendPreview.to}</div>
              <div><strong>Subject:</strong> {sendPreview.subject}</div>
              <div style={{ marginTop: '0.4rem' }}>{sendPreview.text}</div>
            </div>
          )}
        </>
      )}

      {kind === 'inbound' && !isEmployment && (
        <>
          <SectionTitle>PROPOSAL DRAFT</SectionTitle>
          {detail.draft_content
            ? <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', lineHeight: 1.6, margin: '0.9rem 0', whiteSpace: 'pre-wrap' }}>{detail.draft_content}</p>
            : <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', margin: '0.9rem 0' }}>No draft yet — use GENERATE below.</div>}
        </>
      )}

      {kind === 'inbound' && isEmployment && (
        <>
          <SectionTitle>APPLICATION PACKAGE</SectionTitle>
          {(() => {
            const pkg = (detail.source as InboundSource).application_package
            if (!pkg) return <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', margin: '0.9rem 0' }}>No package yet — use GENERATE below.</div>
            return (
              <div style={{ margin: '0.9rem 0', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div>
                  <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginBottom: '0.3rem' }}>CV SUMMARY</div>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{pkg.cv_summary}</p>
                </div>
                <div>
                  <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginBottom: '0.3rem' }}>COVER LETTER</div>
                  <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{pkg.cover_letter}</p>
                </div>
                {pkg.typical_answers.map((qa, i) => (
                  <div key={i}>
                    <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginBottom: '0.3rem' }}>{qa.question}</div>
                    <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{qa.answer}</p>
                  </div>
                ))}
              </div>
            )
          })()}
        </>
      )}

      {actions.error && <div style={{ marginBottom: '0.8rem' }}><ErrorBanner message={actions.error.error} code={actions.error.code} /></div>}

      {detail.promote_requires_opportunity_type && has('promote') && (
        <div style={{ marginBottom: '0.8rem', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <span style={{ fontSize: 'var(--fs-xs)', color: YELLOW }}>Type uncertain — choose one before promoting:</span>
          <select value={chosenType} onChange={e => setChosenType(e.target.value as typeof chosenType)} style={{ ...selectStyle, width: 180 }}>
            <option value="inbound_freelance">Freelance</option>
            <option value="inbound_employment">Employment</option>
          </select>
        </div>
      )}

      {editing && (
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.8rem' }}>
          <input
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') doEdit(); if (e.key === 'Escape') setEditing(false) }}
            placeholder="Edit instruction (e.g. 'shorten it', 'mention the free trial')..."
            autoFocus
            style={inputStyle}
          />
          <button disabled={busy} onClick={doEdit} style={actionButtonStyle(CYAN, busy)}>OK</button>
        </div>
      )}

      {!editing && has('reject') && (
        <div style={{ marginBottom: '0.8rem' }}>
          <input value={reason} onChange={e => setReason(e.target.value)} placeholder="Rejection reason (optional)" style={{ ...inputStyle, width: 260 }} />
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
        {has('promote') && (
          <button disabled={busy} onClick={doPromote} style={actionButtonStyle(CYAN, busy)}>PROMOTE</button>
        )}
        {has('generate') && (
          <button disabled={busy} onClick={() => doGenerate(hasDraft)} style={actionButtonStyle(YELLOW, busy)}>{hasDraft ? 'REGENERATE' : 'GENERATE'}</button>
        )}
        {has('approve') && (
          <button disabled={busy} onClick={doApprove} style={actionButtonStyle(GREEN, busy)}>APPROVE</button>
        )}
        {has('edit') && !editing && (
          <button disabled={busy} onClick={() => setEditing(true)} style={actionButtonStyle(YELLOW, busy)}>EDIT</button>
        )}
        {kind === 'outbound' && has('send') && (
          <button disabled={busy} onClick={doPreviewSend} style={actionButtonStyle(BLUE, busy)}>PREVIEW SEND (dry-run)</button>
        )}
        {has('mark_submitted') && (
          <button disabled={busy} onClick={doMarkSubmitted} style={actionButtonStyle(GREEN, busy)}>MARK SUBMITTED</button>
        )}
        {has('reject') && (
          <button disabled={busy} onClick={doReject} style={actionButtonStyle(RED, busy)}>REJECT</button>
        )}
      </div>

      {detail.history.length > 0 && (
        <div style={{ marginTop: '2rem' }}>
          <SectionTitle>HISTORY</SectionTitle>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', marginTop: '0.7rem' }}>
            {detail.history.map(h => (
              <div key={h.id} style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
                {formatDateTime(h.created_at)} · {h.action}{h.dry_run ? ' (dry-run)' : ''}{h.actor_email ? ` · ${h.actor_email}` : ''}{h.note ? ` — ${h.note}` : ''}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

interface Props {
  token: string | undefined
  leadRef: { kind: LeadKind; id: string } | null
  onSelectLead: (kind: LeadKind, id: string) => void
  onMutated: () => void
  refreshTick: number
}

/** Work queue (Inbound / Outbound, waiting on the human) on the left, the selected lead on the right. */
export function ApplicationTab({ token, leadRef, onSelectLead, onMutated, refreshTick }: Props) {
  const [history, setHistory] = useState(false)
  return (
    <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'flex-start' }}>
      <div style={{ width: 340, flexShrink: 0 }}>
        <WorkQueueList
          token={token}
          history={history}
          onToggleHistory={() => setHistory(h => !h)}
          selected={leadRef}
          onSelect={onSelectLead}
          refreshTick={refreshTick}
        />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <LeadDetailPanel token={token} leadRef={leadRef} onMutated={onMutated} />
      </div>
    </div>
  )
}
