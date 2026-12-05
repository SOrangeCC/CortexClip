import { Crosshair } from 'lucide-react'
import type { MemoryEvent, RecallHit } from '../../types'
import { APP_COLOR, KIND_LABEL } from '../../lib/theme'

interface Props {
  hit: RecallHit
  event: MemoryEvent | undefined
  onLocate: (id: number) => void
}

// 召回命中卡：展示匹配度与命中理由，点击后在时间轴上高亮并定位
export function HitCard({ hit, event, onLocate }: Props) {
  if (!event) return null
  const color = APP_COLOR[event.app]
  const score = Math.round(hit.score * 100)
  return (
    <button
      onClick={() => onLocate(hit.event_id)}
      className="group w-full rounded-xl bg-black/20 p-2.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,.08)] transition-colors hover:bg-white/10"
    >
      <div className="flex items-center gap-2 text-[11px]">
        <span className="font-mono text-slate-300">{event.time.slice(0, 5)}</span>
        <span style={{ color }}>{event.app}</span>
        <span className="text-slate-500">{KIND_LABEL[event.kind]}</span>
        <span className="ml-auto rounded-full bg-white/10 px-2 py-px font-mono text-[10.5px] font-medium text-slate-100">匹配 {score}%</span>
      </div>
      <div className="mt-1 truncate text-[12px] font-medium text-slate-100">{event.window_title}</div>
      <div className="mt-1.5 h-[4px] overflow-hidden rounded-full bg-black/25">
        <div className="h-full rounded-full bg-cyanx" style={{ width: `${score}%` }} />
      </div>
      <div className="mt-1.5 flex items-start gap-1 text-[10.5px] leading-snug text-slate-400">
        <span className="shrink-0 text-slate-500">命中理由</span>
        <span>{hit.reason}</span>
      </div>
      <div className="mt-1.5 flex items-center gap-1 text-[10.5px] text-cyanx opacity-70 transition-opacity group-hover:opacity-100">
        <Crosshair size={11} strokeWidth={1.8} />
        在时间轴上定位
      </div>
    </button>
  )
}
