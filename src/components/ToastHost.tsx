import { AlertTriangle, CheckCircle2, Info, XCircle, X } from 'lucide-react'
import type { ToastMsg, ToastTone } from '../types'
import { C } from '../lib/theme'
import { createPortal } from 'react-dom'
import { useLayoutEffect, useState } from 'react'

interface Props {
  toasts: ToastMsg[]
  onDismiss: (id: number) => void
}

const TONE: Record<ToastTone, { color: () => string; Icon: typeof Info }> = {
  info: { color: () => C.blue, Icon: Info },
  success: { color: () => C.emerald, Icon: CheckCircle2 },
  warn: { color: () => C.amber, Icon: AlertTriangle },
  error: { color: () => C.coral, Icon: XCircle },
}

export function ToastHost({ toasts, onDismiss }: Props) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  useLayoutEffect(() => { setDialog(document.querySelector<HTMLDialogElement>('.studio-dialog[open]')) })
  const notices = (
    <div aria-live="polite" className="pointer-events-none fixed left-1/2 top-[68px] z-[70] flex max-w-[94vw] -translate-x-1/2 flex-col items-center gap-2">
      {toasts.map((t) => {
        const { color: toneColor, Icon } = TONE[t.tone]
        const color = toneColor()
        return (
          <div
            key={t.id}
            className="glass-strong animate-fadeUp pointer-events-auto flex max-w-[520px] items-start gap-2.5 rounded-full px-4 py-2.5"
          >
            <Icon size={15} className="mt-0.5 shrink-0" style={{ color }} strokeWidth={2} />
            <span className="text-[13px] leading-snug text-label">{t.text}</span>
            <button onClick={() => onDismiss(t.id)} aria-label="关闭通知" className="shrink-0 rounded-full p-0.5 text-label2 hover:text-label">
              <X size={12} />
            </button>
          </div>
        )
      })}
    </div>
  )
  return dialog?.isConnected ? createPortal(notices, dialog) : notices
}
