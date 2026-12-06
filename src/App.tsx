import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, ChevronDown, Mic, Minimize2, SlidersHorizontal } from 'lucide-react'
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
import { ToastHost } from './components/ToastHost'
import { TopBar, type ViewKey } from './components/TopBar'
import { EventDetail } from './components/detail/EventDetail'
import { MemoryDesk, EventList, type DeskPanel } from './components/MemoryDesk'
import { WorkspaceDialog } from './components/WorkspaceDialog'
import { NeuralBackdrop } from './components/NeuralBackdrop'
import { WorkspaceSkeleton } from './components/WorkspaceSkeleton'
import { AttentionBars } from './components/sidebar/AttentionBars'
import { ThemeSwitch } from './components/ThemeSwitch'
import { ModeSwitch } from './components/ModeSwitch'
import { SettingSwitch } from './components/SettingSwitch'
import type { MascotMood } from './components/CortexLogo'
import { PrivacyShield } from './components/PrivacyShield'
import { MemoryGraph } from './components/graph/MemoryGraph'
import { ConsolidateModal } from './components/modals/ConsolidateModal'
import { DejaVuToast } from './components/modals/DejaVuToast'
import { RecallSidebar } from './components/sidebar/RecallSidebar'
import { DEMO_PHRASES } from './lib/speech'
import { ForgetSlider } from './components/wave/ForgetSlider'
import { WaveLegend, WaveTimeline } from './components/wave/WaveTimeline'

