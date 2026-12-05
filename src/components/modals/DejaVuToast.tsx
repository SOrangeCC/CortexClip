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
      <div className="relative overflow-hidden rounded-2xl border border-violetx/50 bg-[#150F2B]/90 p-4 shadow-[0_0_40px_rgba(167,139,250,.35)] backdrop-blur-xl">
        <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-violetx/30 blur-3xl" />
        <button onClick={onClose} aria-label="关闭提示" className="absolute right-2.5 top-2.5 rounded p-1 text-slate-500 hover:bg-white/10 hover:text-slate-200">
          <X size={13} />
        </button>
        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-violetx">
          <Sparkles size={13} />
          主动联想 · 既视感唤醒（Déjà Vu）
        </div>
        <button onClick={() => onJump(relatedId)} className="mt-2 block w-full text-left">
          <p className="text-[12.5px] leading-relaxed text-slate-100">{hint.message}</p>
          <div className="mt-2.5 flex items-center justify-between">
            <span className="rounded-full bg-violetx/20 px-2 py-0.5 font-mono text-[10.5px] text-violetx">相似度 {Math.round(hint.similarity * 100)}%</span>
            <span className="text-[11.5px] font-medium text-cyanx">一键回溯 →</span>
          </div>
        </button>
        <div className="mt-3 h-0.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full origin-left bg-violetx" style={{ animation: `shrink ${AUTO_CLOSE_MS}ms linear forwards` }} />
        </div>
      </div>
    </div>
  )
}
