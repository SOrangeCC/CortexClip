import { useEffect, useRef, useState } from 'react'
import { ChevronDown, CornerDownLeft, Trash2 } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import type { AttentionItem } from '../../lib/attention'
import type { ChatMsg } from '../../state/useRecall'
import { DEMO_PHRASES } from '../../lib/speech'
import { CortexLogo, type MascotMood } from '../CortexLogo'
import { AttentionBars } from './AttentionBars'
import { HitCard } from './HitCard'
import { MicButton } from './MicButton'
import { RecallInput } from './RecallInput'
import { WorkspaceSkeleton } from '../WorkspaceSkeleton'
import './recall-layout.css'

interface Props {
  chatOnly?: boolean
  initialQuery?: string
  attention: AttentionItem[]
  messages: ChatMsg[]
  busy: boolean
  events: MemoryEvent[]
  onAsk: (q: string) => void
  onClear: () => void
  onLocate: (id: number) => void
  onNotice: (msg: string) => void
}

export function RecallSidebar({ chatOnly = false, initialQuery = '', attention, messages, busy, events, onAsk, onClear, onLocate, onNotice }: Props) {
  const [input, setInput] = useState(initialQuery)
  const [justAnswered, setJustAnswered] = useState(false)
  const prevCountRef = useRef(messages.length)
  const historyRef = useRef<HTMLDivElement>(null)
  const byId = new Map(events.map(e => [e.event_id, e]))

  useEffect(() => {
    const history = historyRef.current
    if (history) history.scrollTop = history.scrollHeight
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
    <aside className={chatOnly ? 'recall-conversation' : 'cc-recall-pane bar recall-conversation'} aria-label="召回对话">
      {!chatOnly && <AttentionBars items={attention}/>}
      <div ref={historyRef} className="recall-history scroll-thin" role="log" aria-label="对话记录">
        {messages.map(m => m.role === 'user' ? (
          <div key={m.id} className="recall-user"><p>{m.text}</p></div>
        ) : (
          <div key={m.id} className="recall-reply">
            {m.pending ? <WorkspaceSkeleton label="正在检索相关记忆"/> : <p>{m.text}</p>}
            {m.hits && m.hits.length > 0 && <details className="recall-hits" open>
              <summary>相关记忆 · {m.hits.length}<ChevronDown size={15}/></summary>
              <div>{m.hits.map(h => <HitCard key={h.event_id} hit={h} event={byId.get(h.event_id)} onLocate={onLocate}/>)}</div>
            </details>}
          </div>
        ))}
      </div>
      <div className="recall-actions">
        <CortexLogo size={26} mood={assistantMood} className="shrink-0" />
        <details className="recall-prompts">
          <summary>试试这些问题<ChevronDown size={15}/></summary>
          <div>{DEMO_PHRASES.map(q => <button key={q} type="button" disabled={busy} onClick={() => send(q)}>
            <CornerDownLeft size={14}/>{q}
          </button>)}</div>
        </details>
        <button className="recall-clear" type="button" onClick={onClear} disabled={messages.length <= 1} title="清空对话" aria-label="清空对话">
          <Trash2 size={16}/>
        </button>
      </div>
      <form onSubmit={e => { e.preventDefault(); send(input) }} className="cc-composer recall-composer">
        <RecallInput value={input} onChange={setInput} busy={busy}/>
        <MicButton disabled={busy} onText={setInput} onSubmit={send} onNotice={onNotice}/>
      </form>
    </aside>
  )
}
