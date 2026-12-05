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
      className="group w-full rounded-lg border border-white/10 bg-black/25 p-2.5 text-left transition-all hover:border-cyanx/50 hover:bg-cyanx/5"
    >
      <div className="flex items-center gap-2 text-[11px]">
        <span className="font-mono text-cyanx">{event.time.slice(0, 5)}</span>
        <span style={{ color }}>{event.app}</span>
        <span className="text-slate-500">{KIND_LABEL[event.kind]}</span>
        <span className="ml-auto rounded bg-emeraldx/15 px-1.5 py-px font-mono text-[10.5px] font-semibold text-emeraldx">匹配 {score}%</span>
      </div>
      <div className="mt-1 truncate text-[12px] font-medium text-slate-100">{event.window_title}</div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full bg-gradient-to-r from-cyanx/60 to-emeraldx" style={{ width: `${score}%` }} />
      </div>
      <div className="mt-1.5 flex items-start gap-1 text-[10.5px] leading-snug text-slate-400">
        <span className="shrink-0 text-slate-500">命中理由</span>
        <span>{hit.reason}</span>
      </div>
      <div className="mt-1.5 flex items-center gap-1 text-[10.5px] text-cyanx opacity-70 transition-opacity group-hover:opacity-100">
        <Crosshair size={11} />
        在时间轴上定位
      </div>
    </button>
  )
}
