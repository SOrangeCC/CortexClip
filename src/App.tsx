import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Mic, Minimize2 } from 'lucide-react'
import { applyTheme, initialTheme, type ThemeMode } from './lib/theme'
import { decayStepToForgetPos } from './lib/forgetting'
import { DEJAVU_SOURCE_ID } from './data/goldenEvents'
import { api, apiConfig } from './api/client'
import { useConsolidate } from './state/useConsolidate'
import { useEvents } from './state/useEvents'
import { useHint } from './state/useHint'
import { useRecall } from './state/useRecall'
import { useToasts } from './state/useToasts'
import { DemoBar } from './components/DemoBar'
import type { MascotMood } from './components/CortexLogo'
import { ToastHost } from './components/ToastHost'
import { TopBar, type ViewKey } from './components/TopBar'
import { EventDetail } from './components/detail/EventDetail'
import { MemoryLoader } from './components/MemoryLoader'
import { MemoryGraph } from './components/graph/MemoryGraph'
import { ConsolidateModal } from './components/modals/ConsolidateModal'
import { DejaVuToast } from './components/modals/DejaVuToast'
import { RecallSidebar } from './components/sidebar/RecallSidebar'
import { ForgetSlider } from './components/wave/ForgetSlider'
import { WaveLegend, WaveTimeline } from './components/wave/WaveTimeline'

