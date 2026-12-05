import { ArrowRight, Star, X } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { APP_COLOR, C, KIND_LABEL, eventToneName } from '../../lib/theme'
import { pct } from '../../lib/time'

interface Props {
  event: MemoryEvent
  onJump: (id: number) => void
  onClose: () => void
}

// 星图底部记忆卡：点击节点后弹出，一键跳转到时间轴上的精确位置
export function GraphCard({ event, onJump, onClose }: Props) {
  const color = event.is_starred ? C.violet : APP_COLOR[event.app]
  return (
    <div className="glass-strong animate-fadeUp absolute inset-x-4 bottom-4 z-20 flex items-stretch gap-4 rounded-xl p-3.5">
      <span className="w-1 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 12px ${color}` }} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="font-mono text-cyanx">{event.time}</span>
          <span style={{ color }}>{event.app}</span>
          <span className="text-slate-500">{KIND_LABEL[event.kind]}</span>
          <span className="rounded bg-white/10 px-1.5 py-px text-[10px] text-slate-300">{eventToneName(event)}</span>
          {event.is_starred && <Star size={11} className="fill-violetx text-violetx" />}
          <span className="ml-auto font-mono text-slate-400">强度 {pct(event.memory_strength)}</span>
        </div>
        <div className="mt-1 truncate text-[13px] font-semibold text-slate-100">{event.window_title}</div>
        <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-slate-400">{event.summary}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {event.keywords.slice(0, 5).map((k) => (
            <span key={k} className="chip">{k}</span>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end justify-between">
        <button onClick={onClose} aria-label="关闭记忆卡" className="rounded p-1 text-slate-500 hover:bg-white/10 hover:text-slate-200">
          <X size={14} />
        </button>
        <button onClick={() => onJump(event.event_id)} className="btn border-cyanx/40 bg-cyanx/10 text-cyanx hover:bg-cyanx/20">
          跳转到时间轴
          <ArrowRight size={13} />
        </button>
      </div>
    </div>
  )
}
