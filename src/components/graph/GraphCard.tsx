import { ArrowRight, Star, X } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { APP_COLOR, C, KIND_LABEL, eventToneName } from '../../lib/theme'
import { pct } from '../../lib/time'
import { SolidStar } from './SolidStar'
import type { Orbit } from './atlasSpace'
import './solid-star.css'

interface Props {
  event: MemoryEvent
  orbit?: Orbit
  onJump: (id: number) => void
  onClose: () => void
}

// 星图底部记忆卡：点击节点后弹出，一键跳转到时间轴上的精确位置
export function GraphCard({ event, orbit, onJump, onClose }: Props) {
  const color = event.is_starred ? C.violet : APP_COLOR[event.app]
  return (
    <div className="cc-sky-card glass-strong animate-fadeUp z-20 flex items-stretch gap-4 rounded-xl p-3.5">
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
        <div className="cc-star-card-title mt-1">
          <svg viewBox="-32 -32 64 64" aria-hidden="true"><SolidStar size={28} eventId={event.event_id}
            starred={event.is_starred} active orbit={orbit} /></svg>
          <div className="line-clamp-2 text-[13px] font-semibold leading-snug text-slate-100">{event.window_title}</div>
        </div>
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
