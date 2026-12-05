import { useCallback, useEffect, useState } from 'react'
import { applyTheme, initialTheme, type ThemeMode } from './lib/theme'
import { DEJAVU_SOURCE_ID } from './data/goldenEvents'
import { api, apiConfig, bindApi } from './api/client'
import { useConsolidate } from './state/useConsolidate'
import { useEvents } from './state/useEvents'
import { useHint } from './state/useHint'
import { useRecall } from './state/useRecall'
import { useToasts } from './state/useToasts'
import { DemoBar } from './components/DemoBar'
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
  const ev = useEvents(push)
  const recall = useRecall()
  const sleep = useConsolidate()
  const hint = useHint(ev.selectedId)
  const [view, setView] = useState<ViewKey>('timeline')
  const [mock, setMock] = useState(apiConfig.MOCK_MODE)
  const [graphSel, setGraphSel] = useState<number | null>(null)
  const [theme, setTheme] = useState<ThemeMode>(initialTheme)

  const changeTheme = (next: ThemeMode) => {
    applyTheme(next)
    setTheme(next)
  }

  useEffect(() => {
    bindApi(push, () => setMock(true))
  }, [push])

  const changeMode = (next: boolean) => {
    apiConfig.MOCK_MODE = next
    setMock(next)
    push('info', next ? '已切换到 Mock 模式：使用本地模拟数据' : `已切换到 Live 模式：请求 ${apiConfig.BASE_URL}`)
    void ev.reload()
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

  return (
    <div className="app-bg relative flex h-screen w-screen flex-col overflow-hidden text-label">
      <TopBar
        view={view}
        onView={setView}
        recording={ev.recording}
        finishing={ev.finishing}
        elapsed={ev.elapsed}
        onRecord={ev.toggleRecording}
        onConsolidate={() => void sleep.run()}
        blacklist={ev.blacklist}
        onToggleBlacklist={ev.toggleBlacklist}
        onForget={() => void ev.forgetRecent()}
        mock={mock}
        onMode={changeMode}
        theme={theme}
        onTheme={changeTheme}
      />

      <div className="cc-workspace relative z-10 flex min-h-0 flex-1">
        <main className="cc-main flex min-w-0 flex-1 flex-col gap-3">
          <DemoBar onTrigger={triggerHint} onJumpOom={() => goTimeline(DEJAVU_SOURCE_ID)} onOpenGraph={() => setView('graph')} />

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
                  <ForgetSlider pos={ev.forgetPos} hours={ev.hours} onChange={ev.setForgetPos} />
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
                <EventDetail mock={mock} event={ev.selected} onToggleStar={(id) => void ev.toggleStar(id)} onNotify={(m) => push('success', m)} />
              </section>
            </>
          ) : (
            <section className="cc-graph glass min-h-0 flex-1 rounded-[20px]">
              <MemoryGraph events={ev.events} selectedId={graphSel} onSelect={setGraphSel} onJump={goTimeline} />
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
