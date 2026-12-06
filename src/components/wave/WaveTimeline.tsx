import { useId, useMemo, useState, type CSSProperties } from 'react'
import type { MemoryEvent } from '../../types'
import { useSize } from '../../lib/useSize'
import { areaPath, smoothPath, waveTimeTicks, type Pt } from '../../lib/wave'
import { localClock, pct, recordingTime, timeToSec } from '../../lib/time'
import { C, KIND_LABEL, clamp, eventColor } from '../../lib/theme'

interface Props {
  events: MemoryEvent[]
  emptyMessage?: string
  selectedId: number | null
  flashId: number | null
  onSelect: (id: number) => void
}

const PIXELS_PER_SECOND = 24
const MS_PER_PIXEL = 1000 / PIXELS_PER_SECOND
const PEAK_RADIUS = 32
const TICK_MS = 5000

function firstAtOrAfter(samples: { timestamp: number }[], time: number) {
  let low = 0, high = samples.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (samples[mid].timestamp < time) low = mid + 1
    else high = mid
  }
  return low
}

// SVG 内的实心五角星，替代 emoji
function Star({ x, y, size, color }: { x: number; y: number; size: number; color: string }) {
  return (
    <svg x={x} y={y} width={size} height={size} viewBox="0 0 24 24" pointerEvents="none">
      <path d="M12 2.5l2.9 6.1 6.6.9-4.8 4.6 1.2 6.6L12 17.4l-5.9 3.3 1.2-6.6L2.5 9.5l6.6-.9z" fill={color} />
    </svg>
  )
}

export function WaveLegend() {
  const item = 'flex items-center gap-1.5 text-[11px] text-label2'
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {[['常规认知', C.cyan], ['高显著异常', C.coral], ['星标巩固', C.violet]].map(([t, c]) => (
        <span key={t} className={item}>
          <i className="h-2 w-2 rounded-full" style={{ background: c }} />
          {t}
        </span>
      ))}
    </div>
  )
}

