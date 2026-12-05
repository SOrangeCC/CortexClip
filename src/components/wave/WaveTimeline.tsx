import { useMemo, useState } from 'react'
import type { MemoryEvent } from '../../types'
import { useSize } from '../../lib/useSize'
import { useEasedList } from '../../lib/useEased'
import { areaPath, smoothPath, type Pt } from '../../lib/wave'
import { pct, shortTime, timeToSec } from '../../lib/time'
import { C, HIGH_SALIENCE, KIND_LABEL, clamp, eventColor } from '../../lib/theme'

interface Props {
  events: MemoryEvent[]
  selectedId: number | null
  flashId: number | null
  onSelect: (id: number) => void
}

const PAD = { l: 46, r: 28, t: 24, b: 38 }
const GRID = [0, 0.25, 0.5, 0.75, 1]

export function WaveLegend() {
  const item = 'flex items-center gap-1.5 text-[10.5px] text-slate-400'
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className={item}>
        <i className="h-0.5 w-5 rounded bg-cyanx shadow-[0_0_6px_#22D3EE]" />
        记忆强度 memory_strength
      </span>
      <span className={item}>
        <i className="w-5 border-t border-dashed border-slate-400" />
        显著度 salience_score
      </span>
      {[['常规认知', C.cyan], ['高显著异常', C.coral], ['星标巩固', C.violet]].map(([t, c]) => (
        <span key={t} className={item}>
          <i className="h-2 w-2 rounded-full" style={{ background: c, boxShadow: `0 0 8px ${c}` }} />
          {t}
        </span>
      ))}
    </div>
  )
}

