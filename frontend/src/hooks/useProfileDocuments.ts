import { useCallback, useEffect, useState } from 'react'
import { BACKEND_URL } from '../lib/config'
import { PROFILE_DOCUMENT_TYPES } from '../types'
import type { ProfileDocument, ProfileDocumentType, ProfileDocumentVersion, ProfileSaveResult, PipelineErrorBody } from '../types'

function authHeader(token: string | undefined): HeadersInit {
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

/** GET/PUT /pipeline/profile-documents — the "My Profile" tab's 6 documents. PUT never returns
 *  content (only version_id/updated_at/length) — callers keep whatever they just typed as the
 *  displayed content, they don't wait for a round-trip to show it. */
export function useProfileDocuments(token: string | undefined) {
  const [documents, setDocuments] = useState<Record<ProfileDocumentType, ProfileDocument | null> | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [savingType, setSavingType] = useState<ProfileDocumentType | null>(null)
  const [saveError, setSaveError] = useState<(PipelineErrorBody & { type: ProfileDocumentType }) | null>(null)

  const refetch = useCallback(() => {
    setLoading(true)
    setLoadError(null)
    fetch(`${BACKEND_URL}/pipeline/profile-documents`, { headers: authHeader(token) })
      .then(async r => {
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Failed to load profile documents')
        return data.documents as Record<ProfileDocumentType, ProfileDocument | null>
      })
      .then(setDocuments)
      .catch(err => setLoadError(err instanceof Error ? err.message : 'Failed to load profile documents'))
      .finally(() => setLoading(false))
  }, [token])

  useEffect(() => { refetch() }, [refetch])

  const save = useCallback(
    async (type: ProfileDocumentType, content: string, confirmShrink?: boolean): Promise<ProfileSaveResult | null> => {
      setSavingType(type)
      setSaveError(null)
      try {
        const res = await fetch(`${BACKEND_URL}/pipeline/profile-documents/${type}`, {
          method: 'PUT',
          headers: authHeader(token),
          body: JSON.stringify({ content, confirm_shrink: confirmShrink }),
        })
        const data = await res.json()
        if (!res.ok) {
          setSaveError({ type, error: data.error ?? 'Failed to save', code: data.code ?? 'UNKNOWN', details: data.details })
          return null
        }
        refetch()
        return data.document as ProfileSaveResult
      } catch (err) {
        setSaveError({ type, error: err instanceof Error ? err.message : 'Failed to save', code: 'NETWORK' })
        return null
      } finally {
        setSavingType(null)
      }
    },
    [token, refetch]
  )

  const restore = useCallback(
    async (type: ProfileDocumentType, versionId: string): Promise<ProfileSaveResult | null> => {
      setSavingType(type)
      setSaveError(null)
      try {
        const res = await fetch(`${BACKEND_URL}/pipeline/profile-documents/${type}`, {
          method: 'PUT',
          headers: authHeader(token),
          body: JSON.stringify({ restore_from: versionId }),
        })
        const data = await res.json()
        if (!res.ok) {
          setSaveError({ type, error: data.error ?? 'Failed to restore', code: data.code ?? 'UNKNOWN', details: data.details })
          return null
        }
        refetch()
        return data.document as ProfileSaveResult
      } finally {
        setSavingType(null)
      }
    },
    [token, refetch]
  )

  const fetchVersions = useCallback(
    async (type: ProfileDocumentType): Promise<ProfileDocumentVersion[]> => {
      const res = await fetch(`${BACKEND_URL}/pipeline/profile-documents/${type}/versions`, { headers: authHeader(token) })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to load versions')
      return data.versions as ProfileDocumentVersion[]
    },
    [token]
  )

  return {
    documents,
    loading,
    loadError,
    savingType,
    saveError,
    clearSaveError: () => setSaveError(null),
    save,
    restore,
    fetchVersions,
    types: PROFILE_DOCUMENT_TYPES,
  }
}
