import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConsolidateResult } from '../types'
import { api, apiErrorMessage, type MemoryContext } from '../api/client'
import type { Notify } from './useToasts'

const MIN_REPLAY_MS = 1500

// 模拟睡眠巩固：先播放"海马体回放"动画，再展示提炼结果
export function useConsolidate(context: MemoryContext, notify: Notify) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<ConsolidateResult | null>(null)
  const generation = useRef(0)
  const timer = useRef<number>()

  const close = useCallback(() => {
    generation.current++
    window.clearTimeout(timer.current)
    setOpen(false)
    setBusy(false)
  }, [])

  useEffect(() => {
    close()
    return () => window.clearTimeout(timer.current)
  }, [context, close])

  const run = useCallback(async () => {
    if (busy) return
    setBusy(true)
    setData(null)
    setOpen(true)
    const t0 = Date.now()
    const request = ++generation.current
    try {
      const result = await api.consolidate(context)
      if (request !== generation.current) return
      timer.current = window.setTimeout(() => {
        setData(result)
        setBusy(false)
      }, Math.max(0, MIN_REPLAY_MS - (Date.now() - t0)))
    } catch (error) {
      if (request !== generation.current) return
      close()
      notify('error', apiErrorMessage(error))
    }
  }, [busy, context, close, notify])

  return { open, busy, data, run, close }
}
