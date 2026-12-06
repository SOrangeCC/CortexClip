import { useState, type ReactElement } from 'react'
import type { EventKind, MemoryEvent } from '../../types'
import { Traceback2Preview, EditPreview, ScalePreview } from './CodePreviews'
import { DocsPreview } from './DocsPreview'
import { IdlePreview, MusicPreview } from './IdleMusicPreview'
import { IssuePreview } from './IssuePreview'
import { PaperPreview } from './PaperPreview'
import { RunPreview, SuccessPreview } from './RunSuccessPreview'
import { TracebackPreview } from './TracebackPreview'
import { VideoPreview } from './VideoPreview'

const BY_KIND: Record<EventKind, () => ReactElement> = {
  paper: PaperPreview,
  traceback: TracebackPreview,
  issue: IssuePreview,
  docs: DocsPreview,
  video: VideoPreview,
  idle: IdlePreview,
  music: MusicPreview,
  edit: EditPreview,
  scale: ScalePreview,
  traceback2: Traceback2Preview,
  run: RunPreview,
  success: SuccessPreview,
}

interface Props {
  event: Pick<MemoryEvent, 'kind' | 'frame_path' | 'window_title'>
  className?: string
  mock?: boolean
}

export function FramePreview({ event, className = '', mock = true }: Props) {
  const src = mock ? '' : event.frame_path
  const [result, setResult] = useState<{ src: string; ok: boolean } | null>(null)
  const loaded = result?.src === src && result.ok
  const broken = result?.src === src && !result.ok

  const Fallback = BY_KIND[event.kind]

  return (
    <div className={`relative overflow-hidden bg-void ${className}`}>
      {src && !broken && (
        <img
          key={src}
          src={src}
          alt={event.window_title}
          className={`absolute inset-0 z-10 h-full w-full object-cover ${loaded ? '' : 'invisible'}`}
          onLoad={() => setResult({ src, ok: true })}
          onError={() => setResult({ src, ok: false })}
          draggable={false}
        />
      )}
      {src && !broken && !loaded && <div className="studio-image-placeholder absolute inset-0" role="status" aria-label="正在加载截图" />}
      {mock ? (
        <div className="absolute inset-0"><Fallback /></div>
      ) : (!src || broken) && (
        <div className="absolute inset-0 flex items-center justify-center text-[12px] text-slate-400">截图不可用</div>
      )}
    </div>
  )
}
