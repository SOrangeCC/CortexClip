import { useCallback, useState } from 'react'
import type { ConsolidateResult } from '../types'
import { api } from '../api/client'

const MIN_REPLAY_MS = 1500

// 模拟睡眠巩固：先播放"海马体回放"动画，再展示提炼结果
export function useConsolidate() {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<ConsolidateResult | null>(null)

  const run = useCallback(async () => {
    if (busy) return
    setBusy(true)
    setData(null)
    setOpen(true)
    const t0 = Date.now()
    const result = await api.consolidate()
    window.setTimeout(() => {
      setData(result)
      setBusy(false)
    }, Math.max(0, MIN_REPLAY_MS - (Date.now() - t0)))
  }, [busy])

  const close = useCallback(() => setOpen(false), [])

  return { open, busy, data, run, close }
}
