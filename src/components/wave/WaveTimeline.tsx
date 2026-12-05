import { useMemo, useState } from 'react'
import type { MemoryEvent } from '../../types'
import { useSize } from '../../lib/useSize'
import { useEasedList } from '../../lib/useEased'
import { areaPath, smoothPath, type Pt } from '../../lib/wave'
import { pct, shortTime, timeToSec } from '../../lib/time'
import { HIGH_SALIENCE, KIND_LABEL, clamp } from '../../lib/theme'

interface Props {
  events: MemoryEvent[]
  selectedId: number | null
  flashId: number | null
  onSelect: (id: number) => void
}

const COLORS = { normal: '#79adff', peak: '#c19afe', star: '#f1d99e' }

function nodeColor(event: MemoryEvent) {
  if (event.is_starred) return COLORS.star
  return event.salience_score >= HIGH_SALIENCE ? COLORS.peak : COLORS.normal
}

export function WaveLegend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10.5px] text-slate-400">
      {[[COLORS.normal, '常规认知'], [COLORS.peak, '高显著异常'], [COLORS.star, '星标巩固']].map(([color, label]) => (
        <span key={label} className="flex items-center gap-1.5">
          <i className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />{label}
        </span>
      ))}
    </div>
  )
}

export function WaveTimeline({ events, selectedId, flashId, onSelect }: Props) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const [hoverId, setHoverId] = useState<number | null>(null)
  const sorted = useMemo(() => [...events].sort((a, b) => timeToSec(a.time) - timeToSec(b.time)), [events])
  const strengths = useEasedList(sorted.map(e => e.memory_strength))
  const left = w < 480 ? 48 : 52
  const right = Math.max(left + 28, w - 11)
  const start = left + 10, end = right - 10
  const span = Math.max(1, end - start)
  const firstTime = sorted.length ? timeToSec(sorted[0].time) : 0
  const timeRange = sorted.length ? timeToSec(sorted[sorted.length - 1].time) - firstTime : 0
  const axisY = Math.max(72, h - 23)
  const peakBase = axisY * .46
  const peakHeight = Math.max(12, peakBase - 11)
  const salienceY = axisY * .66
  const speechY = axisY * .96
  const xs = sorted.map(e => timeRange ? start + (timeToSec(e.time) - firstTime) / timeRange * span : (start + end) / 2)
  const anchors = sorted.map((event, i) => {
    const x = xs[i]
    const begin = i ? (xs[i - 1] + x) / 2 : left
    const finish = i + 1 < xs.length ? (x + xs[i + 1]) / 2 : right
    return { event, x, begin, finish, y: peakBase - peakHeight * clamp(strengths[i] ?? event.memory_strength, 0, 1) }
  })

  // Each lobe occupies its event's time cell. Only the peak encodes a measured value.
  const hills: Pt[] = []
  const flanks = [0, .24, .46, .70, .88, 1]
  const profile = [0, .045, .18, .33, .67, 1]
  for (const { x, y, begin, finish } of anchors) {
    const amplitude = peakBase - y
    for (let j = hills.length ? 1 : 0; j < flanks.length; j++) {
      hills.push({ x: begin + flanks[j] * (x - begin), y: peakBase - amplitude * profile[j] })
    }
    for (let j = flanks.length - 2; j >= 0; j--) {
      hills.push({ x: finish - flanks[j] * (finish - x), y: peakBase - amplitude * profile[j] })
    }
  }

  // Sample visual envelopes, not audio. Speech density comes from the slice's own breakdown.
  const salienceBars: string[] = [], speechBars: string[] = []
  let index = 0
  const step = Math.max(2, (right - left) / 345)
  for (let x = left; anchors.length && x <= right; x += step) {
    while (index + 1 < anchors.length && x > anchors[index].finish) index++
    const a = anchors[index]
    const half = x < a.x ? a.x - a.begin : a.finish - a.x
    const d = Math.min(1, Math.abs(x - a.x) / Math.max(1, half))
    const envelope = Math.cos(d * Math.PI / 2) ** 2.4
    const texture = .72 + .28 * Math.cos((x - a.x) * .71)
    const salience = .45 + envelope * texture * a.event.salience_score * axisY * .115
    salienceBars.push(`M${x.toFixed(1)} ${(salienceY - salience).toFixed(1)}v${(2 * salience).toFixed(1)}`)
    // The wider, upright bars interpolate the speech-density scores of adjacent slices.
    const neighbor = anchors[x < a.x ? Math.max(0, index - 1) : Math.min(anchors.length - 1, index + 1)]
    const blend = clamp(Math.abs(x - a.x) / Math.max(1, Math.abs(neighbor.x - a.x)), 0, 1)
    const speech = a.event.breakdown.speech + (neighbor.event.breakdown.speech - a.event.breakdown.speech) * blend
    if (salienceBars.length % 2 === 1) speechBars.push(`M${x.toFixed(1)} ${speechY.toFixed(1)}v-${(.6 + speech * axisY * .20).toFixed(1)}`)
  }
  const hover = anchors.find(a => a.event.event_id === hoverId)
  const tickStep = Math.max(1, Math.ceil(sorted.length * 45 / span))

  return (
    <div ref={ref} className="relative h-full w-full select-none">
      {w > 0 && h > 0 && anchors.length > 0 && (
        <svg width={w} height={h} className="cc-wave absolute inset-0" aria-label="情景记忆时间轴，选择波峰或波形查看切片">
          <defs>
            <linearGradient id="cc-spectrum" gradientUnits="userSpaceOnUse" x1={left} x2={right} y1="0" y2="0">
              <stop stopColor="#49b8ff" /><stop offset=".28" stopColor="#679aff" />
              <stop offset=".52" stopColor="#ac87ff" /><stop offset=".72" stopColor="#c095f9" /><stop offset="1" stopColor="#699dff" />
            </linearGradient>
            <linearGradient id="cc-ridge-shade" x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="white" stopOpacity=".87" /><stop offset=".7" stopColor="white" stopOpacity=".42" /><stop offset="1" stopColor="white" stopOpacity=".16" />
            </linearGradient>
            <mask id="cc-ridge-mask"><rect x={left} y="0" width={right-left} height={peakBase} fill="url(#cc-ridge-shade)" /></mask>
          </defs>
          {[[peakBase, '记忆强度'], [salienceY, '显著度'], [speechY, '语音密度']].map(([y, label]) => (
            <g key={label}><line x1={left} x2={right} y1={y} y2={y} stroke="#8396cb" strokeOpacity=".17" />
              <text x={left-7} y={Number(y)+3} textAnchor="end" className="cc-wave-label">{label}</text></g>
          ))}
          <path d={areaPath(hills, peakBase)} fill="url(#cc-spectrum)" mask="url(#cc-ridge-mask)" />
          <path d={smoothPath(hills)} fill="none" stroke="url(#cc-spectrum)" strokeWidth="1.7" />
          <path d={salienceBars.join('')} fill="none" stroke="url(#cc-spectrum)" strokeWidth={step*.59} strokeLinecap="round" />
          <path d={speechBars.join('')} className="cc-wave-sheen" fill="none" stroke="url(#cc-spectrum)" strokeWidth={step*1.35} />
          {anchors.map(({ event, x, y, begin, finish }, i) => {
            const color = nodeColor(event)
            const marked = event.event_id === selectedId || event.event_id === flashId
            const active = marked || event.event_id === hoverId
            return (
              <g key={event.event_id} role="button" tabIndex={0} aria-pressed={event.event_id === selectedId}
                aria-label={`${event.time}，${KIND_LABEL[event.kind]}，记忆强度 ${pct(event.memory_strength)}`}
                className="cc-wave-event" onClick={() => onSelect(event.event_id)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(event.event_id) } }}
                onMouseEnter={() => setHoverId(event.event_id)} onMouseLeave={() => setHoverId(null)}
                onFocus={() => setHoverId(event.event_id)} onBlur={() => setHoverId(null)}>
                <rect x={begin} y="0" width={Math.max(1, finish-begin)} height={axisY+3} fill="transparent" />
                {active && <line x1={x} x2={x} y1={y+4} y2={axisY+1} stroke={color} strokeOpacity=".45" strokeDasharray="2 4" />}
                {marked && <circle className="cc-wave-halo" cx={x} cy={y} r="7" stroke={color} fill="none" />}
                <circle cx={x} cy={y} r={active ? 3.5 : 2.3} fill={active || event.is_starred ? color : '#18213b'} stroke={color} strokeWidth="1.3" />
                {event.is_starred && <text x={x} y={y-5} textAnchor="middle" fontSize="9" fill={COLORS.star}>★</text>}
                <line x1={x} x2={x} y1={axisY} y2={axisY+3} stroke="#637195" />
                {i % tickStep === 0 && <text x={x} y={axisY+16} textAnchor="middle" className="cc-wave-tick" fill={active ? '#d6d6fc' : '#8592aa'}>{shortTime(event.time)}</text>}
              </g>
            )
          })}
        </svg>
      )}
      {hover && (
        <div className="glass-strong pointer-events-none absolute z-20 w-60 max-w-full rounded-lg px-3 py-2"
          style={{ left: clamp(hover.x - 120, 0, Math.max(0, w - 240)), top: clamp(hover.y + 12, 0, Math.max(0, h - 96)) }}>
          <div className="flex items-center justify-between text-[11px]"><span className="font-mono text-blue-300">{hover.event.time}</span><span style={{ color: nodeColor(hover.event) }}>{KIND_LABEL[hover.event.kind]}</span></div>
          <div className="mt-1 truncate text-[12px] font-medium text-slate-100">{hover.event.window_title}</div>
          <div className="mt-1 flex flex-wrap gap-x-2 text-[10.5px] text-slate-400">
            <span>记忆强度 {pct(hover.event.memory_strength)}</span><span>显著度 {pct(hover.event.salience_score)}</span><span>语音密度 {pct(hover.event.breakdown.speech)}</span>
          </div>
        </div>
      )}
      {sorted.length === 0 && <div className="absolute inset-0 flex items-center justify-center text-[12px] text-slate-500">时间轴为空，点击「开始录制」添加记忆</div>}
    </div>
  )
}
