import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProactiveHint } from '../types'
import { api, type MemoryContext } from '../api/client'

// 主动联想（既视感唤醒）：选中事件后短暂延迟，向后端查询是否有高度相似的历史记忆
export function useHint(selectedId: number | null, context: MemoryContext) {
  const [hint, setHint] = useState<ProactiveHint | null>(null)
  const [seq, setSeq] = useState(0)
  const activeContext = useRef(context)
  activeContext.current = context

  useEffect(() => {
    setHint(null)
    if (selectedId === null) return
    let alive = true
    const timer = window.setTimeout(() => {
      api.hint(context, selectedId).then((h) => {
        if (!alive) return
        setHint(h.triggered ? h : null)
        if (h.triggered) setSeq((n) => n + 1)
      }).catch(() => {})
    }, 450)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [context, selectedId])

  const trigger = useCallback(async (id: number) => {
    try {
      const h = await api.hint(context, id)
      if (activeContext.current !== context) return false
      setHint(h.triggered ? h : null)
      if (h.triggered) setSeq((n) => n + 1)
      return h.triggered
    } catch {
      return false
    }
  }, [context])

  const dismiss = useCallback(() => setHint(null), [])

  return { hint, seq, trigger, dismiss }
}
