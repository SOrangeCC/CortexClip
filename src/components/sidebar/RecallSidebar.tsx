import { useEffect, useRef, useState } from 'react'
import { CornerDownLeft, Trash2 } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import type { AttentionItem } from '../../lib/attention'
import type { ChatMsg } from '../../state/useRecall'
import { DEMO_PHRASES } from '../../lib/speech'
import { CortexLogo, type MascotMood } from '../CortexLogo'
import { AttentionBars } from './AttentionBars'
import { HitCard } from './HitCard'
import { MicButton } from './MicButton'
import { RecallInput } from './RecallInput'
import { MemoryLoader } from '../MemoryLoader'

interface Props {
  attention: AttentionItem[]
  messages: ChatMsg[]
  busy: boolean
  events: MemoryEvent[]
  onAsk: (q: string) => void
  onClear: () => void
  onLocate: (id: number) => void
  onNotice: (msg: string) => void
}

export function RecallSidebar({ attention, messages, busy, events, onAsk, onClear, onLocate, onNotice }: Props) {
  const [input, setInput] = useState('')
  const [justAnswered, setJustAnswered] = useState(false)
  const historyRef = useRef<HTMLDivElement>(null)
  const prevCountRef = useRef(messages.length)
  const byId = new Map(events.map((e) => [e.event_id, e]))

  useEffect(() => {
    const history = historyRef.current
    history?.scrollTo({ top: history.scrollHeight, behavior: 'smooth' })
  }, [messages])

  useEffect(() => {
    const last = messages[messages.length - 1]
    if (!busy && last?.role === 'ai' && !last.pending && messages.length > 1 && messages.length >= prevCountRef.current) {
      setJustAnswered(true)
      const timer = window.setTimeout(() => setJustAnswered(false), 2000)
      prevCountRef.current = messages.length
      return () => window.clearTimeout(timer)
    }
    prevCountRef.current = messages.length
  }, [messages, busy])

  const assistantMood: MascotMood = busy ? 'thinking' : justAnswered ? 'happy' : 'calm'

  const send = (text: string) => {
    if (!text.trim() || busy) return
    onAsk(text)
    setInput('')
  }

  return (
    <aside className="cc-recall-pane bar flex min-h-0 shrink-0 flex-col gap-3.5 border-l-[0.5px] border-sep">
      <AttentionBars items={attention} />

      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 text-[13px] font-semibold text-label">
          <CortexLogo size={26} mood={assistantMood} className="shrink-0" />
          模糊语义召回
        </h2>
        <button type="button" onClick={onClear} title="清空对话" aria-label="清空对话" className="rounded-full p-1.5 text-label2 hover:bg-fill hover:text-label">
          <Trash2 size={13} strokeWidth={1.8} />
        </button>
      </div>

      <div ref={historyRef} className="cc-chat-log scroll-thin -mr-1 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="animate-fadeUp flex justify-end">
              <div className="max-w-[88%] rounded-[18px] rounded-br-[5px] bg-accent px-3.5 py-2 text-[13px] leading-snug text-white">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} className="animate-fadeUp space-y-2">
              <div className="max-w-[94%] rounded-[18px] rounded-bl-[5px] bg-bubble px-3.5 py-2.5">
                {m.pending ? <MemoryLoader>正在检索相关记忆…</MemoryLoader> : <p className="text-[13px] leading-relaxed text-label">{m.text}</p>}
              </div>
              {m.hits && m.hits.length > 0 && (
                <div className="space-y-1.5">
                  <div className="label-dim">命中 {m.hits.length} 条记忆</div>
                  {m.hits.map((h) => (
                    <HitCard key={h.event_id} hit={h} event={byId.get(h.event_id)} onLocate={onLocate} />
                  ))}
                </div>
              )}
            </div>
          ),
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        {DEMO_PHRASES.map((q) => (
          <button key={q} type="button" disabled={busy} onClick={() => send(q)} className="chip w-full justify-start rounded-[12px] px-3 py-1.5 text-left text-[12.5px] disabled:opacity-50">
            <CornerDownLeft size={12} className="shrink-0 text-label2" />
            {q}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          send(input)
        }}
        className="cc-composer flex items-center gap-2.5"
      >
        <RecallInput value={input} onChange={setInput} busy={busy} />
        <MicButton disabled={busy} onText={setInput} onSubmit={send} onNotice={onNotice} />
      </form>
    </aside>
  )
}
