import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, ChevronDown, Mic, Minimize2, SlidersHorizontal } from 'lucide-react'
import { applyTheme, initialTheme, type ThemeMode } from './lib/theme'
import { decayStepToForgetPos, hoursLabel } from './lib/forgetting'
import { api } from './api/client'
import { useConsolidate } from './state/useConsolidate'
import { useEvents } from './state/useEvents'
import { useHint } from './state/useHint'
import { useRecall } from './state/useRecall'
import { useToasts } from './state/useToasts'
import { ToastHost } from './components/ToastHost'
import { TopBar, type ViewKey } from './components/TopBar'
import { EventDetail } from './components/detail/EventDetail'
import { MemoryDesk, EventList, type DeskPanel } from './components/MemoryDesk'
import { WorkspaceDialog } from './components/WorkspaceDialog'
import { NeuralBackdrop } from './components/NeuralBackdrop'
import { WorkspaceSkeleton } from './components/WorkspaceSkeleton'
import { AttentionBars } from './components/sidebar/AttentionBars'
import { ThemeSwitch } from './components/ThemeSwitch'
import { SettingSwitch } from './components/SettingSwitch'
import type { MascotMood } from './components/CortexLogo'
import { PrivacyShield } from './components/PrivacyShield'
import { MemoryGraph } from './components/graph/MemoryGraph'
import { ConsolidateModal } from './components/modals/ConsolidateModal'
import { DejaVuToast } from './components/modals/DejaVuToast'
import { RecallSidebar } from './components/sidebar/RecallSidebar'
import { ForgetSlider } from './components/wave/ForgetSlider'
import { WaveLegend, WaveTimeline } from './components/wave/WaveTimeline'

