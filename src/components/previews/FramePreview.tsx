import { useEffect, useState, type ReactElement } from 'react'
import { apiConfig } from '../../api/client'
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
}

// 真实 frame_path 图片加载失败时，自动回退到事件专属的高保真 SVG 预览，页面永远没有裂图
export function FramePreview({ event, className = '' }: Props) {
  // The bundled demo includes a vector preview for every sample. Live events can supply an image.
  const src = apiConfig.MOCK_MODE ? '' : event.frame_path
  const [broken, setBroken] = useState(!src)

  useEffect(() => {
    setBroken(!src)
  }, [src])

  const Fallback = BY_KIND[event.kind]

  return (
    <div className={`relative overflow-hidden bg-void ${className}`}>
      {src && !broken && (
        <img
          src={src}
          alt={event.window_title}
          className="absolute inset-0 z-10 h-full w-full object-cover"
          onError={() => setBroken(true)}
          draggable={false}
        />
      )}
      <div className="absolute inset-0">
        <Fallback />
      </div>
    </div>
  )
}