export default function App() {
  const { toasts, push, dismiss } = useToasts()
  const [view, setView] = useState<ViewKey>('home')
  const isRecallDemo = window.frameElement?.getAttribute('data-entry') === 'recall-demo'
  const [panel, setPanel] = useState<DeskPanel>(isRecallDemo ? 'recall' : null)
  const [allEvents, setAllEvents] = useState(false)
  const liveWasActive = useRef(false)
  const [mock, setMock] = useState(true)
  const [graphSel, setGraphSel] = useState<number | null>(null)
  const [theme, setTheme] = useState<ThemeMode>(initialTheme)
  const ev = useEvents(push, mock)
  const context = useMemo(
    () => ({ mock, sessionId: ev.sessionId, revision: ev.revision, compact: ev.compact, offlineDemo: isRecallDemo }),
    [mock, ev.sessionId, ev.revision, ev.compact, isRecallDemo],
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
    if (mock && !liveWasActive.current) return
    liveWasActive.current = !mock
    void api.hardwareSelectSession(mock ? null : ev.sessionId).catch(() => {})
  }, [mock, ev.sessionId])

  useEffect(() => {
    if (window.parent !== window) window.parent.postMessage('cortexclip:terminal-ready', '*')
  }, [])
  useEffect(() => { setAllEvents(false) }, [mock, ev.sessionId])
  useEffect(() => { if (sleep.open) setPanel(null) }, [sleep.open])
  useEffect(() => { window.scrollTo(0, 0) }, [view])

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
      setPanel('detail')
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
    setPanel(null)
    setView('timeline')
    if (ev.selectedId === DEJAVU_SOURCE_ID) void hint.trigger(DEJAVU_SOURCE_ID)
    else ev.jumpTo(DEJAVU_SOURCE_ID)
  }

  const onNotice = useCallback((msg: string) => push('info', msg), [push])
  const openEvent = (id: number) => { ev.setSelectedId(id); setPanel('detail') }
  const changeView = (next: ViewKey) => { setPanel(null); setView(next) }
  const closePanel = () => {
    if (!isRecallDemo) setPanel(null)
    else if (panel === 'detail') setPanel('recall')
    else window.parent.postMessage('cortexclip:close-terminal', '*')
  }
  const titles = { detail: '记忆详情', recall: '记忆召回', attention: '注意力偏好', settings: '终端设置', demo: '案例导览' }
  const sleepDisabled = !mock && (ev.loading || Boolean(ev.loadError) || !ev.sessionId)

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
    <div className="studio-shell">
      <NeuralBackdrop variant="workspace" />
      <TopBar mascotMood={mascotMood} view={view} onView={changeView} onSettings={() => setPanel('settings')} mock={mock}
        recording={ev.recording} elapsed={ev.elapsed} onRecord={ev.toggleRecording}
        recordState={ev.recordState} recordBusy={ev.recordBusy} forgetBusy={ev.forgetBusy}
        liveLoading={ev.loading || Boolean(ev.loadError)} modeLocked={ev.modeLocked} />
      {!mock && ev.loadError && panel !== 'settings' && <div role="alert" className="studio-issue">
        <span>{ev.loadError}</span><button onClick={() => setPanel('settings')}>打开会话设置</button>
      </div>}
      {view === 'home' && <MemoryDesk events={ev.events} loading={ev.loading} mock={mock}
        onTimeline={() => changeView('timeline')} onGraph={() => changeView('graph')} onPanel={setPanel}
        sleepDisabled={sleepDisabled} onConsolidate={() => void sleep.run()} onOpenEvent={openEvent} />}

      {view === 'timeline' && <main className="studio-page studio-timeline">
        <div className="studio-page-head"><div><h1>记忆时间轴</h1><p>{mock ? '演示会话' : '本地会话'} <span>·</span> {ev.events.length} 个情景切片</p></div>
          <button className="studio-subtle" onClick={() => setPanel('recall')}>召回记忆</button></div>
        <section className="studio-chart-surface" aria-label="脑电波记忆时间轴">
          <div className="studio-section-head"><h2><Activity size={19}/>脑电波</h2><WaveLegend /></div>
          <div className="studio-wave-viewport">{ev.loading ? <WorkspaceSkeleton kind="plot" /> :
            <WaveTimeline events={ev.events} selectedId={ev.selectedId} flashId={ev.flashId} onSelect={openEvent} />}</div>
          <details className="studio-decay"><summary><SlidersHorizontal size={16}/>遗忘时间模拟<ChevronDown size={16}/></summary>
            <ForgetSlider pos={ev.forgetPos} hours={ev.hours} onChange={ev.setForgetPos} onDragChange={onForgetDragChange} />
          </details>
        </section>
        <section className="studio-event-section"><div className="studio-section-head"><h2>情景切片</h2>
          {ev.events.length > 4 && <button className="studio-link" aria-expanded={allEvents} onClick={() => setAllEvents(!allEvents)}>
            {allEvents ? '收起列表' : '查看全部 ' + ev.events.length + ' 条'} <ChevronDown size={15}/></button>}</div>
          <div className="studio-list-surface">{ev.loading ? <WorkspaceSkeleton /> : ev.events.length ?
            <EventList events={(allEvents ? ev.events : ev.events.slice(-4)).slice().reverse()} mock={mock} onOpen={openEvent}/> :
            <p className="studio-empty">会话中还没有记忆片段。</p>}</div>
        </section>
      </main>}
      {view === 'graph' && <main className="studio-page studio-atlas" aria-label="联想星图">
        {ev.loading ? <WorkspaceSkeleton kind="plot" label="正在读取星图"/> :
          <MemoryGraph key={mock ? 'mock' : ev.sessionId ?? 'live'} events={ev.events} context={context}
            selectedId={graphSel} onSelect={setGraphSel} onReplayStation={ev.setSelectedId} onJump={goTimeline}/>}
      </main>}

      {panel && <WorkspaceDialog key={panel} title={titles[panel]} wide={panel === 'detail'} onClose={closePanel}>
        {panel === 'detail' && <section className="cc-detail">
          {ev.loading ? <WorkspaceSkeleton kind="report" /> : <EventDetail key={ev.revision}
            event={ev.selected} liveSessionId={ev.sessionId} mock={mock} exportAllowed={!ev.modeLocked && !ev.loading}
            onToggleStar={id => void ev.toggleStar(id)} onNotify={msg => push('success', msg)}/>}
        </section>}
        {panel === 'recall' && <RecallSidebar chatOnly initialQuery={isRecallDemo && recall.messages.length === 1 ? DEMO_PHRASES[0] : ''}
          attention={ev.attention} messages={recall.messages} busy={recall.busy}
          events={ev.events} onAsk={q => void recall.ask(q)} onClear={recall.clear} onLocate={goTimeline} onNotice={onNotice}/>}
        {panel === 'attention' && (ev.loading ? <WorkspaceSkeleton /> : <AttentionBars items={ev.attention}/>)}
        {panel === 'demo' && <DemoBar onTrigger={triggerHint} onJumpOom={() => goTimeline(DEJAVU_SOURCE_ID)} onOpenGraph={() => changeView('graph')}/>}
        {panel === 'settings' && <div className="studio-settings-body">
          <div className="studio-setting-row"><span>数据来源</span><ModeSwitch mock={mock} onChange={changeMode} disabled={ev.modeLocked}/></div>
          <div className="studio-setting-row"><span>界面外观</span><ThemeSwitch theme={theme} onChange={changeTheme}/></div>
          <div className="studio-setting-row"><span>采集隐私</span>
            <PrivacyShield
              mock={mock}
              blacklist={ev.blacklist}
              onToggle={ev.toggleBlacklist}
              customApps={ev.customApps}
              onAddCustomApp={ev.addCustomApp}
              onRemoveCustomApp={ev.removeCustomApp}
              onSyncShield={ev.syncShieldFromBackend}
              onEnableAllBlacklist={ev.enableAllBlacklist}
              onForget={ev.forgetRecent}
              liveSessionId={ev.sessionId}
              recording={ev.recording || ev.recordBusy || ev.recordState === 'stopping' || ev.recordState === 'indexing'}
              forgetBusy={ev.forgetBusy}
              liveLoading={ev.loading || Boolean(ev.loadError)}
            />
          </div>
          {!mock && <div className="studio-session-options">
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
              <SettingSwitch label="语音转写" icon={Mic} checked={ev.enableAsr}
                disabled={ev.loading || ev.modeLocked} onChange={ev.setEnableAsr}
                title="为录制内容生成逐句字幕，使用当前的 Gemini 配置" />
              <SettingSwitch label="记忆压缩" icon={Minimize2} checked={ev.compact}
                disabled={ev.loading || ev.modeLocked} onChange={ev.setCompact}
                title="自动合并相邻的低强度记忆，并保留星标记忆和高显著关键帧" />
              {ev.loadError && <span role="alert" className="text-coral">{ev.loadError}</span>}
          </div>}
        </div>}
      </WorkspaceDialog>}
      <ConsolidateModal open={sleep.open} busy={sleep.busy} data={sleep.data} onClose={sleep.close} onJump={jumpFromSleep} onNotify={m => push('success', m)} />
      <DejaVuToast hint={hint.hint} seq={hint.seq} onJump={jumpFromHint} onClose={hint.dismiss} />
      <ToastHost toasts={toasts} onDismiss={dismiss} />
    </div>
  )
}
