import { Clock, Sparkles, Star, Tag } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { C, KIND_LABEL, eventColor, eventToneName } from '../../lib/theme'
import { pct, recordingTime } from '../../lib/time'
import { ExportPanel } from './ExportPanel'
import { SalienceBars } from './SalienceBars'
import { SlicePlayer } from './SlicePlayer'

interface Props {
  mock: boolean
  event: MemoryEvent | null
  liveSessionId: string | null
  exportAllowed: boolean
  onToggleStar: (id: number) => void
  onNotify: (msg: string) => void
}

export function EventDetail({ mock, event, liveSessionId, exportAllowed, onToggleStar, onNotify }: Props) {
  if (!event) {
    return (
      <div className="glass flex h-full items-center justify-center rounded-xl text-[12.5px] text-label2">
        点击波形上的任意节点，查看该时刻的记忆切片
      </div>
    )
  }
  const color = eventColor(event)
  const starred = event.is_starred

  return (
    <div key={event.event_id} className="glass animate-fadeUp grid h-full min-h-0 grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] gap-4 rounded-2xl p-3.5">
      <SlicePlayer event={event} accent={color} mock={mock} />

      <div className="scroll-thin flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ color, background: `${color}29` }}>
              {eventToneName(event)}
            </span>
            <span className="text-[12px] text-label2">{KIND_LABEL[event.kind]}</span>
            {event.merged_count && event.merged_count > 1 && (
              <span className="rounded-full bg-fillstrong px-2 py-0.5 text-[11px] font-medium text-label2">
                已压缩 {event.merged_count} 条
              </span>
            )}
            <span className="ml-auto flex items-center gap-1 text-[12px] tabular-nums text-label2">
              <Clock size={12} strokeWidth={1.8} />
              {mock && event.recorded_at === undefined ? '2026-05-16 ' : ''}{recordingTime(event)}
            </span>
          </div>
          <h2 className="mt-1.5 text-[15px] font-semibold leading-snug text-label">{event.window_title}</h2>
          <div className="mt-0.5 text-[12px] text-label2">应用：{event.app} · 切片 {event.duration} 秒</div>
        </div>

        <div className="rounded-[12px] bg-fill p-3">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-label2">
            <Sparkles size={11} strokeWidth={1.8} />
            VLM 情景摘要
          </div>
          <p className="text-[13px] leading-relaxed text-label">{event.summary}</p>
        </div>

        <div>
          <div className="label-dim mb-1.5 flex items-center gap-1">
            <Tag size={11} strokeWidth={1.8} />
            关键词标签
          </div>
          <div className="flex flex-wrap gap-1.5">
            {event.keywords.map((k) => (
              <span key={k} className="chip">{k}</span>
            ))}
          </div>
        </div>

        <SalienceBars breakdown={event.breakdown} total={event.salience_score} color={color} />

        <div className="flex items-center justify-between rounded-[12px] bg-fill px-3 py-2 text-[12px]">
          <span className="text-label2">当前记忆强度</span>
          <span className="font-semibold tabular-nums" style={{ color: starred ? C.violet : C.cyan }}>
            {pct(event.memory_strength)}
          </span>
        </div>

        <div className="mt-auto space-y-2 pt-1">
          <button
            onClick={() => onToggleStar(event.event_id)}
            className={`btn w-full py-2 ${starred ? 'btn-tint-purple' : 'btn-primary'}`}
          >
            <Star size={14} strokeWidth={1.8} className={starred ? 'fill-current' : ''} />
            {starred ? '已星标巩固，点击取消' : '星标巩固（突触强化）'}
          </button>
          <ExportPanel mock={mock} event={event} liveSessionId={liveSessionId} exportAllowed={exportAllowed} onDone={onNotify} />
        </div>
      </div>
    </div>
  )
}
