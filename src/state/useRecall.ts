import { useCallback, useEffect, useRef, useState } from 'react'
import type { RecallHit } from '../types'
import { api, apiErrorMessage, type MemoryContext } from '../api/client'

export interface ChatMsg {
  id: number
  role: 'user' | 'ai'
  text: string
  hits?: RecallHit[]
  pending?: boolean
}

const welcome: ChatMsg = {
  id: 1,
  role: 'ai',
  text: '可以描述想找回的窗口、画面或对话，我会在所选会话的记忆中查询。',
}

const RETRIEVAL_MS = 600

export function useRecall(context: MemoryContext) {
  const [messages, setMessages] = useState<ChatMsg[]>(() => [welcome])
  const [busy, setBusy] = useState(false)
  const seq = useRef(2)
  const generation = useRef(0)
  const pending = useRef(false)

  const clear = useCallback(() => {
    generation.current++
    pending.current = false
    setBusy(false)
    setMessages([welcome])
  }, [])
  useEffect(clear, [context, clear])

  const ask = useCallback(
    async (query: string) => {
      const q = query.trim()
      if (!q || pending.current) return
      pending.current = true
      const request = generation.current
      const userId = seq.current++
      const aiId = seq.current++
      setBusy(true)
      setMessages((m) => [
        ...m,
        { id: userId, role: 'user', text: q },
        { id: aiId, role: 'ai', text: '', pending: true },
      ])
      const wait = new Promise<void>((r) => window.setTimeout(r, RETRIEVAL_MS))
      try {
        const [res] = await Promise.all([api.recall(context, q), wait])
        if (generation.current !== request) return
        setMessages((m) =>
          m.map((x) => (x.id === aiId ? { ...x, text: res.answer, hits: res.hits, pending: false } : x)),
        )
      } catch (error) {
        if (generation.current === request) {
          setMessages((m) => m.map((x) => x.id === aiId ? { ...x, text: apiErrorMessage(error), pending: false } : x))
        }
      } finally {
        if (generation.current === request) {
          pending.current = false
          setBusy(false)
        }
      }
    },
    [context],
  )

  return { messages, busy, ask, clear }
}