export default function App() {
  const { toasts, push, dismiss } = useToasts()
  const [view, setView] = useState<ViewKey>('home')
  const recallEntry = useRef(window.frameElement?.getAttribute('data-entry') === 'recall')
  const [panel, setPanel] = useState<DeskPanel>(recallEntry.current ? 'recall' : null)
  const [allEvents, setAllEvents] = useState(false)
  const [graphSel, setGraphSel] = useState<number | null>(null)
  const [theme, setTheme] = useState<ThemeMode>(initialTheme)
  const ev = useEvents(push)
  const context = useMemo(
    () => ({ sessionId: ev.sessionId, revision: ev.revision, compact: ev.compact }),
    [ev.sessionId, ev.revision, ev.compact],
  )
  const recall = useRecall(context)
  const sleep = useConsolidate(context, push)
  const hint = useHint(ev.selectedId, context)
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
    if (!ev.loading && !ev.loadError) void api.hardwareSelectSession(ev.sessionId).catch(() => {})
  }, [ev.sessionId, ev.loading, ev.loadError])

  useEffect(() => {
    if (window.parent === window) return
    const handleEntry = (event: MessageEvent) => {
      if (event.source !== window.parent) return
      if (event.data === 'cortexclip:open-recall') {
        recallEntry.current = true
        setPanel('recall')
      }
      if (event.data === 'cortexclip:open-terminal') {
        recallEntry.current = false
        setPanel(null)
      }
    }
    window.addEventListener('message', handleEntry)
    window.parent.postMessage('cortexclip:terminal-ready', '*')
    return () => window.removeEventListener('message', handleEntry)
  }, [])
  useEffect(() => { setAllEvents(false) }, [ev.sessionId])
  useEffect(() => { if (sleep.open) setPanel(null) }, [sleep.open])
  useEffect(() => { window.scrollTo(0, 0) }, [view])

  useEffect(() => {
    let cancelled = false
    if (!ev.sessionId) return
    let inFlight = false
    let lastDecay: number | null = null
    const poll = async () => {
      if (inFlight || cancelled) return
      inFlight = true
      try {
        const snap = await api.hardwareSync(ev.sessionId ?? undefined)
        if (cancelled) return
        const decay = snap.status.decay_step
        if (lastDecay !== null && decay !== lastDecay && !forgetDragging.current) {
          setForgetPos(decayStepToForgetPos(decay))
        }
        lastDecay = decay

        const prevSeq = lastHardwareSeqRef.current
        if (prevSeq === null) {
          lastHardwareSeqRef.current = snap.seq
        } else if (snap.seq > prevSeq) {
          lastHardwareSeqRef.current = snap.seq
          const [kind, actionSessionId, actionEventId] = snap.action.split(':')
          const sameSession = !actionSessionId || ev.sessionId === actionSessionId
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
  }, [ev.sessionId, setForgetPos, refreshFromHardware])

  useEffect(() => {
    // A srcdoc frame can report URL origin "null" even on a localhost page.
    if (window.parent === window) return
    window.parent.postMessage({ type: 'cortexclip:terminal-busy', busy: ev.modeLocked }, '*')
    return () => window.parent.postMessage({ type: 'cortexclip:terminal-busy', busy: false }, '*')
  }, [ev.modeLocked])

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

  const onNotice = useCallback((msg: string) => push('info', msg), [push])
  const openEvent = (id: number) => { ev.setSelectedId(id); setPanel('detail') }
  const changeView = (next: ViewKey) => { setPanel(null); setView(next) }
  const closePanel = () => {
    if (!recallEntry.current) setPanel(null)
    else if (panel === 'detail') setPanel('recall')
    else window.parent.postMessage('cortexclip:close-terminal', '*')
  }
  const titles = { detail: '记忆详情', recall: '记忆召回', attention: '注意力偏好', settings: '终端设置' }
  const sleepDisabled = ev.loading || Boolean(ev.loadError) || !ev.events.length
  const emptyMessage = ev.loadError ? '等待连接本机采集服务。'
    : ev.recording ? '正在采集本机活动，等待第一条情景切片…'
    : '还没有情景切片。点击「开始录制」采集本机活动，或在设置中选择已有会话。'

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
      <TopBar mascotMood={mascotMood} view={view} onView={changeView} onSettings={() => setPanel('settings')}
        recording={ev.recording} elapsed={ev.elapsed} onRecord={ev.toggleRecording}
        recordState={ev.recordState} recordBusy={ev.recordBusy} forgetBusy={ev.forgetBusy}
        liveLoading={ev.loading || Boolean(ev.loadError)} modeLocked={ev.modeLocked} />
      {ev.loadError && panel !== 'settings' && <div role="alert" className="studio-issue">
        <span>{ev.loadError}</span><button onClick={() => setPanel('settings')}>打开会话设置</button>
      </div>}
      {view === 'home' && <MemoryDesk events={ev.events} loading={ev.loading} emptyMessage={emptyMessage}
        onTimeline={() => changeView('timeline')} onGraph={() => changeView('graph')} onPanel={setPanel}
        sleepDisabled={sleepDisabled} onConsolidate={() => void sleep.run()} onOpenEvent={openEvent} />}

      {view === 'timeline' && <main className="studio-page studio-timeline">
        <div className="studio-page-head"><div><h1>记忆时间轴</h1><p>本地会话 <span>·</span> {ev.events.length} 个情景切片</p></div>
          <button className="studio-subtle" onClick={() => setPanel('recall')}>召回记忆</button></div>
        <section className="studio-chart-surface" aria-label="脑电波记忆时间轴">
          <div className="studio-section-head"><h2><Activity size={19}/>脑电波</h2><WaveLegend /></div>
          <div className="studio-wave-viewport">{ev.loading && ev.events.length === 0 ? <WorkspaceSkeleton kind="plot" /> :
            <WaveTimeline key={ev.sessionId ?? 'new'} emptyMessage={emptyMessage} events={ev.timelineEvents} selectedId={ev.selectedId} flashId={ev.flashId} onSelect={openEvent} />}</div>
          <details className="studio-decay"><summary><SlidersHorizontal size={16}/>艾宾浩斯遗忘曲线 · {hoursLabel(ev.hours)}{ev.hours > 0 && '预览'}<ChevronDown size={16}/></summary>
            <ForgetSlider pos={ev.forgetPos} hours={ev.hours} onChange={ev.setForgetPos} onDragChange={onForgetDragChange} />
          </details>
        </section>
        <section className="studio-event-section"><div className="studio-section-head"><h2>情景切片</h2>
          {ev.events.length > 4 && <button className="studio-link" aria-expanded={allEvents} onClick={() => setAllEvents(!allEvents)}>
            {allEvents ? '收起列表' : '查看全部 ' + ev.events.length + ' 条'} <ChevronDown size={15}/></button>}</div>
          <div className="studio-list-surface">{ev.loading ? <WorkspaceSkeleton /> : ev.events.length ?
            <EventList events={(allEvents ? ev.timelineEvents : ev.timelineEvents.slice(-4)).slice().reverse()}
              strengthLabel={ev.hours ? '预览强度' : '当前强度'} onOpen={openEvent}/> :
            <p className="studio-empty">{emptyMessage}</p>}</div>
        </section>
      </main>}
      {view === 'graph' && <main className="studio-page studio-atlas" aria-label="联想星图">
        {ev.loading ? <WorkspaceSkeleton kind="plot" label="正在读取星图"/> :
          <MemoryGraph key={ev.sessionId ?? 'new'} events={ev.events} context={context}
            selectedId={graphSel} onSelect={setGraphSel} onReplayStation={ev.setSelectedId} onJump={goTimeline}/>}
      </main>}

      {panel && <WorkspaceDialog key={panel} title={titles[panel]} wide={panel === 'detail'} onClose={closePanel}>
        {panel === 'detail' && <section className="cc-detail">
          {ev.loading ? <WorkspaceSkeleton kind="report" /> : <EventDetail key={ev.revision}
            event={ev.selected} liveSessionId={ev.sessionId} exportAllowed={!ev.modeLocked && !ev.loading}
            onToggleStar={id => void ev.toggleStar(id)} onReview={ev.reviewEvent} onNotify={msg => push('success', msg)}/>}
        </section>}
        {panel === 'recall' && <RecallSidebar chatOnly
          attention={ev.attention} messages={recall.messages} busy={recall.busy}
          events={ev.events} onAsk={q => void recall.ask(q)} onClear={recall.clear} onLocate={goTimeline} onNotice={onNotice}/>}
        {panel === 'attention' && (ev.loading ? <WorkspaceSkeleton /> : <AttentionBars items={ev.attention}/>)}
        {panel === 'settings' && <div className="studio-settings-body">
          <div className="studio-setting-row"><span>界面外观</span><ThemeSwitch theme={theme} onChange={changeTheme}/></div>
          <div className="studio-setting-row"><span>采集隐私</span>
            <PrivacyShield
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
          <div className="studio-session-options">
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
          </div>
        </div>}
      </WorkspaceDialog>}
      <ConsolidateModal open={sleep.open} busy={sleep.busy} data={sleep.data} onClose={sleep.close} onJump={jumpFromSleep} onNotify={m => push('success', m)} />
      <DejaVuToast hint={hint.hint} seq={hint.seq} onJump={jumpFromHint} onClose={hint.dismiss} />
      <ToastHost toasts={toasts} onDismiss={dismiss} />
    </div>
  )
}
