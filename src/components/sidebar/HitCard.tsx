import { Crosshair } from 'lucide-react'
import type { MemoryEvent, RecallHit } from '../../types'
import { APP_COLOR, KIND_LABEL } from '../../lib/theme'
import { recordingTime } from '../../lib/time'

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
      className="group w-full rounded-[12px] bg-fill p-3 text-left transition-colors hover:bg-fillstrong"
    >
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <span className="tabular-nums text-label2">{recordingTime(event)}</span>
        <span style={{ color }}>{event.app}</span>
        <span className="text-label2">{KIND_LABEL[event.kind]}</span>
        <span className="ml-auto rounded-full bg-accent/25 px-2 py-px text-[11px] font-medium tabular-nums text-accent">匹配 {score}%</span>
      </div>
      <div className="mt-1 truncate text-[13px] font-medium text-label">{event.window_title}</div>
      <div className="mt-2 h-[4px] overflow-hidden rounded-full bg-track">
        <div className="h-full rounded-full bg-accent" style={{ width: `${score}%` }} />
      </div>
      <div className="mt-2 flex items-start gap-1 text-[11.5px] leading-snug text-label2">
        <span className="shrink-0 text-label2">命中理由</span>
        <span>{hit.reason}</span>
      </div>
      <div className="mt-2 flex items-center gap-1 text-[12px] text-accent opacity-80 transition-opacity group-hover:opacity-100">
        <Crosshair size={12} strokeWidth={1.8} />
        在时间轴上定位
      </div>
    </button>
  )
}
