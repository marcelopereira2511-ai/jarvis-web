import { useEffect, useState } from 'react'
import type { ProfileDocumentType, ProfileDocumentVersion } from '../../types'
import { useProfileDocuments } from '../../hooks/useProfileDocuments'
import { CYAN, GREEN, RED, BORDER, inputStyle, actionButtonStyle, FieldGroup, ErrorBanner } from './shared'
import { formatDateTime } from '../../lib/format'

// Mirrors backend/src/services/agents/profileDocuments.ts's CV_MAX_LENGTH/DEFAULT_MAX_LENGTH —
// no endpoint exposes these up front (only a 413's own `details.max_length`, after the fact),
// so this stays a manually-synced mirror, same as any other frontend/backend constant pair here.
const MAX_LENGTHS: Record<ProfileDocumentType, number> = {
  cv: 15_000, profile_md: 8_000, target_roles: 8_000, pivot_narrative: 8_000, offer_preferences: 8_000, icp: 8_000,
}

const LABELS: Record<ProfileDocumentType, string> = {
  cv: 'CV', profile_md: 'Profile', target_roles: 'Target Roles', pivot_narrative: 'Pivot Narrative',
  offer_preferences: 'Offer Preferences', icp: 'Ideal Customer Profile (ICP, outbound only)',
}

function fmtDate(iso: string): string {
  return iso ? formatDateTime(iso) : '—'
}

function VersionHistory({ type, fetchVersions, onRestore, restoring }: {
  type: ProfileDocumentType
  fetchVersions: (type: ProfileDocumentType) => Promise<ProfileDocumentVersion[]>
  onRestore: (versionId: string) => void
  restoring: boolean
}) {
  const [open, setOpen] = useState(false)
  const [versions, setVersions] = useState<ProfileDocumentVersion[] | null>(null)
  const [loading, setLoading] = useState(false)

  function toggle() {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (versions) return
    setLoading(true)
    fetchVersions(type).then(setVersions).catch(() => setVersions([])).finally(() => setLoading(false))
  }

  return (
    <div style={{ marginTop: '0.6rem' }}>
      <button onClick={toggle} style={{ background: 'transparent', border: 'none', color: 'var(--text-cyan-secondary)', fontSize: 'var(--fs-xs)', cursor: 'pointer', padding: 0, fontFamily: 'inherit' }}>
        {open ? '▾ hide history' : '▸ version history'}
      </button>
      {open && (
        <div style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          {loading && <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>Loading…</div>}
          {versions?.length === 0 && <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>No earlier versions.</div>}
          {versions?.map((v, i) => (
            <div key={v.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
              <span>{i === 0 ? 'current' : fmtDate(v.updated_at)} · {v.length} chars</span>
              {i !== 0 && (
                <button disabled={restoring} onClick={() => onRestore(v.id)} style={{ ...actionButtonStyle(CYAN, restoring), padding: '0.2rem 0.6rem', fontSize: 'var(--fs-xs)' }}>
                  RESTORE
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function DocumentCard({ type, content, versionId, updatedAt, hooks }: {
  type: ProfileDocumentType
  content: string
  versionId: string | null
  updatedAt: string | null
  hooks: ReturnType<typeof useProfileDocuments>
}) {
  const [draft, setDraft] = useState(content)
  const [dirty, setDirty] = useState(false)

  // Only resync from the loaded document when nothing local is being edited — a save's own
  // response never carries content, so this only fires after a fresh GET (initial load, or a
  // restore/save's refetch when this card wasn't the one being typed in).
  useEffect(() => {
    if (!dirty) setDraft(content)
  }, [content, dirty])

  const maxLength = MAX_LENGTHS[type]
  const isSaving = hooks.savingType === type
  const error = hooks.saveError?.type === type ? hooks.saveError : null
  const overLimit = draft.length > maxLength
  const shrinkBlocked = error?.code === 'SHRINK_CONFIRMATION_REQUIRED'

  async function doSave(confirmShrink?: boolean) {
    const result = await hooks.save(type, draft, confirmShrink)
    if (result) setDirty(false)
  }

  return (
    <div style={{ border: BORDER, padding: '1rem', background: 'rgba(0,212,255,0.03)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '0.6rem' }}>
        <span style={{ fontSize: 'var(--fs-md)', fontWeight: 'bold', color: CYAN }}>{LABELS[type]}</span>
        <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)' }}>
          {versionId ? `v. ${fmtDate(updatedAt ?? '')}` : 'never saved'}
        </span>
      </div>

      <textarea
        value={draft}
        onChange={e => { setDraft(e.target.value); setDirty(true) }}
        rows={type === 'cv' ? 16 : 8}
        style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.6, fontFamily: 'monospace' }}
      />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.4rem' }}>
        <span style={{ fontSize: 'var(--fs-xs)', color: overLimit ? 'var(--text-red)' : 'var(--text-secondary)' }}>
          {draft.length.toLocaleString()} / {maxLength.toLocaleString()} chars
        </span>
        <button
          disabled={isSaving || !dirty || draft.trim() === '' || overLimit}
          onClick={() => doSave()}
          style={actionButtonStyle(GREEN, isSaving || !dirty || draft.trim() === '' || overLimit)}
        >
          {isSaving ? 'SAVING…' : 'SAVE'}
        </button>
      </div>

      {error && !shrinkBlocked && <div style={{ marginTop: '0.6rem' }}><ErrorBanner message={error.error} code={error.code} /></div>}

      {shrinkBlocked && (
        <div style={{ marginTop: '0.6rem' }}>
          <ErrorBanner message={error!.error} code={error!.code} />
          <button disabled={isSaving} onClick={() => doSave(true)} style={actionButtonStyle(RED, isSaving)}>
            SAVE ANYWAY (confirm shrink)
          </button>
        </div>
      )}

      <VersionHistory
        type={type}
        fetchVersions={hooks.fetchVersions}
        restoring={isSaving}
        onRestore={versionIdToRestore => hooks.restore(type, versionIdToRestore).then(result => { if (result) setDirty(false) })}
      />
    </div>
  )
}

export function MyProfileTab({ token }: { token: string | undefined }) {
  const hooks = useProfileDocuments(token)

  if (hooks.loading && !hooks.documents) return <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-sm)' }}>LOADING…</div>
  if (hooks.loadError) return <ErrorBanner message={hooks.loadError} />

  return (
    <div>
      <FieldGroup label="">
        <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-xs)', marginBottom: '1rem' }}>
          These documents feed every prompt that drafts outreach or applications on your behalf. Every save keeps the
          previous version — nothing is ever overwritten or lost.
        </div>
      </FieldGroup>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {hooks.types.map(type => {
          const doc = hooks.documents?.[type] ?? null
          return (
            <DocumentCard
              key={type}
              type={type}
              content={doc?.content ?? ''}
              versionId={doc?.version_id ?? null}
              updatedAt={doc?.updated_at ?? null}
              hooks={hooks}
            />
          )
        })}
      </div>
    </div>
  )
}
