import { Activity, ArrowLeft, Brain, Circle, Moon, Square } from 'lucide-react'
import type { BlacklistApp } from '../state/useEvents'
import { mmss } from '../lib/time'
import { ModeSwitch } from './ModeSwitch'
import { PrivacyShield } from './PrivacyShield'

export type ViewKey = 'timeline' | 'graph'

interface Props {
  view: ViewKey
  onView: (v: ViewKey) => void
  recording: boolean
  elapsed: number
  onRecord: () => void
  onConsolidate: () => void
  blacklist: Record<BlacklistApp, boolean>
  onToggleBlacklist: (app: BlacklistApp) => void
  onForget: () => void
  mock: boolean
  onMode: (mock: boolean) => void
}

const TABS: Array<{ key: ViewKey; label: string; Icon: typeof Activity }> = [
  { key: 'timeline', label: '① 脑电波记忆时间轴', Icon: Activity },
  { key: 'graph', label: '② 情景联想星图', Icon: Brain },
]

export function TopBar(p: Props) {
  return (
    <header className="cc-toolbar relative z-40 flex shrink-0 items-center gap-4 border-b border-white/10">
      <button type="button" aria-label="返回导览" title="返回导览" className="cc-brand group flex min-w-0 items-center gap-3 text-left" onClick={() => window.parent.postMessage('cortexclip:close-terminal', '*')}>
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-violetx/30 bg-violetx/15 text-violetx">
          <Brain size={20} className="group-hover:hidden" />
          <ArrowLeft size={20} className="hidden group-hover:block" />
        </div>
        <div className="min-w-0 leading-tight">
          <div className="text-[15px] font-bold tracking-wide text-white">
            Cortex<span className="text-cyanx">Clip</span>
          </div>
          <div className="truncate text-[10.5px] text-slate-400">端侧跨模态类脑情景记忆终端</div>
        </div>
      </button>

      <nav aria-label="记忆视图" className="mx-auto flex shrink-0 items-center rounded-full border border-white/10 bg-black/30 p-1">
        {TABS.map(({ key, label, Icon }) => (
          <button
            key={key}
            aria-pressed={p.view === key}
            onClick={() => p.onView(key)}
            className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px] font-medium transition-all ${
              p.view === key ? 'bg-cyanx/20 text-cyanx shadow-[0_0_16px_rgba(34,211,238,.3)]' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon size={13} />
            {label}
          </button>
        ))}
      </nav>

      <div className="flex shrink-0 items-center gap-2">
        <button
          onClick={p.onRecord}
          className={`btn ${p.recording ? 'border-emeraldx/60 bg-emeraldx/15 text-emerald-300' : ''}`}
        >
          {p.recording ? (
            <>
              <span className="relative flex h-2.5 w-2.5">
                <i className="absolute inset-0 animate-breathe rounded-full bg-emeraldx" />
                <i className="relative h-2.5 w-2.5 rounded-full bg-emeraldx shadow-[0_0_10px_#10B981]" />
              </span>
              录制中 <span className="font-mono">{mmss(p.elapsed)}</span>
              <Square size={11} className="ml-0.5 fill-current" />
            </>
          ) : (
            <>
              <Circle size={12} className="fill-coral text-coral" />
              开始录制
            </>
          )}
        </button>
        <button onClick={p.onConsolidate} className="btn border-violetx/40 bg-violetx/10 text-violet-200 hover:bg-violetx/20">
          <Moon size={13} />
          模拟睡眠巩固
        </button>
        <PrivacyShield blacklist={p.blacklist} onToggle={p.onToggleBlacklist} onForget={p.onForget} />
        <ModeSwitch mock={p.mock} onChange={p.onMode} />
      </div>
    </header>
  )
}
