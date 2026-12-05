import { useCallback, useEffect, useState } from 'react'
import type { ProactiveHint } from '../types'
import { api } from '../api/client'

// 主动联想（既视感唤醒）：选中事件后短暂延迟，向后端查询是否有高度相似的历史记忆
export function useHint(selectedId: number | null) {
  const [hint, setHint] = useState<ProactiveHint | null>(null)
  const [seq, setSeq] = useState(0)

  useEffect(() => {
    if (selectedId === null) {
      setHint(null)
      return
    }
    let alive = true
    const timer = window.setTimeout(() => {
      api.hint(selectedId).then((h) => {
        if (!alive) return
        setHint(h.triggered ? h : null)
        if (h.triggered) setSeq((n) => n + 1)
      })
    }, 450)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [selectedId])

  const trigger = useCallback(async (id: number) => {
    const h = await api.hint(id)
    setHint(h.triggered ? h : null)
    if (h.triggered) setSeq((n) => n + 1)
    return h.triggered
  }, [])

  const dismiss = useCallback(() => setHint(null), [])

  return { hint, seq, trigger, dismiss }
}
