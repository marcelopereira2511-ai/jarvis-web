import { useState, useCallback } from 'react'
import { useSocket } from './hooks/useSocket'
import { useVoice, type TranscriptResult, type VoiceState } from './hooks/useVoice'
import { useAuth } from './hooks/useAuth'
import { useUiScale } from './hooks/useUiScale'
import { TopBar } from './components/TopBar'
import { BottomBar } from './components/BottomBar'
import { LeftPanel } from './components/LeftPanel'
import { CenterPanel, type LogEntry } from './components/CenterPanel'
import { RightPanel } from './components/RightPanel'
import { CodexWorkspace } from './components/CodexWorkspace'
import { CodeStudio } from './components/CodeStudio'
import { AgentDashboard } from './components/AgentDashboard'
import { LoginPage } from './components/LoginPage'
import { LeadPipelineOrb } from './components/LeadPipelineOrb'
import { usePipelineStats } from './hooks/usePipelineStats'
import type { SystemState, FileAttachment, ModelOption, ModelOverride } from './types'
import { useModelCatalog } from './hooks/useModelCatalog'
import { BACKEND_URL } from './lib/config'
import { LEFT_COLUMN_WIDTH, RIGHT_COLUMN_WIDTH } from './lib/layout'
import { supabaseConfigured } from './lib/supabase'

function toSystemState(vs: VoiceState, hasError: boolean): SystemState {
  if (hasError) return 'error'
  if (vs === 'idle') return 'standby'
  if (vs === 'recording' || vs === 'listening') return 'listening'
  if (vs === 'processing') return 'processing'
  if (vs === 'responding') return 'responding'
  return 'standby'
}

