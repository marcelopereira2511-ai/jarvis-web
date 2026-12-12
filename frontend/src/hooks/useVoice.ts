import { useEffect, useRef, useState, useCallback } from 'react'
import { BACKEND_URL } from '../lib/config'
import type { ModelOverride } from '../types'
const VOLUME_THRESHOLD = 20
const SILENCE_DURATION_MS = 1500
const MIN_RECORDING_MS = 400
const MAX_RECORDING_MS = 15000

export type VoiceState = 'idle' | 'listening' | 'recording' | 'processing' | 'responding'

export interface TranscriptResult {
  wakeWord: boolean
  text: string
  rawText: string
  language: string
  response: string | null
  costUsd: number | null
  audioB64: string | null
  durationMs: number | null
}

function playAudioB64(b64: string, mime: string = 'audio/mpeg'): Promise<void> {
  return new Promise((resolve) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const blob = new Blob([bytes], { type: mime })
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    const cleanup = () => { URL.revokeObjectURL(url); resolve() }
    audio.onended = cleanup
    audio.onerror = cleanup
    audio.play().catch(cleanup)
  })
}

export function useVoice(
  onTranscript?: (result: TranscriptResult) => void,
  accessToken?: string | null,
  /** The HUD model selector's choice; null/undefined = AUTO. Read at send time. */
  modelOverride?: ModelOverride | null,
) {
  const [state, setState] = useState<VoiceState>('idle')
  const modelOverrideRef = useRef(modelOverride)
  modelOverrideRef.current = modelOverride
  const [error, setError] = useState<string | null>(null)

  const streamRef = useRef<MediaStream | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const rafRef = useRef<number | null>(null)
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isRecordingRef = useRef(false)
  const stateRef = useRef<VoiceState>('idle')

  const updateState = useCallback((s: VoiceState) => {
    stateRef.current = s
    setState(s)
  }, [])

  const clearTimers = useCallback(() => {
    if (silenceTimerRef.current) { clearTimeout(silenceTimerRef.current); silenceTimerRef.current = null }
    if (maxTimerRef.current) { clearTimeout(maxTimerRef.current); maxTimerRef.current = null }
  }, [])

  const sendAudio = useCallback(async (blob: Blob) => {
    if (blob.size < 1000) return

    updateState('processing')
    try {
      const override = modelOverrideRef.current
      const query = override ? `?${new URLSearchParams({ provider: override.provider, model: override.model_id })}` : ''
      const res = await fetch(`${BACKEND_URL}/voice${query}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/webm',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: blob,
      })

      if (!res.ok) {
        const { error: msg } = await res.json().catch(() => ({ error: 'Unknown error' }))
        throw new Error(msg)
      }

      const data = await res.json()
      onTranscript?.({
        wakeWord: data.wake_word,
        text: data.text,
        rawText: data.raw_text,
        language: data.language,
        response: data.response ?? null,
        costUsd: data.cost_usd ?? null,
        audioB64: data.audio_b64 ?? null,
        durationMs: data.duration_ms ?? null,
      })

      if (data.audio_b64) {
        updateState('responding')
        await playAudioB64(data.audio_b64, data.audio_mime ?? 'audio/mpeg')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Transcription failed'
      setError(msg)
    } finally {
      updateState('listening')
    }
  }, [onTranscript, updateState, accessToken])

  const stopRecording = useCallback(() => {
    clearTimers()
    if (!isRecordingRef.current) return
    isRecordingRef.current = false
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
  }, [clearTimers])

  const startRecording = useCallback(() => {
    if (isRecordingRef.current || !streamRef.current) return
    if (stateRef.current === 'processing' || stateRef.current === 'responding') return

    isRecordingRef.current = true
    chunksRef.current = []
    const startTime = Date.now()

    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm'

    const recorder = new MediaRecorder(streamRef.current, { mimeType })
    recorderRef.current = recorder

    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data) }
    recorder.onstop = () => {
      if (Date.now() - startTime >= MIN_RECORDING_MS) {
        sendAudio(new Blob(chunksRef.current, { type: 'audio/webm' }))
      }
      chunksRef.current = []
    }

    recorder.start()
    updateState('recording')
    maxTimerRef.current = setTimeout(stopRecording, MAX_RECORDING_MS)
  }, [sendAudio, stopRecording, updateState])

  const vadLoop = useCallback(() => {
    if (!analyserRef.current) return

    const data = new Uint8Array(analyserRef.current.frequencyBinCount)
    analyserRef.current.getByteFrequencyData(data)
    const volume = data.reduce((a, b) => a + b, 0) / data.length

    const busy = stateRef.current === 'processing' || stateRef.current === 'responding'
    if (!busy) {
      if (volume > VOLUME_THRESHOLD) {
        if (!isRecordingRef.current) startRecording()
        if (silenceTimerRef.current) { clearTimeout(silenceTimerRef.current); silenceTimerRef.current = null }
      } else if (isRecordingRef.current && !silenceTimerRef.current) {
        silenceTimerRef.current = setTimeout(stopRecording, SILENCE_DURATION_MS)
      }
    }

    rafRef.current = requestAnimationFrame(vadLoop)
  }, [startRecording, stopRecording])

  const start = useCallback(async () => {
    setError(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream

      const audioCtx = new AudioContext()
      audioCtxRef.current = audioCtx

      const source = audioCtx.createMediaStreamSource(stream)
      const analyser = audioCtx.createAnalyser()
      analyser.fftSize = 256
      source.connect(analyser)
      analyserRef.current = analyser

      updateState('listening')
      rafRef.current = requestAnimationFrame(vadLoop)
    } catch {
      setError('Microphone access denied')
    }
  }, [vadLoop, updateState])

  const stop = useCallback(() => {
    clearTimers()
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    stopRecording()
    streamRef.current?.getTracks().forEach(t => t.stop())
    audioCtxRef.current?.close()

    streamRef.current = null
    audioCtxRef.current = null
    analyserRef.current = null
    isRecordingRef.current = false

    updateState('idle')
  }, [clearTimers, stopRecording, updateState])

  useEffect(() => () => stop(), [stop])

  return { state, error, start, stop }
}
