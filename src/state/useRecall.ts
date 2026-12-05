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

const welcomeFor = (mock: boolean): ChatMsg => ({
  id: 1,
  role: 'ai',
  text: mock
    ? '你好，我是 CortexClip 的本地记忆助手。可以用文字或语音模糊描述想找回的画面与对话，所有检索都在这台设备上完成。'
    : '你好，我是 CortexClip 记忆助手（已共享云端 Gemini 配置，不可用时自动回退本地检索）。可以直接提问，我会结合语义与时间线索帮你定位画面。',
})

const RETRIEVAL_MS = 600

export function useRecall(context: MemoryContext) {
  const [messages, setMessages] = useState<ChatMsg[]>(() => [welcomeFor(context.mock)])
  const [busy, setBusy] = useState(false)
  const seq = useRef(2)
  const generation = useRef(0)
  const pending = useRef(false)

  const clear = useCallback(() => {
    generation.current++
    pending.current = false
    setBusy(false)
    setMessages([welcomeFor(context.mock)])
  }, [context.mock])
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
