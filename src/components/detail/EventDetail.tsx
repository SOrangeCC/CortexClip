import { ChevronDown, Download, Gauge, Star } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { KIND_LABEL, eventColor, eventToneName } from '../../lib/theme'
import { pct, recordingTime } from '../../lib/time'
import { ExportPanel } from './ExportPanel'
import { SalienceBars } from './SalienceBars'
import { SlicePlayer } from './SlicePlayer'
import './detail-layout.css'

interface Props {
  mock: boolean
  event: MemoryEvent | null
  liveSessionId: string | null
  exportAllowed: boolean
  onToggleStar: (id: number) => void
  onNotify: (msg: string) => void
}

export function EventDetail({ mock, event, liveSessionId, exportAllowed, onToggleStar, onNotify }: Props) {
  if (!event) return <p className="clip-empty">选择时间轴上的一个片段，查看它的画面与记录。</p>
  const color = eventColor(event)
  return (
    <article key={event.event_id} className="clip-entry">
      <header className="clip-entry-head">
        <div className="clip-entry-meta">
          <span>{event.app}</span><time>{mock && event.recorded_at === undefined ? '2026-05-16 ' : ''}{recordingTime(event)}</time>
          <span>{event.duration} 秒</span>
          {(event.merged_count ?? 0) > 1 && <span>已合并 {event.merged_count} 条</span>}
        </div>
        <h3>{event.window_title || KIND_LABEL[event.kind]}</h3>
      </header>
      <div className="clip-entry-grid">
        <div className="clip-player"><SlicePlayer event={event} accent={color} mock={mock} /></div>
        <div className="clip-reading">
          <div><h4>情景摘要</h4><p>{event.summary || '这个片段尚无摘要。'}</p></div>
          {event.keywords.length > 0 && <ul className="clip-keywords" aria-label="关键词">
            {event.keywords.map(k => <li key={k}>{k}</li>)}
          </ul>}
          <button type="button" className="clip-star" aria-pressed={event.is_starred} onClick={() => onToggleStar(event.event_id)}>
            <Star size={16} fill={event.is_starred ? 'currentColor' : 'none'}/>{event.is_starred ? '已星标' : '星标这条记忆'}
          </button>
        </div>
      </div>
      <div className="clip-folds">
        <details><summary><Gauge size={17}/>记忆分析<ChevronDown className="clip-chevron" size={16}/></summary>
          <div className="clip-fold-body"><p className="clip-analysis-line">{eventToneName(event)} · {KIND_LABEL[event.kind]} · 当前记忆强度 {pct(event.memory_strength)}</p>
            <SalienceBars breakdown={event.breakdown} total={event.salience_score} color={color}/>
          </div>
        </details>
        <details><summary><Download size={17}/>导出记忆<ChevronDown className="clip-chevron" size={16}/></summary>
          <div className="clip-fold-body"><ExportPanel mock={mock} event={event} liveSessionId={liveSessionId} exportAllowed={exportAllowed} onDone={onNotify}/></div>
        </details>
      </div>
    </article>
  )
}