export default function App() {
  const { toasts, push, dismiss } = useToasts()
  const [view, setView] = useState<ViewKey>('timeline')
  const [mock, setMock] = useState(true)
  const [graphSel, setGraphSel] = useState<number | null>(null)
  const [theme, setTheme] = useState<ThemeMode>(initialTheme)
  const ev = useEvents(push, mock)
  const context = useMemo(
    () => ({ mock, sessionId: ev.sessionId, revision: ev.revision, compact: ev.compact }),
    [mock, ev.sessionId, ev.revision, ev.compact],
  )
  const recall = useRecall(context)
  const sleep = useConsolidate(context, push)
  const hint = useHint(ev.selectedId, context)
  const lastHardwareDecayRef = useRef<number | null>(null)
  const forgetDragging = useRef(false)
  const onForgetDragChange = useCallback((dragging: boolean) => {
    forgetDragging.current = dragging
  }, [])
  const lastHardwareSeqRef = useRef<number | null>(null)
  const sleepRef = useRef(sleep)
  sleepRef.current = sleep
  const pushRef = useRef(push)
  pushRef.current = push
  const { setForgetPos, refreshFromHardware } = ev

  const changeTheme = (next: ThemeMode) => {
    applyTheme(next)
    setTheme(next)
  }

  useEffect(() => {
    setGraphSel(null)
  }, [context])

  useEffect(() => {
    void api.hardwareSelectSession(mock ? null : ev.sessionId).catch(() => {})
  }, [mock, ev.sessionId])

  useEffect(() => {
    if (mock) {
      lastHardwareDecayRef.current = null
      lastHardwareSeqRef.current = null
      return
    }
    let cancelled = false
    let inFlight = false
    const poll = async () => {
      if (inFlight || cancelled) return
      inFlight = true
      try {
        const snap = await api.hardwareSync(ev.sessionId ?? undefined)
        if (cancelled) return
        const decay = snap.status.decay_step
        const prevDecay = lastHardwareDecayRef.current ?? 0
        lastHardwareDecayRef.current = decay
        if (decay !== prevDecay && !forgetDragging.current) {
          setForgetPos(decayStepToForgetPos(decay))
        }

        const prevSeq = lastHardwareSeqRef.current
        if (prevSeq === null) {
          lastHardwareSeqRef.current = snap.seq
        } else if (snap.seq > prevSeq) {
          lastHardwareSeqRef.current = snap.seq
          const [kind, actionSessionId, actionEventId] = snap.action.split(':')
          const sameSession = !ev.sessionId || !actionSessionId || ev.sessionId === actionSessionId
          if (sameSession) {
            if (kind === 'star') {
              const focusEventId = Number(actionEventId)
              void refreshFromHardware({
                focusEventId: Number.isFinite(focusEventId) ? focusEventId : undefined,
              })
              pushRef.current('success', 'ESP32 终端已星标最新记忆')
            } else if (kind === 'privacy') {
              void refreshFromHardware({ bumpRevision: true })
              pushRef.current('warn', 'ESP32 终端已遗忘最近 5 分钟记忆')
            } else if (kind === 'sleep') {
              if (!sleepRef.current.open && !sleepRef.current.busy) void sleepRef.current.run()
              pushRef.current('info', 'ESP32 终端已触发睡眠巩固')
            }
          }
        }
      } catch {
        // Ignore transient offline errors when local backend is stopped.
      } finally {
        inFlight = false
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 800)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [mock, ev.sessionId, setForgetPos, refreshFromHardware])

  useEffect(() => {
    // A srcdoc frame can report URL origin "null" even on a localhost page.
    if (window.parent === window) return
    window.parent.postMessage({ type: 'cortexclip:terminal-busy', busy: !mock && ev.modeLocked }, '*')
    return () => window.parent.postMessage({ type: 'cortexclip:terminal-busy', busy: false }, '*')
  }, [mock, ev.modeLocked])

  const changeMode = (next: boolean) => {
    if (next === mock || ev.modeLocked) return
    setMock(next)
    push('info', next ? '已切换到 Mock 模式：使用本地模拟数据' : `已切换到 Live 模式：请求 ${apiConfig.BASE_URL}`)
  }

  const goTimeline = useCallback(
    (id: number) => {
      setView('timeline')
      ev.jumpTo(id)
    },
    [ev],
  )

  const jumpFromHint = (id: number) => {
    goTimeline(id)
    hint.dismiss()
  }

  const jumpFromSleep = (id: number) => {
    sleep.close()
    goTimeline(id)
  }

  const triggerHint = () => {
    setView('timeline')
    if (ev.selectedId === DEJAVU_SOURCE_ID) void hint.trigger(DEJAVU_SOURCE_ID)
    else ev.jumpTo(DEJAVU_SOURCE_ID)
  }

  const onNotice = useCallback((msg: string) => push('info', msg), [push])

  const mascotMood: MascotMood = sleep.open
    ? 'sleep'
    : hint.hint && hint.hint.related_event_id !== null
      ? 'alert'
      : recall.busy
        ? 'thinking'
        : ev.recording
          ? 'recording'
          : 'calm'

  return (
    <div className="app-bg relative flex h-screen w-screen flex-col overflow-hidden text-label">
      <TopBar
        view={view}
        onView={setView}
        recording={ev.recording}
        elapsed={ev.elapsed}
        onRecord={ev.toggleRecording}
        onConsolidate={() => void sleep.run()}
        blacklist={ev.blacklist}
        onToggleBlacklist={ev.toggleBlacklist}
        onForget={ev.forgetRecent}
        recordState={ev.recordState}
        recordBusy={ev.recordBusy}
        forgetBusy={ev.forgetBusy}
        liveSessionId={ev.sessionId}
        liveLoading={ev.loading || Boolean(ev.loadError)}
        modeLocked={ev.modeLocked}
        mock={mock}
        onMode={changeMode}
        theme={theme}
        onTheme={changeTheme}
        mascotMood={mascotMood}
      />

      <div className="cc-workspace relative z-10 flex min-h-0 flex-1">
        <main className="cc-main flex min-w-0 flex-1 flex-col gap-3">
          {mock && <DemoBar onTrigger={triggerHint} onJumpOom={() => goTimeline(DEJAVU_SOURCE_ID)} onOpenGraph={() => setView('graph')} />}
          {!mock && (
            <div className="glass flex shrink-0 flex-wrap items-center gap-2 rounded-[14px] px-3 py-2 text-[12px]">
              <label htmlFor="live-session" className="text-label2">录制会话</label>
              <select
                id="live-session"
                value={ev.sessionId ?? ''}
                onChange={(event) => void ev.selectSession(event.target.value || null)}
                disabled={ev.loading || ev.modeLocked}
                className="btn min-w-0 max-w-full text-[12px]"
              >
                <option value="">新建会话</option>
                {ev.sessionId && !ev.sessions.some(session => session.session_id === ev.sessionId) && (
                  <option value={ev.sessionId}>{ev.sessionId}</option>
                )}
                {ev.sessions.map(session => (
                  <option key={session.session_id} value={session.session_id}>
                    {session.session_id} · {session.events} 条记录
                  </option>
                ))}
              </select>
              <button type="button" className="btn" disabled={ev.loading || ev.modeLocked} onClick={() => void ev.reload()}>
                刷新
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={ev.enableAsr}
                disabled={ev.loading || ev.modeLocked}
                onClick={() => ev.setEnableAsr((v) => !v)}
                title="语音转写默认关闭以加快停止录制后的索引速度；需要逐句字幕时可开启（复用云端 Gemini 配置）"
                className={`btn disabled:opacity-60 ${ev.enableAsr ? 'btn-tint-purple' : ''}`}
              >
                <Mic size={13} strokeWidth={1.8} />
                {ev.enableAsr ? '语音转写 开' : '语音转写 关'}
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={ev.compact}
                disabled={ev.loading || ev.modeLocked}
                onClick={() => ev.setCompact((v) => !v)}
                title="自动将相邻的低记忆强度片段与相似内容无损合并，减少杂乱条目（已加星标与高显著关键帧始终保留）"
                className={`btn disabled:opacity-60 ${ev.compact ? 'btn-tint-purple' : ''}`}
              >
                <Minimize2 size={13} strokeWidth={1.8} />
                {ev.compact ? '记忆压缩 开' : '记忆压缩 关'}
              </button>
              {ev.loadError && <span role="alert" className="text-coral">{ev.loadError}</span>}
            </div>
          )}

          {view === 'timeline' ? (
            <>
              <section className="cc-timeline glass flex min-h-[236px] flex-[0.92] flex-col rounded-[20px] p-4">
                <div className="cc-timeline-head mb-2 flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-[17px] font-semibold tracking-tight text-label">脑电波记忆时间轴</h1>
                    <p className="mb-2 mt-0.5 text-[12px] text-label2">
                      共 {ev.events.length} 个情景切片 · 点击高亮节点查看细节 · 左右两侧与星图、召回联动
                    </p>
                    <WaveLegend />
                  </div>
                  <ForgetSlider pos={ev.forgetPos} hours={ev.hours} onChange={ev.setForgetPos} onDragChange={onForgetDragChange} />
                </div>
                <div className="cc-wave-plot min-h-0 flex-1">
                  {ev.loading ? (
                    <div className="flex h-full items-center justify-center"><MemoryLoader>正在读取本地记忆…</MemoryLoader></div>
                  ) : (
                    <WaveTimeline events={ev.events} selectedId={ev.selectedId} flashId={ev.flashId} onSelect={ev.setSelectedId} />
                  )}
                </div>
              </section>
              <section className="cc-detail min-h-0 flex-1">
                <EventDetail
                  key={ev.revision}
                  event={ev.selected}
                  liveSessionId={ev.sessionId}
                  mock={mock}
                  exportAllowed={!ev.modeLocked && !ev.loading}
                  onToggleStar={(id) => void ev.toggleStar(id)}
                  onNotify={(m) => push('success', m)}
                />
              </section>
            </>
          ) : (
            <section className="cc-graph glass min-h-0 flex-1 rounded-[20px]">
              <MemoryGraph key={mock ? 'mock' : ev.sessionId ?? 'live'} events={ev.events} context={context}
                selectedId={graphSel} onSelect={setGraphSel} onReplayStation={ev.setSelectedId} onJump={goTimeline} />
            </section>
          )}
        </main>

        <RecallSidebar
          attention={ev.attention}
          messages={recall.messages}
          busy={recall.busy}
          events={ev.events}
          onAsk={(q) => void recall.ask(q)}
          onClear={recall.clear}
          onLocate={goTimeline}
          onNotice={onNotice}
        />
      </div>

      <ConsolidateModal open={sleep.open} busy={sleep.busy} data={sleep.data} onClose={sleep.close} onJump={jumpFromSleep} onNotify={(m) => push('success', m)} />
      <DejaVuToast hint={hint.hint} seq={hint.seq} onJump={jumpFromHint} onClose={hint.dismiss} />
      <ToastHost toasts={toasts} onDismiss={dismiss} />
    </div>
  )
}
