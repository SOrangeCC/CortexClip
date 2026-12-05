import { useId } from 'react'
import { ArrowRight, ChevronDown, ChevronUp, Pause, Play, Route, RotateCcw, SkipBack, SkipForward, X } from 'lucide-react'
import { FramePreview } from '../previews/FramePreview'
import { mmss, timeToSec } from '../../lib/time'
import type { MemoryReplay } from './useMemoryReplay'
import './replay-card.css'

interface Props {
  playback: MemoryReplay
  mock: boolean
  onJump: (id: number) => void
}

// Stations are positioned by the elapsed time in the recording, independently
// of the much shorter viewing time given to each stop in the guided replay.
function timelineOffsets(steps: MemoryReplay['steps']) {
  let last = timeToSec(steps[0].event.time)
  let elapsed = 0
  const times = steps.map(({ event }) => {
    const now = timeToSec(event.time)
    elapsed += (now - last + 86400) % 86400
    last = now
    return elapsed
  })
  return times.map((time, i) => elapsed ? time / elapsed : i / Math.max(1, times.length - 1))
}

export function ReplayCard({ playback, mock, onJump }: Props) {
  const detailsId = useId()
  const { steps, index, playing, details, finished, togglePlay, seek, toggleDetails, stop } = playback
  const { event, label } = steps[index]
  const marks = timelineOffsets(steps)
  const playbackAction = finished ? '重新播放' : playing ? '暂停回放' : '继续回放'
  const PlayIcon = finished ? RotateCcw : playing ? Pause : Play
  return (
    <section className="cc-sky-card cc-path-replay" aria-label="记忆路径回放">
      <div className="cc-node-card-inner">
        <header className="cc-node-card-header cc-replay-header">
          <span><Route size={14} aria-hidden="true" />记忆路径回放</span>
          <time>{event.time}</time>
          <button type="button" aria-label="结束回放" title="结束回放" onClick={stop}><X size={15} /></button>
        </header>

        <div className="cc-replay-body">
          <div className="cc-replay-caption" aria-live="polite" aria-atomic="true">
            <p>{event.app} <span>·</span> 第 {index + 1} / {steps.length} 站</p>
            <h3>{label}</h3>
          </div>
          {details ? (
            <div className="cc-replay-details" id={detailsId}>
              <h4>{event.window_title}</h4>
              <p>{event.summary}</p>
              {event.keywords.length > 0 && <div className="cc-node-card-tags">
                {event.keywords.map(keyword => <span key={keyword}>{keyword}</span>)}
              </div>}
              {event.asr.length > 0 && <ul aria-label="窗口片段语音摘录">
                {event.asr.map((line, i) => <li key={i}><time>{mmss(line.t)}</time><span>{line.text}</span></li>)}
              </ul>}
              <button type="button" className="cc-replay-jump" onClick={() => onJump(event.event_id)}>
                跳转到时间轴<ArrowRight size={12} aria-hidden="true" />
              </button>
            </div>
          ) : <FramePreview key={event.event_id} event={event} mock={mock} className="cc-replay-frame" />}
        </div>

        <footer className="cc-replay-footer">
          <nav className="cc-replay-timeline" aria-label="回放时间轴">
            <div className="cc-replay-track">
              <div className="cc-replay-progress" style={{ width: `${marks[index] * 100}%` }} />
              <i className="cc-replay-cursor" aria-hidden="true" style={{ left: `${marks[index] * 100}%` }} />
              {steps.map((step, i) => <button type="button" key={step.event.event_id}
                style={{ left: `${marks[i] * 100}%` }} title={`${step.event.time} · ${step.label}`}
                aria-label={`跳到第 ${i + 1} 站，${step.event.time}，${step.label}`}
                aria-current={index === i ? 'step' : undefined} onClick={() => seek(i)} />)}
            </div>
            <div className="cc-replay-time-range" aria-hidden="true">
              <time>{steps[0].event.time}</time><time>{steps[steps.length - 1].event.time}</time>
            </div>
          </nav>
          <div className="cc-replay-controls" aria-label="播放控制">
            <button type="button" aria-label="上一站" title="上一站" disabled={index === 0} onClick={() => seek(index - 1)}>
              <SkipBack size={14} />
            </button>
            <button type="button" className="cc-replay-play" aria-label={playbackAction} title={playbackAction} onClick={togglePlay}>
              <PlayIcon size={15} />
            </button>
            <button type="button" aria-label="下一站" title="下一站" disabled={index === steps.length - 1} onClick={() => seek(index + 1)}>
              <SkipForward size={14} />
            </button>
            <button type="button" className="cc-replay-expand" aria-expanded={details} aria-controls={details ? detailsId : undefined} onClick={toggleDetails}>
              {details ? '收起细节' : '展开细节'}{details ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
        </footer>
      </div>
    </section>
  )
}
