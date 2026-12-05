import { Activity, ArrowLeft, Brain, Circle, Loader2, Moon, Square } from 'lucide-react'
import type { BlacklistApp } from '../state/useEvents'
import type { RecordState } from '../types'
import { mmss } from '../lib/time'
import type { ThemeMode } from '../lib/theme'
import { ModeSwitch } from './ModeSwitch'
import { PrivacyShield } from './PrivacyShield'
import { ThemeSwitch } from './ThemeSwitch'

export type ViewKey = 'timeline' | 'graph'

interface Props {
  view: ViewKey
  onView: (v: ViewKey) => void
  recording: boolean
  recordState: RecordState
  recordBusy: boolean
  forgetBusy: boolean
  liveSessionId: string | null
  liveLoading: boolean
  modeLocked: boolean
  elapsed: number
  onRecord: () => void
  onConsolidate: () => void
  blacklist: Record<BlacklistApp, boolean>
  onToggleBlacklist: (app: BlacklistApp) => void
  onForget: () => void
  mock: boolean
  onMode: (mock: boolean) => void
  theme: ThemeMode
  onTheme: (mode: ThemeMode) => void
}

const TABS: Array<{ key: ViewKey; label: string; Icon: typeof Activity }> = [
  { key: 'timeline', label: '① 脑电波记忆时间轴', Icon: Activity },
  { key: 'graph', label: '② 情景联想星图', Icon: Brain },
]

export function TopBar(p: Props) {
  const finishing = p.recordState === 'stopping' || p.recordState === 'indexing'
  const pending = p.recordBusy || finishing
  const pendingLabel = p.recordState === 'indexing' ? '正在索引…'
    : p.recording || p.recordState === 'stopping' ? '正在停止…' : '正在启动…'

  return (
    <header className="cc-toolbar bar relative z-40 flex shrink-0 items-center gap-4 border-b-[0.5px] border-sep">
      <button type="button" aria-label="返回首页" title="返回导览首页" disabled={!p.mock && p.modeLocked}
        className="cc-brand group flex min-w-0 items-center gap-3 text-left disabled:opacity-60"
        onClick={() => window.parent.postMessage('cortexclip:close-terminal', '*')}>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-accent text-white">
          <Brain size={18} strokeWidth={2} className="group-hover:hidden" />
          <ArrowLeft size={18} strokeWidth={2} className="hidden group-hover:block" />
        </div>
        <div className="min-w-0 leading-tight">
          <div className="text-[14px] font-semibold text-label">CortexClip</div>
          <div className="truncate text-[11px] text-label2">端侧跨模态类脑情景记忆终端</div>
        </div>
      </button>

      <nav aria-label="记忆视图" className="mx-auto flex shrink-0 items-center rounded-[9px] bg-fill p-[2px]">
        {TABS.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            aria-pressed={p.view === key}
            onClick={() => p.onView(key)}
            className={`flex items-center gap-1.5 rounded-[7px] px-4 py-1 text-[13px] font-medium transition-all ${
              p.view === key
                ? 'bg-thumb text-label shadow-[0_1px_3px_rgba(0,0,0,.35),0_0_0_0.5px_rgba(0,0,0,.1)]'
                : 'text-label2 hover:text-label'
            }`}
          >
            <Icon size={14} strokeWidth={1.8} />
            {label}
          </button>
        ))}
      </nav>

      <div className="flex shrink-0 items-center gap-2">
        <button type="button" aria-pressed={p.recording} aria-label={pending ? pendingLabel : p.recording ? '停止录制' : '开始录制'}
          disabled={pending || p.forgetBusy || (!p.mock && p.liveLoading && !p.recording)}
          onClick={p.onRecord} className={`btn disabled:opacity-60 ${p.recording ? 'btn-tint-green' : ''}`}>
          {pending ? (
            <>
              <Loader2 size={13} className="animate-spin" />
              <span role="status">{pendingLabel}</span>
              <span className="tabular-nums" aria-label="录制时长">{mmss(p.elapsed)}</span>
            </>
          ) : p.recording ? (
            <>
              <span className="relative flex h-2.5 w-2.5">
                <i className="absolute inset-0 animate-breathe rounded-full bg-emeraldx" />
                <i className="relative h-2.5 w-2.5 rounded-full bg-emeraldx" />
              </span>
              录制中 <span className="tabular-nums" aria-label="录制时长">{mmss(p.elapsed)}</span>
              <Square size={10} className="ml-0.5 fill-current" />
            </>
          ) : (
            <>
              <Circle size={11} className="fill-coral text-coral" />
              开始录制
              {p.recordState === 'stopped' && p.elapsed > 0 && (
                <span className="tabular-nums text-label2" aria-label="上次录制时长">{mmss(p.elapsed)}</span>
              )}
            </>
          )}
        </button>
        <button type="button" onClick={p.onConsolidate} disabled={!p.mock && (p.liveLoading || !p.liveSessionId)} className="btn disabled:opacity-60">
          <Moon size={14} strokeWidth={1.8} />
          模拟睡眠巩固
        </button>
        <PrivacyShield mock={p.mock} blacklist={p.blacklist} onToggle={p.onToggleBlacklist}
          onForget={p.onForget} liveSessionId={p.liveSessionId} recording={p.recording || pending}
          forgetBusy={p.forgetBusy} liveLoading={p.liveLoading} />
        <ModeSwitch mock={p.mock} onChange={p.onMode} disabled={p.modeLocked} />
        <ThemeSwitch theme={p.theme} onChange={p.onTheme} />
      </div>
    </header>
  )
}
