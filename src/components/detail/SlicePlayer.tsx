import type { MemoryEvent } from '../../types'
import { mmss } from '../../lib/time'
import { FramePreview } from '../previews/FramePreview'

export function SlicePlayer({ event }: { event: MemoryEvent }) {
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <FramePreview event={event} className="aspect-video w-full rounded-[12px]" />
      {event.asr.length > 0 && <details className="studio-transcript">
        <summary>语音转写 <span>{event.asr.length} 条</span></summary>
        <ol className="scroll-thin space-y-1 overflow-y-auto rounded-[12px] bg-fill p-2.5">
          {event.asr.map((line, i) => <li key={i} className="flex gap-2 text-[12px]">
            <time className="shrink-0 tabular-nums text-label2">{mmss(line.t)}</time>
            <span>{line.text}</span>
          </li>)}
        </ol>
      </details>}
    </div>
  )
}