export function WaveTimeline({ events, selectedId, flashId, onSelect }: Props) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const [hoverId, setHoverId] = useState<number | null>(null)
  const sorted = useMemo(() => [...events].sort((a, b) => timeToSec(a.time) - timeToSec(b.time)), [events])
  const strengths = useEasedList(sorted.map((e) => e.memory_strength))
  const plotW = Math.max(10, w - PAD.l - PAD.r)
  const plotH = Math.max(10, h - PAD.t - PAD.b)
  const baseY = PAD.t + plotH
  const t0 = sorted.length ? timeToSec(sorted[0].time) : 0
  const t1 = sorted.length ? timeToSec(sorted[sorted.length - 1].time) : 1
  const span = Math.max(1, t1 - t0)
  const xAt = (e: MemoryEvent) => PAD.l + ((timeToSec(e.time) - t0) / span) * plotW
  const yAt = (v: number) => baseY - clamp(v, 0, 1) * plotH

  const strengthPts: Pt[] = sorted.map((e, i) => ({ x: xAt(e), y: yAt(strengths[i] ?? 0) }))
  const salPts: Pt[] = sorted.map((e) => ({ x: xAt(e), y: yAt(e.salience_score) }))
  const hoverIdx = sorted.findIndex((e) => e.event_id === hoverId)
  const hover = hoverIdx >= 0 ? sorted[hoverIdx] : null
  const hoverPt = hoverIdx >= 0 ? strengthPts[hoverIdx] : null

  return (
    <div ref={ref} className="relative h-full w-full select-none">
      {w > 0 && h > 0 && (
        <svg width={w} height={h} className="absolute inset-0 overflow-visible">
          <defs>
            <linearGradient id="waveFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={C.cyan} stopOpacity="0.5" />
              <stop offset="0.6" stopColor={C.cyan} stopOpacity="0.14" />
              <stop offset="1" stopColor={C.cyan} stopOpacity="0" />
            </linearGradient>
            <linearGradient id="waveStroke" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#38BDF8" />
              <stop offset="0.5" stopColor={C.cyan} />
              <stop offset="1" stopColor="#67E8F9" />
            </linearGradient>
            <filter id="waveGlow" x="-10%" y="-30%" width="120%" height="160%">
              <feGaussianBlur stdDeviation="3.2" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="nodeGlow" x="-200%" y="-200%" width="500%" height="500%">
              <feGaussianBlur stdDeviation="4" />
            </filter>
          </defs>
          {GRID.map((g) => (
            <g key={g}>
              <line x1={PAD.l} x2={PAD.l + plotW} y1={yAt(g)} y2={yAt(g)} stroke="#fff" strokeOpacity={g === 0 ? 0.18 : 0.06} strokeDasharray={g === 0 ? undefined : '3 5'} />
              <text x={PAD.l - 10} y={yAt(g) + 3.5} textAnchor="end" className="fill-slate-500 font-mono text-[10px]">
                {Math.round(g * 100)}
              </text>
            </g>
          ))}
          <text x={PAD.l - 10} y={PAD.t - 10} textAnchor="end" className="fill-slate-500 text-[10px]">强度</text>
          {sorted.map((e) => (
            <g key={`tick-${e.event_id}`}>
              <line x1={xAt(e)} x2={xAt(e)} y1={baseY} y2={baseY + 5} stroke="#fff" strokeOpacity="0.25" />
              <text x={xAt(e)} y={baseY + 19} textAnchor="middle" className="fill-slate-500 font-mono text-[10px]">
                {shortTime(e.time)}
              </text>
            </g>
          ))}
          {sorted.length > 1 && (
            <>
              <path d={areaPath(strengthPts, baseY)} fill="url(#waveFill)" />
              <path d={smoothPath(salPts)} fill="none" stroke="#94A3B8" strokeOpacity="0.7" strokeWidth="1.4" strokeDasharray="5 5" />
              <path d={smoothPath(strengthPts)} fill="none" stroke={C.cyan} strokeWidth="6" strokeOpacity="0.2" filter="url(#waveGlow)" />
              <path d={smoothPath(strengthPts)} fill="none" stroke="url(#waveStroke)" strokeWidth="2.4" strokeLinecap="round" />
            </>
          )}
          {hoverPt && <line x1={hoverPt.x} x2={hoverPt.x} y1={hoverPt.y} y2={baseY} stroke="#fff" strokeOpacity="0.2" strokeDasharray="2 4" />}
          {sorted.map((e, i) => {
            const p = strengthPts[i]
            const color = eventColor(e)
            const peak = e.salience_score >= HIGH_SALIENCE || e.is_starred
            const active = e.event_id === selectedId
            const flashing = e.event_id === flashId
            const r = peak ? 6.5 : 4
            return (
              <g key={e.event_id} style={{ cursor: 'pointer' }} onClick={() => onSelect(e.event_id)} onMouseEnter={() => setHoverId(e.event_id)} onMouseLeave={() => setHoverId(null)}>
                <circle cx={p.x} cy={p.y} r={18} fill="transparent" />
                {(peak || active) && <circle cx={p.x} cy={p.y} r={r + 5} fill={color} opacity={0.55} filter="url(#nodeGlow)" />}
                {(active || flashing) && <circle cx={p.x} cy={p.y} r={r + 3} fill="none" stroke={color} strokeWidth="1.5" className={flashing ? 'pulse-ring' : ''} />}
                <circle cx={p.x} cy={p.y} r={r} fill={peak ? color : '#0D1322'} stroke={color} strokeWidth="2" />
                {e.is_starred && (
                  <text x={p.x} y={p.y - 14} textAnchor="middle" className="text-[11px]" fill={C.violet}>⭐</text>
                )}
              </g>
            )
          })}
        </svg>
      )}
      {hover && hoverPt && (
        <div
          className="glass-strong pointer-events-none absolute z-20 w-60 rounded-lg px-3 py-2"
          style={{ left: clamp(hoverPt.x - 120, 4, Math.max(4, w - 244)), top: hoverPt.y > 120 ? hoverPt.y - 108 : hoverPt.y + 16 }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-mono text-cyanx">{hover.time}</span>
            <span className="rounded px-1.5 py-px text-[10px]" style={{ color: eventColor(hover), background: `${eventColor(hover)}22` }}>
              {KIND_LABEL[hover.kind]}
            </span>
          </div>
          <div className="mt-1 text-[11.5px] font-medium text-slate-100">{hover.app}</div>
          <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-400">{hover.summary}</div>
          <div className="mt-1 font-mono text-[10px] text-slate-500">
            强度 {pct(hover.memory_strength)} · 显著度 {pct(hover.salience_score)}
          </div>
        </div>
      )}
      {sorted.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center text-[12px] text-slate-500">时间轴为空，点击右上角「录制」开始采集</div>
      )}
    </div>
  )
}