export function WaveTimeline({ events, emptyMessage = '暂无记忆切片', selectedId, flashId, onSelect }: Props) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const [hoverId, setHoverId] = useState<number | null>(null)
  // null follows the live edge. A timestamp keeps history still as new samples arrive.
  const [historyStart, setHistoryStart] = useState<number | null>(null)
  const plotId = useId()
  const sorted = useMemo(() => {
    // Older records can supply just the local clock time.
    const dated = events.find(event => event.recorded_at !== undefined)
    const midnight = new Date(dated?.recorded_at ?? Date.now()).setHours(0, 0, 0, 0)
    return events.map(event => ({
      event,
      timestamp: event.recorded_at ?? midnight + timeToSec(event.time) * 1000,
    })).sort((a, b) => a.timestamp - b.timestamp)
  }, [events])
  const left = w < 480 ? 48 : 52
  const right = Math.max(left + 28, w - 11)
  const start = left + 10
  const end = right - 10
  const span = Math.max(1, end - start)
  const firstTime = sorted[0]?.timestamp ?? 0
  const lastTime = sorted[sorted.length - 1]?.timestamp ?? firstTime
  const maxOffset = Math.max(0, Math.ceil((lastTime - firstTime) / MS_PER_PIXEL - span))
  const offset = historyStart === null ? maxOffset : clamp(Math.round((historyStart - firstTime) / MS_PER_PIXEL), 0, maxOffset)
  const windowStart = firstTime + offset * MS_PER_PIXEL
  const windowEnd = windowStart + span * MS_PER_PIXEL
  const xAt = (time: number) => start + (time - windowStart) / MS_PER_PIXEL
  const chartHeight = Math.max(0, h - 24)
  const axisY = Math.max(72, chartHeight - 23)
  const peakBase = axisY * 0.46
  const peakHeight = Math.max(12, peakBase - 11)
  const salienceY = axisY * 0.66
  const speechY = axisY * 0.96
  const overscan = (PEAK_RADIUS + 11) * MS_PER_PIXEL
  const first = firstAtOrAfter(sorted, windowStart - overscan)
  const after = firstAtOrAfter(sorted, windowEnd + overscan + 1)
  const anchors = sorted.slice(first, after).map(({ event, timestamp }, i) => {
    const x = xAt(timestamp)
    const previous = sorted[first + i - 1]
    const next = sorted[first + i + 1]
    const begin = previous ? Math.max(x - PEAK_RADIUS, (xAt(previous.timestamp) + x) / 2) : x - 10
    const finish = next ? Math.min(x + PEAK_RADIUS, (xAt(next.timestamp) + x) / 2) : x + 10
    return { event, x, begin, finish, y: peakBase - peakHeight * clamp(event.memory_strength, 0, 1) }
  })

  // 每个事件占据自己的时间格，只有波峰高度编码实测值（记忆强度）
  const hills: Pt[] = []
  const flanks = [0, 0.24, 0.46, 0.7, 0.88, 1]
  const profile = [0, 0.045, 0.18, 0.33, 0.67, 1]
  for (const { x, y, begin, finish } of anchors) {
    const amplitude = peakBase - y
    for (let j = 0; j < flanks.length; j++) {
      hills.push({ x: begin + flanks[j] * (x - begin), y: peakBase - amplitude * profile[j] })
    }
    for (let j = flanks.length - 2; j >= 0; j--) {
      hills.push({ x: finish - flanks[j] * (finish - x), y: peakBase - amplitude * profile[j] })
    }
  }

  // 显著度与语音密度：按各切片自身数值采样的包络柱，不是音频波形
  const salienceBars: string[] = []
  const speechBars: string[] = []
  let index = 0
  const step = Math.max(2, (right - left) / 345)
  for (let x = left; anchors.length && x <= right; x += step) {
    while (index + 1 < anchors.length && x > anchors[index].finish) index++
    const a = anchors[index]
    if (x < a.begin || x > a.finish) continue
    const half = x < a.x ? a.x - a.begin : a.finish - a.x
    const d = Math.min(1, Math.abs(x - a.x) / Math.max(1, half))
    const envelope = Math.cos((d * Math.PI) / 2) ** 2.4
    const texture = 0.72 + 0.28 * Math.cos((x - a.x) * 0.71)
    const salience = 0.45 + envelope * texture * a.event.salience_score * axisY * 0.115
    salienceBars.push(`M${x.toFixed(1)} ${(salienceY - salience).toFixed(1)}v${(2 * salience).toFixed(1)}`)
    const neighbor = anchors[x < a.x ? Math.max(0, index - 1) : Math.min(anchors.length - 1, index + 1)]
    const blend = clamp(Math.abs(x - a.x) / Math.max(1, Math.abs(neighbor.x - a.x)), 0, 1)
    const speech = a.event.breakdown.speech + (neighbor.event.breakdown.speech - a.event.breakdown.speech) * blend
    if (salienceBars.length % 2 === 1) speechBars.push(`M${x.toFixed(1)} ${speechY.toFixed(1)}v-${(0.6 + speech * axisY * 0.2).toFixed(1)}`)
  }
  const visibleAnchors = anchors.filter(a => a.x >= left && a.x <= right)
  const hover = visibleAnchors.find(a => a.event.event_id === hoverId)
  const spansDays = sorted.length > 0 && new Date(firstTime).toDateString() !== new Date(lastTime).toDateString()
  const timeLabel = (t: number) => spansDays ? recordingTime({ time: '', recorded_at: t }).slice(5) : localClock(t)
  const tickSamples = []
  for (let t = Math.ceil(windowStart / TICK_MS) * TICK_MS; t <= Math.min(lastTime, windowEnd); t += TICK_MS) {
    tickSamples.push({ x: xAt(t) - left, label: timeLabel(t) })
  }
  if (!tickSamples.length && visibleAnchors.length) {
    const { x, event } = visibleAnchors[0]
    tickSamples.push({ x: x - left, label: event.time })
  }
  const ticks = waveTimeTicks(tickSamples, right - left)
  const scrollTo = (pixels: number) => {
    const value = clamp(pixels, 0, maxOffset)
    setHistoryStart(value >= maxOffset ? null : firstTime + value * MS_PER_PIXEL)
    setHoverId(null)
  }

  return (
    <div ref={ref} className="relative h-full w-full select-none">
      {w > 0 && chartHeight > 0 && sorted.length > 0 && (
        <svg id={plotId} width={w} height={chartHeight} className="cc-wave absolute inset-0" aria-label="情景记忆时间轴，选择波峰或波形查看切片">
          <defs>
            <clipPath id={plotId + '-clip'}><rect x={left} width={right - left} height={chartHeight} /></clipPath>
            <linearGradient id="cc-ridge-fill" x1="0" y1="0" x2="0" y2="1">
              <stop stopColor={C.cyan} stopOpacity="0.3" />
              <stop offset="1" stopColor={C.cyan} stopOpacity="0" />
            </linearGradient>
          </defs>
          {[[peakBase, '记忆强度'], [salienceY, '显著度'], [speechY, '语音密度']].map(([y, label]) => (
            <g key={label}>
              <line x1={left} x2={right} y1={y} y2={y} stroke={C.edge} strokeOpacity="0.12" />
              <text x={left - 7} y={Number(y) + 3} textAnchor="end" className="cc-wave-label">{label}</text>
            </g>
          ))}
          <g clipPath={`url(#${plotId}-clip)`}>
            <path d={areaPath(hills, peakBase)} fill="url(#cc-ridge-fill)" />
            <path d={smoothPath(hills)} fill="none" stroke={C.cyan} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <path d={salienceBars.join('')} fill="none" stroke={C.slate} strokeOpacity="0.75" strokeWidth={step * 0.59} strokeLinecap="round" />
            <path d={speechBars.join('')} fill="none" stroke={C.blue} strokeOpacity="0.7" strokeWidth={step * 1.35} />
            {visibleAnchors.map(({ event, x, y, begin, finish }) => {
              const color = eventColor(event)
              const marked = event.event_id === selectedId || event.event_id === flashId
              const active = marked || event.event_id === hoverId
              const peak = active || event.is_starred || event.salience_score >= 0.85
              return (
                <g
                  key={event.event_id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={event.event_id === selectedId}
                  aria-label={`${recordingTime(event)}，${KIND_LABEL[event.kind]}，记忆强度 ${pct(event.memory_strength)}`}
                  className="cc-wave-event"
                  onClick={() => onSelect(event.event_id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelect(event.event_id)
                    }
                  }}
                  onMouseEnter={() => setHoverId(event.event_id)}
                  onMouseLeave={() => setHoverId(null)}
                  onFocus={() => setHoverId(event.event_id)}
                  onBlur={() => setHoverId(null)}
                >
                  <rect x={begin} y="0" width={Math.max(1, finish - begin)} height={axisY + 3} fill="transparent" />
                  {active && <line x1={x} x2={x} y1={y + 4} y2={axisY + 1} stroke={color} strokeOpacity="0.45" strokeDasharray="2 4" />}
                  {marked && <circle cx={x} cy={y} r="8" fill="none" stroke={color} strokeOpacity="0.7" strokeWidth="1.2" className={event.event_id === flashId ? 'pulse-ring' : ''} />}
                  <circle cx={x} cy={y} r={peak ? 5 : 3.5} style={{ fill: peak ? color : 'var(--pop)' }} stroke={peak ? '#fff' : color} strokeWidth={peak ? 1.5 : 1.8} />
                  {event.is_starred && <Star x={x - 5.5} y={y - 19} size={11} color={C.violet} />}
                </g>
              )
            })}
          </g>
          {ticks.map(({ x, textX, label }) => (
            <g key={x} transform={`translate(${left} 0)`} pointerEvents="none">
              <line x1={x} x2={x} y1={axisY} y2={axisY + 4} stroke={C.edge} strokeOpacity="0.25" />
              <text x={textX} y={axisY + 17} textAnchor="middle" className="cc-wave-tick" style={{ fill: 'rgb(var(--label) / 0.6)' }}>{label}</text>
            </g>
          ))}
        </svg>
      )}
      {sorted.length > 0 && w > 0 && <div className="cc-wave-rail" style={{ left, right: w - right }}>
        <input type="range" min={0} max={maxOffset} step={1} value={offset} disabled={maxOffset === 0}
          aria-label="时间轴浏览位置" aria-controls={plotId}
          aria-valuetext={timeLabel(windowStart) + ' 至 ' + timeLabel(Math.min(lastTime, windowEnd))}
          style={{ '--wave-thumb': `${100 * span / (span + maxOffset)}%` } as CSSProperties}
          onChange={e => scrollTo(e.currentTarget.valueAsNumber)}
          onKeyDown={e => {
            const moves: Record<string, number> = { ArrowLeft: -PIXELS_PER_SECOND, ArrowRight: PIXELS_PER_SECOND, PageUp: -span, PageDown: span }
            if (e.key in moves) {
              e.preventDefault()
              scrollTo(offset + moves[e.key])
            }
          }} />
      </div>}
      {hover && (
        <div
          className="glass-strong pointer-events-none absolute z-20 w-60 max-w-full rounded-[14px] px-3 py-2.5"
          style={{ left: clamp(hover.x - 120, 0, Math.max(0, w - 240)), top: clamp(hover.y + 14, 0, Math.max(0, h - 104)) }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="tabular-nums text-label2">{recordingTime(hover.event)}</span>
            <span className="rounded-full px-2 py-px text-[10.5px]" style={{ color: eventColor(hover.event), background: `${eventColor(hover.event)}26` }}>
              {KIND_LABEL[hover.event.kind]}
            </span>
          </div>
          <div className="mt-1 truncate text-[12px] font-semibold text-label">{hover.event.window_title}</div>
          <div className="mt-1 flex flex-wrap gap-x-2 text-[10.5px] tabular-nums text-label2">
            <span>记忆强度 {pct(hover.event.memory_strength)}</span>
            <span>显著度 {pct(hover.event.salience_score)}</span>
            <span>语音密度 {pct(hover.event.breakdown.speech)}</span>
          </div>
        </div>
      )}
      {sorted.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center text-[12px] text-label2">{emptyMessage}</div>
      )}
    </div>
  )
}
