import { useState } from 'react'
import { ArrowRight, BedDouble, CheckSquare, Copy, Loader2, Square, X } from 'lucide-react'
import type { ConsolidateResult } from '../../types'
import { consolidationMarkdown } from '../../lib/consolidate'
import { useEasedNumber } from '../../lib/useEased'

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
    <div className="rounded-xl border bg-black/25 p-4 text-center" style={{ borderColor: `${color}55`, boxShadow: `0 0 24px ${color}22` }}>
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className="mt-1 font-mono text-[30px] font-bold leading-none" style={{ color, textShadow: `0 0 18px ${color}88` }}>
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
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="glass-strong animate-fadeUp relative flex max-h-full w-full max-w-[880px] flex-col overflow-hidden rounded-2xl border border-violetx/30 shadow-[0_0_60px_rgba(167,139,250,.25)]">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3.5">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-slate-100">
            <BedDouble size={17} className="text-violetx" />
            模拟睡眠巩固 · 海马体回放与记忆提炼
          </div>
          <button onClick={onClose} aria-label="关闭" className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white">
            <X size={16} />
          </button>
        </div>

        {busy || !data || !stats ? (
          <div className="flex flex-col items-center gap-3 py-24 text-[13px] text-slate-300">
            <Loader2 size={28} className="animate-spin text-violetx" />
            正在回放今日 360 帧原始采集，提炼高价值情景记忆…
          </div>
        ) : (
          <div className="scroll-thin space-y-5 overflow-y-auto p-5">
            <div className="grid grid-cols-3 items-center gap-3">
              <Metric label="原始采集" value={stats.raw_frames} unit="帧" color="#94A3B8" />
              <Metric label="提炼长期记忆" value={stats.memories} unit="条" color="#A78BFA" />
              <Metric label="冗余压缩率" value={stats.ratio} unit="%" color="#10B981" fmt={(n) => n.toFixed(1)} />
            </div>

            <section>
              <div className="label-dim mb-2">因果回顾日志 · 点击时间锚点回到对应时刻</div>
              <ol className="relative space-y-3 border-l border-violetx/30 pl-5">
                {data.storyline.map((s) => (
                  <li key={s.event_id} className="relative">
                    <i className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-violetx shadow-[0_0_8px_#A78BFA]" />
                    <button onClick={() => onJump(s.event_id)} className="group block w-full text-left">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-cyanx/10 px-1.5 py-px font-mono text-[11px] text-cyanx group-hover:bg-cyanx/25">{s.time}</span>
                        <span className="text-[12.5px] font-semibold text-slate-100">{s.title}</span>
                        <ArrowRight size={12} className="text-slate-600 transition-colors group-hover:text-cyanx" />
                      </div>
                      <p className="mt-0.5 text-[11.5px] leading-snug text-slate-400">{s.detail}</p>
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
                    <button key={t.id} onClick={() => toggle(t.id)} className="flex w-full items-start gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-left hover:border-emeraldx/40">
                      {on ? <CheckSquare size={15} className="mt-px shrink-0 text-emeraldx" /> : <Square size={15} className="mt-px shrink-0 text-slate-500" />}
                      <span className={`text-[12px] leading-snug ${on ? 'text-slate-500 line-through' : 'text-slate-200'}`}>{t.text}</span>
                    </button>
                  )
                })}
              </div>
            </section>

            <div className="flex justify-end gap-2 pt-1">
              <button onClick={onClose} className="btn">关闭</button>
              <button onClick={copy} className="btn border-violetx/50 bg-violetx/15 text-violetx hover:bg-violetx/25">
                <Copy size={13} />
                一键复制 Markdown
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
