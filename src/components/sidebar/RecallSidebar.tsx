import { useEffect, useRef, useState } from 'react'
import { BrainCircuit, Send, Trash2 } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import type { AttentionItem } from '../../lib/attention'
import type { ChatMsg } from '../../state/useRecall'
import { DEMO_PHRASES } from '../../lib/speech'
import { AttentionBars } from './AttentionBars'
import { HitCard } from './HitCard'
import { MicButton } from './MicButton'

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

function Thinking() {
  return (
    <div className="flex items-center gap-2 text-[11.5px] text-cyanx">
      <span className="flex gap-1">
        {[0, 1, 2].map((i) => (
          <i key={i} className="h-1.5 w-1.5 animate-breathe rounded-full bg-cyanx" style={{ animationDelay: `${i * 0.18}s` }} />
        ))}
      </span>
      神经检索中：激活相关突触…
    </div>
  )
}

export function RecallSidebar({ attention, messages, busy, events, onAsk, onClear, onLocate, onNotice }: Props) {
  const [input, setInput] = useState('')
  const endRef = useRef<HTMLDivElement>(null)
  const byId = new Map(events.map((e) => [e.event_id, e]))

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  const send = (text: string) => {
    if (!text.trim() || busy) return
    onAsk(text)
    setInput('')
  }

  return (
    <aside className="glass-strong flex h-full w-[372px] shrink-0 flex-col gap-3 border-l-[0.5px] border-white/15 p-3.5">
      <AttentionBars items={attention} />

      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-slate-100">
          <BrainCircuit size={14} strokeWidth={1.8} className="text-slate-400" />
          模糊语义召回
        </span>
        <button onClick={onClear} title="清空对话" className="rounded p-1 text-slate-500 hover:bg-white/10 hover:text-slate-200">
          <Trash2 size={13} />
        </button>
      </div>

      <div className="scroll-thin -mr-1 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="animate-fadeUp flex justify-end">
              <div className="max-w-[88%] rounded-[18px] rounded-br-md bg-cyanx/80 px-3 py-2 text-[12.5px] leading-snug text-[#06121c]">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} className="animate-fadeUp space-y-2">
              <div className="rounded-[18px] rounded-bl-md bg-white/[0.09] px-3 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,.12)]">
                {m.pending ? <Thinking /> : <p className="text-[12.5px] leading-relaxed text-slate-200">{m.text}</p>}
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
        <div ref={endRef} />
      </div>

      <div className="flex flex-col gap-1.5">
        {DEMO_PHRASES.map((q) => (
          <button key={q} disabled={busy} onClick={() => send(q)} className="chip w-full justify-start rounded-xl px-2.5 py-1.5 text-left text-[11.5px] hover:bg-white/15 disabled:opacity-50">
            {q}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          send(input)
        }}
        className="flex items-center gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="描述想找回的画面或对话…"
          className="h-9 min-w-0 flex-1 rounded-full border-[0.5px] border-white/15 bg-black/25 px-3.5 text-[12.5px] text-slate-100 shadow-[inset_0_1px_2px_rgba(0,0,0,.25)] outline-none placeholder:text-slate-500 focus:border-white/35"
        />
        <MicButton disabled={busy} onText={setInput} onSubmit={send} onNotice={onNotice} />
        <button type="submit" disabled={busy || !input.trim()} aria-label="发送" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-cyanx text-[#06121c] transition-opacity disabled:opacity-40">
          <Send size={15} />
        </button>
      </form>
    </aside>
  )
}
