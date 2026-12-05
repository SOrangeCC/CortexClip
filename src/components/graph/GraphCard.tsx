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
    <div className="cc-sky-card glass-strong animate-fadeUp z-20 flex items-stretch gap-4 rounded-[20px] p-4">
      <span className="w-[3px] shrink-0 rounded-full" style={{ background: color }} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
          <span className="tabular-nums text-label2">{event.time}</span>
          <span style={{ color }}>{event.app}</span>
          <span className="text-label2">{KIND_LABEL[event.kind]}</span>
          <span className="rounded-full bg-fill px-2 py-px text-[10.5px] text-label2">{eventToneName(event)}</span>
          {event.is_starred && <Star size={11} className="fill-violetx text-violetx" />}
          <span className="ml-auto tabular-nums text-label2">强度 {pct(event.memory_strength)}</span>
        </div>
        <div className="mt-1 line-clamp-2 text-[14px] font-semibold leading-snug text-label">{event.window_title}</div>
        <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-label2">{event.summary}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {event.keywords.slice(0, 5).map((k) => (
            <span key={k} className="chip">{k}</span>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end justify-between">
        <button type="button" onClick={onClose} aria-label="关闭记忆卡" className="flex h-6 w-6 items-center justify-center rounded-full bg-fill text-label2 transition-colors hover:bg-fillstrong hover:text-label">
          <X size={14} />
        </button>
        <button type="button" onClick={() => onJump(event.event_id)} className="btn btn-primary">
          跳转到时间轴
          <ArrowRight size={13} strokeWidth={1.8} />
        </button>
      </div>
    </div>
  )
}
