import { useState } from 'react'
import type { MemoryEvent } from '../../types'

interface Props {
  event: Pick<MemoryEvent, 'frame_path' | 'window_title'>
  className?: string
}

export function FramePreview({ event, className = '' }: Props) {
  const src = event.frame_path
  const [result, setResult] = useState<{ src: string; ok: boolean } | null>(null)
  const loaded = result?.src === src && result.ok
  const broken = result?.src === src && !result.ok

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
      {(!src || broken) && (
        <div className="absolute inset-0 flex items-center justify-center text-[12px] text-slate-400">截图不可用</div>
      )}
    </div>
  )
}
