import { useState } from 'react'
import { ArrowRight, BedDouble, CheckSquare, Copy, Loader2, Square, X } from 'lucide-react'
import type { ConsolidateResult } from '../../types'
import { consolidationMarkdown } from '../../lib/consolidate'
import { useEasedNumber } from '../../lib/useEased'
import { C } from '../../lib/theme'

interface Props {
  open: boolean
  busy: boolean
  data: ConsolidateResult | null
  onClose: () => void
  onJump: (id: number) => void
  onNotify: (msg: string) => void
}

function Metric({ label, value, unit, color, fmt }: { label: string; value: number; unit: string; color: string; fmt?: (n: number) => string }) {
  const v = useEasedNumber(value, 1100)
  return (
    <div className="rounded-[16px] bg-fill p-4 text-center">
      <div className="text-[12px] text-label2">{label}</div>
      <div className="mt-1.5 text-[32px] font-semibold leading-none tabular-nums tracking-tight" style={{ color }}>
        {fmt ? fmt(v) : Math.round(v)}
        <span className="ml-1 text-[13px] font-medium opacity-80">{unit}</span>
      </div>
    </div>
  )
}

export function ConsolidateModal({ open, busy, data, onClose, onJump, onNotify }: Props) {
  const [done, setDone] = useState<Set<string>>(new Set())
  if (!open) return null

  const toggle = (id: string) =>
    setDone((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  const copy = async () => {
    if (!data) return
    const text = consolidationMarkdown(data, done)
    try {
      await navigator.clipboard.writeText(text)
      onNotify('Markdown 已复制到剪贴板，可直接粘贴到笔记或周报')
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
      onNotify('Markdown 已复制到剪贴板')
    }
  }

  const stats = data?.compression_stats

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-6 backdrop-blur-md" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="glass-strong animate-fadeUp relative flex max-h-full w-full max-w-[880px] flex-col overflow-hidden rounded-[28px]">
        <div className="flex items-center justify-between border-b-[0.5px] border-sep px-5 py-3.5">
          <div className="flex items-center gap-2 text-[15px] font-semibold text-label">
            <BedDouble size={17} strokeWidth={1.8} className="text-label2" />
            模拟睡眠巩固 · 海马体回放与记忆提炼
          </div>
          <button onClick={onClose} aria-label="关闭" className="flex h-6 w-6 items-center justify-center rounded-full bg-fill text-label2 transition-colors hover:bg-fillstrong hover:text-label">
            <X size={13} />
          </button>
        </div>

        {busy || !data || !stats ? (
          <div className="flex flex-col items-center gap-3 py-24 text-[13px] text-label2">
            <Loader2 size={28} className="animate-spin text-violetx" />
            正在回放今日 360 帧原始采集，提炼高价值情景记忆…
          </div>
        ) : (
          <div className="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
            <div className="grid grid-cols-3 items-center gap-3">
              <Metric label="原始采集" value={stats.raw_frames} unit="帧" color={C.slate} />
              <Metric label="提炼长期记忆" value={stats.memories} unit="条" color={C.violet} />
              <Metric label="冗余压缩率" value={stats.ratio} unit="%" color={C.emerald} fmt={(n) => n.toFixed(1)} />
            </div>

            <section>
              <div className="label-dim mb-2">因果回顾日志 · 点击时间锚点回到对应时刻</div>
              <ol className="relative space-y-3 border-l border-sep pl-5">
                {data.storyline.map((s) => (
                  <li key={s.event_id} className="relative">
                    <i className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-accent" />
                    <button onClick={() => onJump(s.event_id)} className="group block w-full text-left">
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-accent/20 px-2 py-px text-[11.5px] tabular-nums text-accent group-hover:bg-accent/35">{s.time}</span>
                        <span className="text-[13px] font-semibold text-label">{s.title}</span>
                        <ArrowRight size={12} className="text-label3 transition-colors group-hover:text-accent" />
                      </div>
                      <p className="mt-0.5 text-[12px] leading-snug text-label2">{s.detail}</p>
                    </button>
                  </li>
                ))}
              </ol>
            </section>

            <section>
              <div className="label-dim mb-2">自动提取的待办事项（Action Items）</div>
              <div className="space-y-1.5">
                {data.todos.map((t) => {
                  const on = done.has(t.id)
                  return (
                    <button key={t.id} onClick={() => toggle(t.id)} className="flex w-full items-start gap-2.5 rounded-[12px] bg-fill px-3 py-2.5 text-left transition-colors hover:bg-fillstrong">
                      {on ? <CheckSquare size={15} className="mt-px shrink-0 text-accent" /> : <Square size={15} className="mt-px shrink-0 text-label2" />}
                      <span className={`text-[12.5px] leading-snug ${on ? 'text-label2 line-through' : 'text-label'}`}>{t.text}</span>
                    </button>
                  )
                })}
              </div>
            </section>
          </div>
        )}
        {!busy && data && stats && (
          <div className="flex justify-end gap-2 border-t-[0.5px] border-sep px-5 py-3">
            <button onClick={onClose} className="btn">关闭</button>
            <button onClick={copy} className="btn btn-primary">
              <Copy size={13} />
              一键复制 Markdown
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
