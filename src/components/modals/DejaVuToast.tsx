import { useEffect } from 'react'
import { Sparkles, X } from 'lucide-react'
import type { ProactiveHint } from '../../types'

interface Props {
  hint: ProactiveHint | null
  seq: number
  onJump: (id: number) => void
  onClose: () => void
}

const AUTO_CLOSE_MS = 14000

// 主动联想 · 既视感唤醒：右下角滑入，点击一键回溯到相似的历史记忆
export function DejaVuToast({ hint, seq, onJump, onClose }: Props) {
  useEffect(() => {
    if (!hint) return
    const t = window.setTimeout(onClose, AUTO_CLOSE_MS)
    return () => window.clearTimeout(t)
  }, [hint, seq, onClose])

  if (!hint || hint.related_event_id === null) return null
  const relatedId = hint.related_event_id

  return (
    <div key={seq} className="animate-slideIn fixed bottom-6 right-[396px] z-50 w-[360px]">
      <div className="glass-strong relative overflow-hidden rounded-[22px] p-4">
        <button onClick={onClose} aria-label="关闭提示" className="absolute right-3 top-3 flex h-5 w-5 items-center justify-center rounded-full bg-fill text-label2 transition-colors hover:bg-fillstrong hover:text-label">
          <X size={11} />
        </button>
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-violetx">
          <Sparkles size={13} strokeWidth={1.8} />
          主动联想 · 既视感唤醒（Déjà Vu）
        </div>
        <button onClick={() => onJump(relatedId)} className="mt-2 block w-full text-left">
          <p className="text-[13px] leading-relaxed text-label">{hint.message}</p>
          <div className="mt-2.5 flex items-center justify-between">
            <span className="rounded-full bg-fill px-2 py-0.5 text-[11px] tabular-nums text-label">相似度 {Math.round(hint.similarity * 100)}%</span>
            <span className="text-[12px] font-medium text-accent">一键回溯 →</span>
          </div>
        </button>
        <div className="mt-3 h-[3px] overflow-hidden rounded-full bg-track">
          <div className="h-full origin-left bg-accent" style={{ animation: `shrink ${AUTO_CLOSE_MS}ms linear forwards` }} />
        </div>
      </div>
    </div>
  )
}
