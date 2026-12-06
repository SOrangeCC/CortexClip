import { useState } from 'react'
import { BookOpenCheck, ChevronDown, Download, Gauge, Star } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { KIND_LABEL, eventColor, eventToneName } from '../../lib/theme'
import { pct, recordingTime } from '../../lib/time'
import { ExportPanel } from './ExportPanel'
import { SalienceBars } from './SalienceBars'
import { SlicePlayer } from './SlicePlayer'
import './detail-layout.css'

interface Props {
  event: MemoryEvent | null
  liveSessionId: string | null
  exportAllowed: boolean
  onToggleStar: (id: number) => void
  onReview: (id: number) => Promise<void>
  onNotify: (msg: string) => void
}

export function EventDetail({ event, liveSessionId, exportAllowed, onToggleStar, onReview, onNotify }: Props) {
  const [savingReview, setSavingReview] = useState(false)
  if (!event) return <p className="clip-empty">选择时间轴上的一个片段，查看它的画面与记录。</p>
  const color = eventColor(event)
  return (
    <article key={event.event_id} className="clip-entry">
      <header className="clip-entry-head">
        <div className="clip-entry-meta">
          <span>{event.app}</span><time>{recordingTime(event)}</time>
          <span>{event.duration} 秒</span>
          {(event.merged_count ?? 0) > 1 && <span>已合并 {event.merged_count} 条</span>}
        </div>
        <h3>{event.window_title || KIND_LABEL[event.kind]}</h3>
      </header>
      <div className="clip-entry-grid">
        <div className="clip-player"><SlicePlayer event={event} /></div>
        <div className="clip-reading">
          <div><h4>情景摘要</h4><p>{event.summary || '这个片段尚无摘要。'}</p></div>
          {event.keywords.length > 0 && <ul className="clip-keywords" aria-label="关键词">
            {event.keywords.map(k => <li key={k}>{k}</li>)}
          </ul>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="clip-star disabled:opacity-50" disabled={savingReview || !liveSessionId || event.review_count == null}
              onClick={async () => {
                setSavingReview(true)
                try { await onReview(event.event_id) } finally { setSavingReview(false) }
              }}>
              <BookOpenCheck size={16}/>{savingReview ? '正在记录…' : '记录复习'}
            </button>
            <button type="button" className="clip-star" aria-pressed={event.is_starred} onClick={() => onToggleStar(event.event_id)}>
              <Star size={16} fill={event.is_starred ? 'currentColor' : 'none'}/>{event.is_starred ? '已星标' : '星标这条记忆'}
            </button>
          </div>
          <div className="text-[13px] text-label2 tabular-nums" aria-live="polite">
            当前估算强度 {pct(event.memory_strength)}
            {event.review_count == null ? <div>录制结束后重启采集服务，即可记录复习。</div> : <> · 已复习 {event.review_count} 次</>}
            {event.last_reviewed_at != null && <div>上次复习 {new Date(event.last_reviewed_at).toLocaleString('zh-CN', { hour12: false })}</div>}
          </div>
        </div>
      </div>
      <div className="clip-folds">
        <details><summary><Gauge size={17}/>记忆分析<ChevronDown className="clip-chevron" size={16}/></summary>
          <div className="clip-fold-body"><p className="clip-analysis-line">{eventToneName(event)} · {KIND_LABEL[event.kind]}</p>
            <SalienceBars breakdown={event.breakdown} total={event.salience_score} color={color}/>
          </div>
        </details>
        <details><summary><Download size={17}/>导出记忆<ChevronDown className="clip-chevron" size={16}/></summary>
          <div className="clip-fold-body"><ExportPanel liveSessionId={liveSessionId} exportAllowed={exportAllowed} onDone={onNotify}/></div>
        </details>
      </div>
    </article>
  )
}
