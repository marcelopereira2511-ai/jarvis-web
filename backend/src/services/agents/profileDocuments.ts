import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { REQUIRED_PROFILE_DOCUMENT_TYPES, resetProfileContextCache } from './profileContext'
import { PipelineError } from './pipeline/errors'

// Read/write surface for the "My Profile" documents. Every save INSERTs a new row — nothing
// is ever updated or deleted — so each earlier version stays in the table and can be restored.
// profileContext.ts already reads the most recent row per type, so no read path changes.
//
// The documents hold personal data (the CV has phone and email): nothing here logs, or puts
// into an error message, any document content — only its type and length.

const TABLE = 'profile_documents'

export const PROFILE_DOCUMENT_TYPES = [...REQUIRED_PROFILE_DOCUMENT_TYPES, 'icp'] as const
export type ProfileDocumentType = (typeof PROFILE_DOCUMENT_TYPES)[number]

const CV_MAX_LENGTH = 15_000
const DEFAULT_MAX_LENGTH = 8_000
// A save that more than halves the current document is far more likely an accidental
// truncation than an edit, so it needs an explicit confirm_shrink.
const SHRINK_CONFIRMATION_RATIO = 0.5

export function maxLengthFor(type: ProfileDocumentType): number {
  return type === 'cv' ? CV_MAX_LENGTH : DEFAULT_MAX_LENGTH
}

export interface ProfileDocument {
  content: string
  updated_at: string
  version_id: string
  length: number
}

export interface ProfileDocumentVersion {
  id: string
  updated_at: string
  length: number
}

export interface SaveResult {
  type: ProfileDocumentType
  version_id: string
  updated_at: string
  length: number
  unchanged: boolean
}

export type SaveInput = { content: string; confirm_shrink?: boolean } | { restore_from: string; confirm_shrink?: boolean }

interface DocumentRow {
  id: string
  document_type: string
  content: string | null
  updated_at: string | null
}

let supabase: SupabaseClient | null = null

function getSupabaseClient(): SupabaseClient {
  if (supabase) return supabase
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY
  if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SECRET_KEY not set')
  supabase = createClient(url, key)
  return supabase
}

// Supabase error messages are passed through by code only, so a server error can never
// echo document content into a log line.
function storageError(action: string, type: string, error: { code?: string }): Error {
  return new Error(`[Profile] Failed to ${action} ${TABLE} (type=${type}, code=${error.code ?? 'unknown'})`)
}

async function readRows(type?: ProfileDocumentType): Promise<DocumentRow[]> {
  let query = getSupabaseClient().from(TABLE).select('id, document_type, content, updated_at')
  if (type) query = query.eq('document_type', type)
  const { data, error } = await query.order('updated_at', { ascending: false })
  if (error) throw storageError('read', type ?? 'all', error)
  return (data ?? []) as DocumentRow[]
}

// Same winner as profileContext.latestContentByType: newest non-blank row per type.
function latestNonBlank(rows: DocumentRow[], type: string): DocumentRow | null {
  return rows.find(row => row.document_type === type && (row.content?.trim() ?? '') !== '') ?? null
}

function toDocument(row: DocumentRow): ProfileDocument {
  const content = row.content ?? ''
  return { content, updated_at: row.updated_at ?? '', version_id: row.id, length: content.length }
}

/** The current version of each of the six document types (null when never written). */
export async function listDocuments(): Promise<Record<ProfileDocumentType, ProfileDocument | null>> {
  const rows = await readRows()
  return Object.fromEntries(
    PROFILE_DOCUMENT_TYPES.map(type => {
      const latest = latestNonBlank(rows, type)
      return [type, latest ? toDocument(latest) : null]
    })
  ) as Record<ProfileDocumentType, ProfileDocument | null>
}

/** Every saved version of one type, newest first — metadata only, never content. */
export async function listVersions(type: ProfileDocumentType): Promise<ProfileDocumentVersion[]> {
  const rows = await readRows(type)
  return rows.map(row => ({ id: row.id, updated_at: row.updated_at ?? '', length: row.content?.length ?? 0 }))
}

function resolveContent(type: ProfileDocumentType, input: SaveInput, rows: DocumentRow[]): string {
  if ('restore_from' in input) {
    const version = rows.find(row => row.id === input.restore_from)
    if (!version) throw new PipelineError(404, 'NOT_FOUND', `No ${type} version found with id "${input.restore_from}"`)
    return version.content ?? ''
  }
  return input.content
}

/**
 * Saves a new version of a document (never overwrites) and drops the in-memory profile cache
 * so the next qualifier/matcher run reads it. Rejects empty content (profileContext would
 * silently keep the previous version), content over the type's limit, and — without
 * confirm_shrink — anything under half the current length. Saving identical content is a
 * no-op (no duplicate version).
 */
export async function saveDocument(type: ProfileDocumentType, input: SaveInput): Promise<SaveResult> {
  const rows = await readRows(type)
  const content = resolveContent(type, input, rows)

  if (content.trim() === '') throw new PipelineError(400, 'EMPTY_CONTENT', `The ${type} document cannot be empty`)

  const maxLength = maxLengthFor(type)
  if (content.length > maxLength) {
    throw new PipelineError(413, 'TOO_LARGE', `The ${type} document is ${content.length} characters (max ${maxLength})`, {
      length: content.length,
      max_length: maxLength,
    })
  }

  const current = latestNonBlank(rows, type)
  if (current && current.content === content) {
    return { type, version_id: current.id, updated_at: current.updated_at ?? '', length: content.length, unchanged: true }
  }

  const currentLength = current?.content?.length ?? 0
  if (current && content.length < currentLength * SHRINK_CONFIRMATION_RATIO && !input.confirm_shrink) {
    throw new PipelineError(
      409,
      'SHRINK_CONFIRMATION_REQUIRED',
      `The new ${type} is ${content.length} characters, less than half of the current ${currentLength} — resend with confirm_shrink: true if that is intended`,
      { length: content.length, current_length: currentLength }
    )
  }

  const now = new Date().toISOString()
  const { data, error } = await getSupabaseClient()
    .from(TABLE)
    .insert({ document_type: type, content, created_at: now, updated_at: now })
    .select('id, updated_at')
    .single()
  if (error || !data) throw storageError('insert into', type, error ?? {})

  resetProfileContextCache()

  const saved = data as { id: string; updated_at: string }
  return { type, version_id: saved.id, updated_at: saved.updated_at, length: content.length, unchanged: false }
}
