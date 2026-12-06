/*! From Uiverse.io by adamgiebl - https://uiverse.io/adamgiebl/new-lionfish-4
 * MIT License, Copyright (c) adamgiebl (Adam Giebl)
 * From Uiverse.io by pharmacist-sabot - https://uiverse.io/pharmacist-sabot/funny-gecko-48
 * MIT License, Copyright (c) pharmacist-sabot (Suradet P150) */
import { ArrowRight, FileText, Route, Star, X } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { APP_COLOR, KIND_LABEL, eventToneName } from '../../lib/theme'
import { pct, recordingTime } from '../../lib/time'
import { SolidStar } from './SolidStar'
import type { Orbit } from './atlasSpace'
import './solid-star.css'

export interface GraphCardProps {
  event: MemoryEvent
  orbit?: Orbit
  onJump: (id: number) => void
  onClose: () => void
  onReplay?: () => void
  replayLabel?: string
}

export function GraphCard({ event, orbit, onJump, onClose, onReplay, replayLabel }: GraphCardProps) {
  const kind = KIND_LABEL[event.kind]
  return (
    <section className="cc-sky-card" aria-label={`${kind}记忆卡`}>
      <div className="cc-node-card-inner cc-node-console">
        <header className="cc-node-card-header">
          <span><FileText size={13} aria-hidden="true" />{kind}</span>
          <i className="cc-node-console-dots" aria-hidden="true" />
          <time>{recordingTime(event)}</time>
          <button type="button" onClick={onClose} aria-label="关闭记忆卡"><X size={16} /></button>
        </header>
        <div className="cc-node-card-body" key={event.event_id}>
          <div className="cc-star-card-title">
            <svg viewBox="-32 -32 64 64" aria-hidden="true">
              <SolidStar size={28} eventId={event.event_id} starred={event.is_starred} active orbit={orbit} />
            </svg>
            <div>
              <p style={{ color: APP_COLOR[event.app] }}>{event.app}{event.is_starred && <Star size={11} aria-label="星标记忆" />}</p>
              <h3>{event.window_title}</h3>
            </div>
          </div>
          <p className="cc-node-card-summary">{event.summary}</p>
          <div className="cc-node-card-tags">
            {event.keywords.slice(0, 5).map(keyword => <span key={keyword}>{keyword}</span>)}
          </div>
        </div>
        {onReplay && <button type="button" className="cc-node-replay-start" onClick={onReplay}>
          <Route size={15} aria-hidden="true" />{replayLabel ?? '回放这条排查过程'}
        </button>}
        <footer className="cc-node-card-footer">
          <div><span>{eventToneName(event)}</span><strong>强度 {pct(event.memory_strength)}</strong></div>
          <button type="button" className="cc-node-card-jump" onClick={() => onJump(event.event_id)}>
            <span data-text="跳转到时间轴">跳转到时间轴</span><ArrowRight size={13} aria-hidden="true" />
          </button>
        </footer>
      </div>
    </section>
  )
}
