import { useCallback, useRef, useState } from 'react'
import type { ToastMsg, ToastTone } from '../types'

export type Notify = (tone: ToastTone, text: string) => void

export function useToasts() {
  const [toasts, setToasts] = useState<ToastMsg[]>([])
  const seq = useRef(1)

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id))
  }, [])

  const push: Notify = useCallback(
    (tone, text) => {
      const id = seq.current++
      setToasts((list) => [...list.slice(-3), { id, tone, text }])
      window.setTimeout(() => dismiss(id), 3800)
    },
    [dismiss],
  )

  return { toasts, push, dismiss }
}
