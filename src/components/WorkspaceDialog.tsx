import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { NeuralBackdrop } from './NeuralBackdrop'

export function WorkspaceDialog({ title, onClose, children, wide = false }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const onDismiss = useRef(onClose)
  onDismiss.current = onClose
  useLayoutEffect(() => {
    const dialog = ref.current!
    const trigger = document.activeElement
    dialog.showModal()
    // Escape can also be delivered to the outer terminal dialog by the host browser.
    const host = window.frameElement?.closest('dialog')
    const closeInner = (event: Event) => {
      if (!dialog.open || event.defaultPrevented) return
      event.preventDefault()
      onDismiss.current()
    }
    host?.addEventListener('cancel', closeInner)
    return () => {
      host?.removeEventListener('cancel', closeInner)
      dialog.close()
      if ((trigger instanceof HTMLElement || trigger instanceof SVGElement) && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={ref} className={'studio-dialog' + (wide ? ' wide' : '')} aria-labelledby={titleId}
    onCancel={e => { e.preventDefault(); onClose() }}
    onClick={e => {
      if (e.target !== e.currentTarget) return
      const b = e.currentTarget.getBoundingClientRect()
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) onClose()
    }}>
    <NeuralBackdrop variant="dialog" />
    <header className="studio-dialog-head"><h2 id={titleId}>{title}</h2>
      <button type="button" aria-label="关闭弹窗" onClick={onClose} autoFocus><X size={20} /></button>
    </header>
    <div className="studio-dialog-body">{children}</div>
  </dialog>
}
