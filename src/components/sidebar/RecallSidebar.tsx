import { useEffect, useRef, useState } from 'react'
import { BrainCircuit, CornerDownLeft, Trash2 } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import type { AttentionItem } from '../../lib/attention'
import type { ChatMsg } from '../../state/useRecall'
import { DEMO_PHRASES } from '../../lib/speech'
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
  const historyRef = useRef<HTMLDivElement>(null)
  const byId = new Map(events.map((e) => [e.event_id, e]))

  useEffect(() => {
    const history = historyRef.current
    history?.scrollTo({ top: history.scrollHeight, behavior: 'smooth' })
  }, [messages])

  const send = (text: string) => {
    if (!text.trim() || busy) return
    onAsk(text)
    setInput('')
  }

  return (
    <aside className="cc-recall-pane flex min-h-0 shrink-0 flex-col gap-3.5">
      <AttentionBars items={attention} />

      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[17px] font-semibold text-slate-100">
          <BrainCircuit size={17} className="text-violetx" />
          模糊语义召回
        </h2>
        <button onClick={onClear} title="清空对话" className="rounded p-1 text-slate-500 hover:bg-white/10 hover:text-slate-200">
          <Trash2 size={13} />
        </button>
      </div>

      <div ref={historyRef} className="cc-chat-log scroll-thin -mr-1 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="animate-fadeUp flex justify-end">
              <div className="max-w-[88%] rounded-2xl rounded-br-sm bg-cyanx/15 px-3 py-2 text-[12.5px] leading-snug text-cyan-50">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} className="animate-fadeUp space-y-2">
              <div className="rounded-2xl rounded-bl-sm border border-white/10 bg-white/5 px-3 py-2.5">
                {m.pending ? <MemoryLoader>正在检索相关记忆…</MemoryLoader> : <p className="text-[12.5px] leading-relaxed text-slate-200">{m.text}</p>}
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
          <button key={q} disabled={busy} onClick={() => send(q)} className="chip w-full justify-start rounded-lg px-2.5 py-1.5 text-left text-[11.5px] hover:border-cyanx/50 hover:text-cyanx disabled:opacity-50">
            <CornerDownLeft size={12} className="shrink-0 text-violetx" />{q}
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
