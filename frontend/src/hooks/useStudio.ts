import { useState, useCallback, useRef } from 'react'
import { BACKEND_URL } from '../lib/config'
import type { StudioSession, StudioMessage, StudioModel } from '../types'

const STORAGE_KEY = 'jarvis_studio_sessions'

function loadSessions(): StudioSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as StudioSession[]) : []
  } catch {
    return []
  }
}

function save(sessions: StudioSession[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions.slice(0, 50)))
  } catch { /* storage quota */ }
}

function uid(): string {
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

export function useStudio(token: string | undefined) {
  const [sessions, setSessions] = useState<StudioSession[]>(loadSessions)
  const [activeId, setActiveId] = useState<string | null>(() => loadSessions()[0]?.id ?? null)
  const [model, setModel] = useState<StudioModel>('sonnet')
  const [streaming, setStreaming] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const mutate = useCallback((updater: (prev: StudioSession[]) => StudioSession[]) => {
    setSessions(prev => {
      const next = updater(prev)
      save(next)
      return next
    })
  }, [])

  const createSession = useCallback((): string => {
    const id = uid()
    const session: StudioSession = {
      id,
      title: 'New Session',
      messages: [],
      model,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    mutate(prev => [session, ...prev])
    setActiveId(id)
    return id
  }, [model, mutate])

  const deleteSession = useCallback((id: string) => {
    mutate(prev => {
      const next = prev.filter(s => s.id !== id)
      setActiveId(cur => cur === id ? (next[0]?.id ?? null) : cur)
      return next
    })
  }, [mutate])

  const sendMessage = useCallback(async (content: string) => {
    if (!content.trim() || streaming) return

    const isNew = !activeId
    const targetId = activeId ?? uid()

    const existingMessages: StudioMessage[] = isNew
      ? []
      : (sessions.find(s => s.id === activeId)?.messages ?? [])

    const history = existingMessages.map(m => ({ role: m.role, content: m.content }))

    const userMsg: StudioMessage = {
      id: uid(), role: 'user', content, model,
      timestamp: new Date().toISOString(),
    }
    const asstId = uid()
    const asstMsg: StudioMessage = {
      id: asstId, role: 'assistant', content: '', model,
      timestamp: new Date().toISOString(),
    }

    mutate(prev => {
      if (isNew) {
        const newSession: StudioSession = {
          id: targetId,
          title: content.slice(0, 60),
          messages: [userMsg, asstMsg],
          model,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        return [newSession, ...prev]
      }
      return prev.map(s => s.id !== targetId ? s : {
        ...s,
        title: s.messages.length === 0 ? content.slice(0, 60) : s.title,
        messages: [...s.messages, userMsg, asstMsg],
        updatedAt: new Date().toISOString(),
      })
    })
    if (isNew) setActiveId(targetId)
    setStreaming(true)

    const ctrl = new AbortController()
    abortRef.current = ctrl

    const appendChunk = (chunk: string) => {
      mutate(prev => prev.map(s => s.id !== targetId ? s : {
        ...s,
        messages: s.messages.map(m => m.id !== asstId ? m : { ...m, content: m.content + chunk }),
        updatedAt: new Date().toISOString(),
      }))
    }

    try {
      const res = await fetch(`${BACKEND_URL}/studio/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ message: content, model, history }),
        signal: ctrl.signal,
      })

      if (!res.ok || !res.body) throw new Error('Request failed')

      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const data = line.slice(6)
          if (data === '[DONE]') break
          try {
            const parsed = JSON.parse(data) as { chunk?: string; error?: string }
            if (parsed.error) throw new Error(parsed.error)
            if (parsed.chunk) appendChunk(parsed.chunk)
          } catch (e) {
            if ((e as Error).name !== 'SyntaxError') throw e
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return
      console.error('[Studio]', err)
      mutate(prev => prev.map(s => s.id !== targetId ? s : {
        ...s,
        messages: s.messages.map(m => m.id !== asstId
          ? m
          : { ...m, content: '[Error: request failed]' }
        ),
      }))
    } finally {
      setStreaming(false)
      abortRef.current = null
    }
  }, [activeId, model, sessions, streaming, token, mutate])

  const activeSession = sessions.find(s => s.id === activeId) ?? null

  return {
    sessions,
    activeSession,
    activeId,
    setActiveId,
    model,
    setModel,
    streaming,
    createSession,
    deleteSession,
    sendMessage,
  }
}
