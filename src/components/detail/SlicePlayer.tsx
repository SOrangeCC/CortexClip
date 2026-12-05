import { useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, Volume2 } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { mmss } from '../../lib/time'
import { FramePreview } from '../previews/FramePreview'

interface Props {
  event: MemoryEvent
  accent: string
}

const TICK_MS = 100

// 模拟音视频切片播放器：点击播放/暂停，ASR 字幕随进度同步滚动
export function SlicePlayer({ event, accent }: Props) {
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const subsRef = useRef<HTMLDivElement>(null)
  const dur = Math.max(1, event.duration)

  useEffect(() => {
    setPlaying(false)
    setPos(0)
  }, [event.event_id])

  useEffect(() => {
    if (!playing) return
    const id = window.setInterval(() => {
      setPos((p) => {
        const next = p + TICK_MS / 1000
        if (next >= dur) {
          setPlaying(false)
          return dur
        }
        return next
      })
    }, TICK_MS)
    return () => window.clearInterval(id)
  }, [playing, dur])

  const activeIdx = useMemo(() => {
    let idx = -1
    event.asr.forEach((l, i) => {
      if (pos >= l.t) idx = i
    })
    return idx
  }, [event.asr, pos])

  useEffect(() => {
    const list = subsRef.current
    const line = list?.children[Math.max(0, activeIdx)]
    if (!list || !line) return
    const bounds = list.getBoundingClientRect()
    const row = line.getBoundingClientRect()
    if (row.top < bounds.top) list.scrollBy({ top: row.top - bounds.top, behavior: 'smooth' })
    else if (row.bottom > bounds.bottom) list.scrollBy({ top: row.bottom - bounds.bottom, behavior: 'smooth' })
  }, [activeIdx])

  const toggle = () => {
    if (pos >= dur) setPos(0)
    setPlaying((p) => !p)
  }

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    setPos(Math.min(dur, Math.max(0, ((e.clientX - rect.left) / rect.width) * dur)))
  }

  const currentLine = activeIdx >= 0 ? event.asr[activeIdx].text : ''

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="group relative aspect-video w-full overflow-hidden rounded-lg border border-white/10">
        <FramePreview event={event} className="h-full w-full" />
        {playing && <div className="scan-line pointer-events-none absolute inset-x-0 top-0 z-20 h-8 bg-gradient-to-b from-white/10 to-transparent" />}
        <button onClick={toggle} aria-label={playing ? '暂停' : '播放'} className="absolute inset-0 z-20 flex items-center justify-center">
          <span className={`flex h-12 w-12 items-center justify-center rounded-full border border-white/30 bg-black/50 backdrop-blur transition-opacity ${playing ? 'opacity-0 group-hover:opacity-100' : 'opacity-100'}`}>
            {playing ? <Pause size={20} className="text-white" /> : <Play size={20} className="ml-0.5 text-white" />}
          </span>
        </button>
        {currentLine && (
          <div className="pointer-events-none absolute inset-x-6 bottom-3 z-20 rounded bg-black/65 px-3 py-1.5 text-center text-[12px] text-white backdrop-blur-sm">
            {currentLine}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        <button onClick={toggle} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full" style={{ background: `${accent}22`, color: accent }}>
          {playing ? <Pause size={13} /> : <Play size={13} className="ml-0.5" />}
        </button>
        <span className="w-10 font-mono text-[10.5px] text-slate-400">{mmss(pos)}</span>
        <div onClick={seek} className="relative h-5 flex-1 cursor-pointer">
          <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/10" />
          <div className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full" style={{ width: `${(pos / dur) * 100}%`, background: accent, boxShadow: `0 0 8px ${accent}` }} />
          {event.asr.map((l) => (
            <i key={l.t} className="absolute top-1/2 h-2 w-px -translate-y-1/2 bg-white/35" style={{ left: `${(l.t / dur) * 100}%` }} />
          ))}
          <div className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-void" style={{ left: `${(pos / dur) * 100}%`, borderColor: accent }} />
        </div>
        <span className="w-10 text-right font-mono text-[10.5px] text-slate-400">{mmss(dur)}</span>
        <Volume2 size={13} className="text-slate-500" />
      </div>

      <div ref={subsRef} className="scroll-thin min-h-[64px] flex-1 space-y-1 overflow-y-auto rounded-lg bg-black/25 p-2">
        {event.asr.map((l, i) => (
          <button
            key={`${l.t}-${i}`}
            onClick={() => setPos(l.t)}
            className={`flex w-full gap-2 rounded px-1.5 py-0.5 text-left text-[11.5px] leading-snug transition-colors ${i === activeIdx ? 'bg-white/10 text-white' : 'text-slate-500 hover:text-slate-300'}`}
          >
            <span className="shrink-0 font-mono text-[10px]" style={{ color: i === activeIdx ? accent : undefined }}>{mmss(l.t)}</span>
            <span>{l.text}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
