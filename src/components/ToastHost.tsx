import { AlertTriangle, CheckCircle2, Info, XCircle, X } from 'lucide-react'
import type { ToastMsg, ToastTone } from '../types'

interface Props {
  toasts: ToastMsg[]
  onDismiss: (id: number) => void
}

const TONE: Record<ToastTone, { color: string; Icon: typeof Info }> = {
  info: { color: '#22D3EE', Icon: Info },
  success: { color: '#10B981', Icon: CheckCircle2 },
  warn: { color: '#FBBF24', Icon: AlertTriangle },
  error: { color: '#F43F5E', Icon: XCircle },
}

export function ToastHost({ toasts, onDismiss }: Props) {
  return (
    <div className="pointer-events-none fixed left-1/2 top-[68px] z-[70] flex -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => {
        const { color, Icon } = TONE[t.tone]
        return (
          <div
            key={t.id}
            className="glass-strong animate-fadeUp pointer-events-auto flex max-w-[520px] items-start gap-2.5 rounded-xl px-3.5 py-2.5"
            style={{ borderColor: `${color}66`, boxShadow: `0 0 24px ${color}33` }}
          >
            <Icon size={15} className="mt-0.5 shrink-0" style={{ color }} />
            <span className="text-[12.5px] leading-snug text-slate-100">{t.text}</span>
            <button onClick={() => onDismiss(t.id)} aria-label="关闭通知" className="shrink-0 rounded p-0.5 text-slate-500 hover:text-slate-200">
              <X size={12} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
