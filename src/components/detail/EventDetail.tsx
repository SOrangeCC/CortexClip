import { Clock, Sparkles, Star, Tag } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { C, KIND_LABEL, eventColor, eventToneName } from '../../lib/theme'
import { pct } from '../../lib/time'
import { ExportPanel } from './ExportPanel'
import { SalienceBars } from './SalienceBars'
import { SlicePlayer } from './SlicePlayer'

interface Props {
  event: MemoryEvent | null
  onToggleStar: (id: number) => void
  onNotify: (msg: string) => void
}

export function EventDetail({ event, onToggleStar, onNotify }: Props) {
  if (!event) {
    return (
      <div className="glass flex h-full items-center justify-center rounded-xl text-[12.5px] text-slate-500">
        点击波形上的任意节点，查看该时刻的记忆切片
      </div>
    )
  }
  const color = eventColor(event)
  const starred = event.is_starred

  return (
    <div key={event.event_id} className="glass animate-fadeUp grid h-full min-h-0 grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] gap-4 rounded-xl p-3.5">
      <SlicePlayer event={event} accent={color} />

      <div className="scroll-thin flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md px-2 py-0.5 text-[10.5px] font-semibold" style={{ color, background: `${color}1f`, border: `1px solid ${color}55` }}>
              {eventToneName(event)}
            </span>
            <span className="text-[11px] text-slate-500">{KIND_LABEL[event.kind]}</span>
            <span className="ml-auto flex items-center gap-1 font-mono text-[11px] text-slate-400">
              <Clock size={11} />
              2026-05-16 {event.time}
            </span>
          </div>
          <h2 className="mt-1.5 text-[14px] font-semibold leading-snug text-slate-100">{event.window_title}</h2>
          <div className="mt-0.5 text-[11px] text-slate-500">应用：{event.app} · 切片 {event.duration} 秒</div>
        </div>

        <div className="rounded-lg border border-white/10 bg-black/20 p-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10.5px] font-semibold text-cyanx">
            <Sparkles size={11} />
            VLM 情景摘要
          </div>
          <p className="text-[12px] leading-relaxed text-slate-300">{event.summary}</p>
        </div>

        <div>
          <div className="label-dim mb-1.5 flex items-center gap-1">
            <Tag size={10} />
            关键词标签
          </div>
          <div className="flex flex-wrap gap-1.5">
            {event.keywords.map((k) => (
              <span key={k} className="chip">{k}</span>
            ))}
          </div>
        </div>

        <SalienceBars breakdown={event.breakdown} total={event.salience_score} color={color} />

        <div className="flex items-center justify-between rounded-lg bg-white/5 px-2.5 py-1.5 text-[11px]">
          <span className="text-slate-400">当前记忆强度</span>
          <span className="font-mono font-semibold" style={{ color: starred ? C.violet : C.cyan }}>
            {pct(event.memory_strength)}
          </span>
        </div>

        <div className="mt-auto space-y-2 pt-1">
          <button
            onClick={() => onToggleStar(event.event_id)}
            className={`btn w-full justify-center ${starred ? 'border-violetx/60 bg-violetx/20 text-violetx shadow-[0_0_18px_rgba(167,139,250,.35)]' : 'border-violetx/35 bg-violetx/10 text-violet-200 hover:bg-violetx/20'}`}
          >
            <Star size={14} className={starred ? 'fill-violetx' : ''} />
            {starred ? '已星标巩固 · 点击取消' : '⭐ 星标巩固（突触强化）'}
          </button>
          <ExportPanel event={event} onDone={onNotify} />
        </div>
      </div>
    </div>
  )
}