export default function App() {
  const { session, loading: authLoading } = useAuth()
  const { size: uiSize, setSize: setUiSize } = useUiScale()
  const { connected, routingDecisions, sessionStats, lifetimeStats, currentModel, mcpStatus, activeToolCalls, codexSessions, codexWorkspaceOpen, setCodexWorkspaceOpen, securityAlerts, blockIp, unblockIp, salesConfigWarning, pipelineRunFeed, pipelineStatsTick, toolUsageTick, applyLifetimeTotals } = useSocket()
  const [log, setLog] = useState<LogEntry[]>([])
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null)
  const [studioOpen, setStudioOpen] = useState(false)
  const [reactorCenterX, setReactorCenterX] = useState<number | null>(null)
  // Model chosen in the chat header's ANTHROPIC / OPENAI / OTHER MODELS dropdowns — applies to
  // chat and voice; null = AUTO.
  const [modelOverride, setModelOverride] = useState<ModelOption | null>(null)
  // Requests that need the token wait for it: no request goes out while the session is loading (or missing).
  const authReady = !authLoading && (!supabaseConfigured || !!session)
  const { catalog: modelCatalog, error: modelCatalogError } = useModelCatalog(session?.access_token, authReady)
  const voiceModelOverride: ModelOverride | null = modelOverride ? { provider: modelOverride.provider, model_id: modelOverride.model_id } : null
  const [salesDashboardOpen, setSalesDashboardOpen] = useState(false)
  // Refetch on socket signals, and once more when the dashboard closes (actions taken inside it).
  const [dashboardClosedTick, setDashboardClosedTick] = useState(0)
  const { stats: pipelineStats, error: pipelineStatsError } = usePipelineStats(
    session?.access_token,
    pipelineStatsTick + dashboardClosedTick,
    authReady,
  )
  const closeDashboard = useCallback(() => {
    setSalesDashboardOpen(false)
    setDashboardClosedTick(t => t + 1)
  }, [])

  const { state: voiceState, error, start, stop } = useVoice((result: TranscriptResult) => {
    if (result.durationMs != null) setLastLatencyMs(result.durationMs)
    const entry: LogEntry = {
      ...result,
      receivedAt: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    }
    setLog(prev => [entry, ...prev].slice(0, 30))
  }, session?.access_token, voiceModelOverride)

  const systemState = toSystemState(voiceState, error !== null)

  const sendText = useCallback(async (text: string, attachments?: FileAttachment[], forcedExecutor?: string, forcedModel?: ModelOverride) => {
    const token = session?.access_token
    const res = await fetch(`${BACKEND_URL}/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ text, attachments, forcedExecutor, forcedModel }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: 'Chat failed' }))
      throw new Error(data.error ?? 'Chat failed')
    }
    const data = await res.json()
    if (data.duration_ms != null) setLastLatencyMs(data.duration_ms)
    const entry: LogEntry = {
      wakeWord: true,
      text,
      rawText: text + (attachments && attachments.length > 0 ? ` [+${attachments.length} file(s)]` : ''),
      language: data.language ?? 'pt',
      response: data.response ?? null,
      costUsd: data.cost_usd ?? null,
      audioB64: null,
      durationMs: data.duration_ms ?? null,
      receivedAt: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    }
    setLog(prev => [entry, ...prev].slice(0, 30))
  }, [session])

  const handleDeleteCodexSession = useCallback((id: string) => {
    const raw = localStorage.getItem('jarvis_codex_sessions')
    if (!raw) return
    try {
      const sessions = JSON.parse(raw).filter((s: { id: string }) => s.id !== id)
      localStorage.setItem('jarvis_codex_sessions', JSON.stringify(sessions))
      window.location.reload()
    } catch { /* ignore */ }
  }, [])

  const handleContinueSession = useCallback((prevCode: string, instruction: string) => {
    const prompt = `Continue the following code:\n\n\`\`\`\n${prevCode}\n\`\`\`\n\nAdditional requirement: ${instruction}`
    setCodexWorkspaceOpen(false)
    sendText(prompt)
  }, [sendText, setCodexWorkspaceOpen])

  if (authLoading) return <div style={{ height: '100vh', background: '#050A14' }} />
  if (supabaseConfigured && !session) return <LoginPage />

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <CodeStudio
        open={studioOpen}
        onClose={() => setStudioOpen(false)}
        token={session?.access_token}
      />
      <CodexWorkspace
        sessions={codexSessions}
        open={codexWorkspaceOpen}
        onClose={() => setCodexWorkspaceOpen(false)}
        onContinue={handleContinueSession}
        onDeleteSession={handleDeleteCodexSession}
      />
      <AgentDashboard
        open={salesDashboardOpen}
        onClose={closeDashboard}
        token={session?.access_token}
        pipelineRunFeed={pipelineRunFeed}
      />
      <TopBar connected={connected} mcpStatus={mcpStatus} clockCenterX={reactorCenterX} uiSize={uiSize} onUiSizeChange={setUiSize} />

      <div style={{
        flex: 1,
        display: 'grid',
        gridTemplateColumns: `${LEFT_COLUMN_WIDTH}px 1fr ${RIGHT_COLUMN_WIDTH}px`,
        // A definite row height lets each column scroll (overflowY: auto) instead of being clipped.
        gridTemplateRows: 'minmax(0, 1fr)',
        overflow: 'hidden',
      }}>
        <LeftPanel sessionStats={sessionStats} lifetimeStats={lifetimeStats} systemState={systemState} mcpStatus={mcpStatus} token={session?.access_token} toolUsageTick={toolUsageTick} onLifetimeTotals={applyLifetimeTotals} />
        <CenterPanel
          systemState={systemState}
          voiceState={voiceState}
          log={log}
          error={error}
          onStart={start}
          onStop={stop}
          onSendText={sendText}
          lastLatencyMs={lastLatencyMs}
          totalTokens={sessionStats.totalTokens}
          requests={sessionStats.requests}
          onReactorCenterXChange={setReactorCenterX}
          uiSize={uiSize}
          modelCatalog={modelCatalog}
          modelCatalogError={modelCatalogError}
          modelOverride={modelOverride}
          onModelOverrideChange={setModelOverride}
          orbSlot={
            <LeadPipelineOrb
              stats={pipelineStats}
              statsError={pipelineStatsError}
              configWarning={salesConfigWarning}
              onOpen={() => setSalesDashboardOpen(true)}
            />
          }
        />
        <RightPanel
          routingDecisions={routingDecisions}
          activeToolCalls={activeToolCalls}
          securityAlerts={securityAlerts}
          onBlockIp={(ip, hours) => blockIp(ip, hours, 'manual block')}
          token={session?.access_token}
          connected={connected}
          dashboardOpen={salesDashboardOpen}
        />
      </div>

      <BottomBar
        currentModel={currentModel}
        voiceState={voiceState}
        requests={sessionStats.requests}
        studioOpen={studioOpen}
        onOpenStudio={() => setStudioOpen(true)}
      />
    </div>
  )
}
