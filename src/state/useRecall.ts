import { useCallback, useRef, useState } from 'react'
import type { RecallHit } from '../types'
import { api } from '../api/client'

export interface ChatMsg {
  id: number
  role: 'user' | 'ai'
  text: string
  hits?: RecallHit[]
  pending?: boolean
}

const WELCOME: ChatMsg = {
  id: 1,
  role: 'ai',
  text: '你好，我是 CortexClip 的本地记忆助手。可以用文字或语音模糊描述想找回的画面与对话，所有检索都在这台设备上完成。',
}

const RETRIEVAL_MS = 600

export function useRecall() {
  const [messages, setMessages] = useState<ChatMsg[]>([WELCOME])
  const [busy, setBusy] = useState(false)
  const seq = useRef(2)

  const ask = useCallback(
    async (query: string) => {
      const q = query.trim()
      if (!q || busy) return
      const userId = seq.current++
      const aiId = seq.current++
      setBusy(true)
      setMessages((m) => [
        ...m,
        { id: userId, role: 'user', text: q },
        { id: aiId, role: 'ai', text: '', pending: true },
      ])
      const wait = new Promise<void>((r) => window.setTimeout(r, RETRIEVAL_MS))
      const [res] = await Promise.all([api.recall(q), wait])
      setMessages((m) =>
        m.map((x) => (x.id === aiId ? { ...x, text: res.answer, hits: res.hits, pending: false } : x)),
      )
      setBusy(false)
    },
    [busy],
  )

  const clear = useCallback(() => setMessages([WELCOME]), [])

  return { messages, busy, ask, clear }
}
