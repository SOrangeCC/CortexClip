import { Activity, LayoutGrid, Loader2, Orbit, Settings2, Square } from 'lucide-react'
import { CortexLogo, type MascotMood } from './CortexLogo'
import type { RecordState } from '../types'
import { mmss } from '../lib/time'

export type ViewKey = 'home' | 'timeline' | 'graph'

interface Props {
  view: ViewKey
  onView: (view: ViewKey) => void
  onSettings: () => void
  onRecord: () => void
  mascotMood: MascotMood
  recording: boolean
  recordState: RecordState
  recordBusy: boolean
  forgetBusy: boolean
  liveLoading: boolean
  mock: boolean
  modeLocked: boolean
  elapsed: number
}

const tabs = [
  { key: 'home', label: '工作台', icon: LayoutGrid },
  { key: 'timeline', label: '时间轴', icon: Activity },
  { key: 'graph', label: '星图', icon: Orbit },
] as const

export function TopBar(p: Props) {
  const pending = p.recordBusy || p.recordState === 'stopping' || p.recordState === 'indexing'
  const status = p.recordState === 'indexing' ? '正在索引' : p.recording || p.recordState === 'stopping' ? '正在停止' : '正在启动'
  return <header className="studio-bar"><div className="studio-bar-inner">
    <button className="studio-brand" aria-label="返回首页" title="返回首页" disabled={!p.mock && p.modeLocked}
      onClick={() => window.parent === window ? p.onView('home') : window.parent.postMessage('cortexclip:close-terminal', '*')}>
      <CortexLogo size={38} mood={p.mascotMood} className="shrink-0" /><span>CortexClip</span>
    </button>
    <nav aria-label="记忆视图">{tabs.map(({ key, label, icon: Icon }) =>
      <button key={key} onClick={() => p.onView(key)} aria-current={p.view === key ? 'page' : undefined}>
        <Icon size={16} />{label}
      </button>)}</nav>
    <div className="studio-actions">
      <button className="studio-record" onClick={p.onRecord} aria-pressed={p.recording}
        aria-label={pending ? status : p.recording ? '停止录制' : '开始录制'}
        disabled={pending || p.forgetBusy || (!p.mock && p.liveLoading && !p.recording)}>
        {pending ? <Loader2 size={15} className="animate-spin" /> : p.recording ? <Square size={12} fill="currentColor" /> : <i />}
        {pending ? status : p.recording ? '停止录制' : '开始录制'}
        {(p.recording || (p.recordState === 'stopped' && p.elapsed > 0)) && <time>{mmss(p.elapsed)}</time>}
      </button>
      <button className="studio-settings" aria-label="终端设置" title="终端设置" onClick={p.onSettings}><Settings2 size={19} /></button>
    </div>
  </div></header>
}
