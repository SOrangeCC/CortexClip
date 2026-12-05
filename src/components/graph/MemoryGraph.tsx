import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react'
import type { GraphData, MemoryEvent } from '../../types'
import { api, type MemoryContext } from '../../api/client'
import { useSize } from '../../lib/useSize'
import { clamp } from '../../lib/theme'
import { AnchoredGraphCard } from './AnchoredGraphCard'
import { RotationButton, useAtlasMotion, useAtlasTween } from './atlasMotion'
import { CHART_SIZE, useForceLayout } from './useForceLayout'
import { skyTexture } from './starfield'
import { useAtlasFullscreen } from './AtlasFullscreen'
import { OrbitAtlas } from './OrbitAtlas'
import { placeStarLabels, STAR_LABEL_FONT } from './starLabels'
import { SolidStar } from './SolidStar'

interface Props {
  events: MemoryEvent[]
  context: MemoryContext
  selectedId: number | null
  onSelect: (id: number | null) => void
  onJump: (id: number) => void
}

interface View { k: number; tx: number; ty: number }
interface Drag { nodeId: number | null; pointerId: number; x: number; y: number; view: View; moved: boolean }
const INITIAL: View = { k: 1, tx: 0, ty: 0 }
const half = CHART_SIZE / 2

function zoomAt(view: View, factor: number, x: number, y: number): View {
  const k = clamp(view.k * factor, .5, 2.6)
  return { k, tx: x - (x - view.tx) * k / view.k, ty: y - (y - view.ty) * k / view.k }
}

export function MemoryGraph({ events, context, selectedId, onSelect, onJump }: Props) {
  const { panelRef, expanded, toggleFullscreen } = useAtlasFullscreen()
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const svgRef = useRef<SVGSVGElement>(null)
  const [graph, setGraph] = useState<GraphData>({ nodes: [], edges: [] })
  const [view, setView] = useState<View>(INITIAL)
  const [angle, setAngle] = useState(0)
  const [autoRotate, setAutoRotate] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const beforeFocus = useRef<View | null>(null)
  const focused = useRef<number | null>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const { run, cancel } = useAtlasTween()
  const [hoverId, setHoverId] = useState<number | null>(null)
  const [edgeHint, setEdgeHint] = useState('')
  const [sky, setSky] = useState('')
  const gesture = useRef<Drag | null>(null)
  const uid = 'cc-sky-' + useId().replace(/:/g, '')
  const idKey = events.map(e => e.event_id).join(',')
  const byId = useMemo(() => new Map(events.map(e => [e.event_id, e])), [events])
  const { nodes, drag, release, wake } = useForceLayout(graph.nodes, graph.edges, !expanded)
  const { interrupt } = useAtlasMotion(autoRotate && !expanded && selectedId === null && hoverId === null && Boolean(w && h), dt => {
    if (!gesture.current) setAngle(previous => (previous + dt * .060) % (Math.PI * 2))
  })
  const toggleRotation = () => setAutoRotate(previous => !previous)
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setAutoRotate(!preference.matches)
    preference.addEventListener('change', change)
    return () => preference.removeEventListener('change', change)
  }, [])
  const selected = selectedId !== null ? byId.get(selectedId) : undefined
  const focusId = hoverId ?? selected?.event_id
  const neighbors = new Set<number>()
  graph.edges.forEach(e => {
    if (e.source === focusId) neighbors.add(e.target)
    if (e.target === focusId) neighbors.add(e.source)
  })

  useEffect(() => {
    let alive = true
    void api.graph(context).then(g => { if (alive) setGraph(g) })
    return () => { alive = false }
  }, [context, idKey])
  useEffect(() => {
    const timer = window.setTimeout(() => setSky(skyTexture()), 0)
    return () => window.clearTimeout(timer)
  }, [])

  const radius = Math.max(1, Math.min(w - 18, h - 12) / 2)
  const cx = w / 2, cy = h / 2
  const scale = radius / half
  const chartScale = scale * view.k
  const offsetX = cx - radius + view.tx * scale
  const offsetY = cy - radius + view.ty * scale
  const cos = Math.cos(angle), sin = Math.sin(angle)
  // Rotate the map around its own centre; pan and zoom remain in screen axes.
  function chartPoint(n: { x: number; y: number }) {
    const dx = n.x - half, dy = n.y - half
    return { x: half + cos * dx - sin * dy, y: half + sin * dx + cos * dy }
  }
  const displayed = new Map(nodes.map(n => [n.id, chartPoint(n)]))
  const anchorNode = selected && displayed.get(selected.event_id)
  const selectedIdInChart = anchorNode && selected ? selected.event_id : null
  const focusX = anchorNode?.x
  const focusY = anchorNode?.y
  const anchor = anchorNode && { x: offsetX + anchorNode.x * chartScale, y: offsetY + anchorNode.y * chartScale }
  const animateView = useCallback((target: View) => {
    const from = viewRef.current
    run(t => setView({
      k: from.k + (target.k - from.k) * t,
      tx: from.tx + (target.tx - from.tx) * t,
      ty: from.ty + (target.ty - from.ty) * t,
    }))
  }, [run])
  // Follow selection from either view. The graph's force layout can continue to
  // settle while the card tracks the current projected position every frame.
  useEffect(() => {
    if (expanded || !w || !h) return
    const id = selectedIdInChart
    if (focused.current === id) return
    if (id === null) {
      if (beforeFocus.current) animateView(beforeFocus.current)
      beforeFocus.current = null
    } else {
      if (focusX === undefined || focusY === undefined) return
      const current = viewRef.current
      beforeFocus.current ??= current
      const k = Math.min(2.6, Math.max(1.7, beforeFocus.current.k * 1.45))
      const x = half + (w >= 620 ? -.31 * half : 0)
      const y = half + (w >= 620 ? -.03 : -.4) * half
      animateView({ k, tx: x - focusX * k, ty: y - focusY * k })
    }
    focused.current = id
    interrupt()
  }, [selectedIdInChart, expanded, w, h, focusX, focusY, animateView, interrupt])
  function zoom(factor: number, x=half, y=half) {
    interrupt(); cancel()
    setView(current => zoomAt(current, factor, x, y))
  }
  function reset() {
    cancel(); interrupt()
    beforeFocus.current = null; focused.current = null
    onSelect(null); setHoverId(null); setEdgeHint(''); setAngle(0); setView(INITIAL); wake(.35)
  }
  const labelSize = w < 600 ? 10.5 : 11.5
  const labels = placeStarLabels(nodes.flatMap(n => {
    const event = byId.get(n.id)
    if (!event) return []
    const priority = n.id === selectedId ? 4 : n.id === hoverId ? 3 : event.is_starred ? 2 :
      w > 520 && event.salience_score >= .85 ? 1 + event.salience_score : 0
    const p = displayed.get(n.id)!
    return [{ id: n.id, text: n.label, priority, x: offsetX + p.x * chartScale, y: offsetY + p.y * chartScale,
      radius: Math.max(6, (1.9 + event.memory_strength * 2.4) * chartScale * 2.9) }]
  }), labelSize, { left: cx-radius, top: cy-radius, right: cx+radius, bottom: cy+radius,
    disc: { x: cx, y: cy, radius: radius-3 } })
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const wheel = (e: WheelEvent) => {
      const rect = svg.getBoundingClientRect()
      const dx = e.clientX - rect.left - cx, dy = e.clientY - rect.top - cy
      if (Math.hypot(dx, dy) > radius) return
      e.preventDefault()
      interrupt(); cancel()
      setView(v => zoomAt(v, e.deltaY < 0 ? 1.1 : 1 / 1.1, half + dx / scale, half + dy / scale))
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => svg.removeEventListener('wheel', wheel)
  }, [radius, cx, cy, scale, interrupt, cancel])

  function start(e: React.PointerEvent<SVGElement>, nodeId: number | null) {
    if (e.button !== 0 || gesture.current) return
    interrupt(); cancel()
    e.stopPropagation()
    svgRef.current?.setPointerCapture(e.pointerId)
    gesture.current = { nodeId, pointerId: e.pointerId, x: e.clientX, y: e.clientY, view, moved: false }
  }
  function move(e: React.PointerEvent<SVGSVGElement>) {
    const d = gesture.current
    if (!d || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    d.moved = true
    setEdgeHint('')
    if (d.nodeId !== null) {
      const rect = e.currentTarget.getBoundingClientRect()
      const x = half + (e.clientX - rect.left - cx) / scale
      const y = half + (e.clientY - rect.top - cy) / scale
      const dx = (x-view.tx)/view.k-half, dy = (y-view.ty)/view.k-half
      drag(d.nodeId, half+cos*dx+sin*dy, half-sin*dx+cos*dy)
    } else {
      setView({ ...d.view, tx: d.view.tx + dx / scale, ty: d.view.ty + dy / scale })
    }
  }
  function end(e: React.PointerEvent<SVGSVGElement>, cancelled = false) {
    const d = gesture.current
    if (!d || d.pointerId !== e.pointerId) return
    gesture.current = null
    interrupt()
    if (d.nodeId !== null) release(d.nodeId)
    if (!d.moved && !cancelled) onSelect(d.nodeId)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }

  const preview = (
    <>
      <header className="cc-sky-header">
        <div><h2>情景联想星图</h2><p>{nodes.length} 个记忆星点 · {graph.edges.length} 条关联</p></div>
        <div className="cc-sky-controls" role="group" aria-label="星图视角">
          <RotationButton enabled={autoRotate} onToggle={toggleRotation} />
          <button type="button" title="缩小" aria-label="缩小" disabled={view.k <= .5} onClick={() => zoom(1 / 1.2)}><Minus size={14} /></button>
          <button type="button" title="复位" aria-label="复位" onClick={reset}><RotateCcw size={13} /></button>
          <button type="button" title="放大" aria-label="放大" disabled={view.k >= 2.6} onClick={() => zoom(1.2)}><Plus size={14} /></button>
          <button type="button" className="cc-sky-expand" onClick={toggleFullscreen} aria-label="全屏探索" title="全屏探索" aria-haspopup="dialog"><Maximize2 size={14} /><span>全屏探索</span></button>
        </div>
      </header>
      <div ref={ref} className="cc-sky-viewport">
        <svg ref={svgRef} width="100%" height="100%" aria-label="圆形情景星图，选择记忆星点查看切片" onPointerMove={move}
          onPointerUp={end} onPointerCancel={e => end(e, true)} onLostPointerCapture={e => end(e, true)}>
          <defs>
            <clipPath id={uid + '-disc'}><circle cx={cx} cy={cy} r={radius} /></clipPath>
            <pattern id={uid + '-field'} patternUnits="userSpaceOnUse" width={CHART_SIZE} height={CHART_SIZE}
              patternTransform={`rotate(${angle*180/Math.PI} ${half} ${half})`}>
              {sky && <image href={sky} width={CHART_SIZE} height={CHART_SIZE} />}
            </pattern>
            <radialGradient id={uid + '-light'}>
              <stop stopColor="#fff6ce" stopOpacity=".99" /><stop offset=".15" stopColor="#ffdf98" stopOpacity=".8" />
              <stop offset=".42" stopColor="#f8cc76" stopOpacity=".24" /><stop offset="1" stopColor="#f1c062" stopOpacity="0" />
            </radialGradient>
          </defs>
          <g clipPath={`url(#${uid}-disc)`} onPointerDown={e => start(e, null)}>
            <circle cx={cx} cy={cy} r={radius} fill="#0b121f" />
            <g transform={`translate(${cx-radius} ${cy-radius}) scale(${scale})`}>
              <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
                <rect x={(-view.tx)/view.k} y={(-view.ty)/view.k} width={CHART_SIZE/view.k} height={CHART_SIZE/view.k}
                  fill={`url(#${uid}-field)`} pointerEvents="none" />
              </g>
            </g>
            <g stroke="#ddd3ad" strokeOpacity=".23" strokeWidth=".7" pointerEvents="none">
              <path d={`M${cx-radius},${cy}h${2*radius}M${cx},${cy-radius}v${2*radius}`} />
              <circle cx={cx} cy={cy} r={radius*.67} fill="none" strokeOpacity=".12" strokeDasharray="1 6" />
            </g>
            <g transform={`translate(${cx-radius} ${cy-radius}) scale(${scale})`}>
              <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
                {graph.edges.map(edge => {
                  const a = displayed.get(edge.source), b = displayed.get(edge.target)
                  if (!a || !b || !byId.has(edge.source) || !byId.has(edge.target)) return null
                  const hot = edge.source === focusId || edge.target === focusId
                  const shared = edge.kind === 'keyword'
                  return (
                    <g key={`${edge.source}-${edge.target}-${edge.kind}`}>
                      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={shared ? '#c1b5f3' : '#f5d999'}
                        strokeOpacity={hot ? 1 : focusId !== undefined ? .20 : shared ? .56 : .8}
                        strokeWidth={hot ? 1.65 : .95} strokeDasharray={shared ? '3 4' : undefined} vectorEffect="non-scaling-stroke" />
                      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth="8"
                        onPointerEnter={() => setEdgeHint(edge.label)} onPointerLeave={() => setEdgeHint('')} />
                    </g>
                  )
                })}
                {nodes.map(n => {
                  const ev = byId.get(n.id)
                  if (!ev) return null
                  const strong = clamp(ev.memory_strength, 0, 1)
                  const hot = n.id === focusId
                  const label = labels.get(n.id)
                  const p = displayed.get(n.id)!
                  const core = 1.9 + strong * 2.4
                  const color = ev.is_starred ? '#dbb8ff' : '#fff0ba'
                  return (
                    <g key={n.id} data-event-id={n.id} transform={`translate(${p.x} ${p.y})`} className="cc-memory-star" tabIndex={0} role="button"
                      aria-label={`${ev.time}，${n.label}，${ev.app}`} aria-pressed={n.id === selectedId}
                      opacity={focusId === undefined || hot || neighbors.has(n.id) ? 1 : .48}
                      onPointerDown={e => start(e, n.id)} onPointerEnter={() => setHoverId(n.id)} onPointerLeave={() => setHoverId(null)}
                      onFocus={() => setHoverId(n.id)} onBlur={() => setHoverId(null)}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(n.id) } }}>
                      <circle r={Math.max(14, 12 / (scale * view.k))} fill="transparent" />
                      <g pointerEvents="none">
                        <circle className="cc-stellar-halo" r={core * 4.2} fill={`url(#${uid}-light)`} style={{ animationDelay: `${-(n.id % 11) * .47}s` }} />
                        <SolidStar size={core * 2.9} eventId={n.id} active={hot || n.id === selectedId} starred={ev.is_starred} />
                        {(hot || n.id === selectedId || ev.is_starred) && <circle r={core*2.9+3} fill="none" stroke={color} strokeOpacity=".7" strokeWidth=".9" />}
                        {label && <text x={(label.x - offsetX) / chartScale - p.x} y={(label.y - offsetY) / chartScale - p.y}
                          className="cc-sky-label" fontFamily={STAR_LABEL_FONT} fontSize={labelSize / chartScale}>{n.label}</text>}
                      </g>
                    </g>
                  )
                })}
              </g>
            </g>
            {Array.from({ length: 96 }, (_, i) => (
              <line key={i} x1={cx} x2={cx} y1={cy-radius+1} y2={cy-radius+(i % 8 === 0 ? 7 : 2.7)}
                transform={`rotate(${i*3.75} ${cx} ${cy})`} stroke="#c6bea7" strokeOpacity={i % 8 === 0 ? .66 : .32} strokeWidth=".8" pointerEvents="none" />
            ))}
          </g>
          <circle cx={cx} cy={cy} r={radius} fill="none" stroke="#b5ad91" strokeOpacity=".56" strokeWidth=".8" pointerEvents="none" />
        </svg>
        {edgeHint && hoverId === null && <div className="cc-edge-hint">{edgeHint}</div>}
        {!expanded && selected && anchor && <AnchoredGraphCard event={selected} anchor={anchor} width={w} height={h}
          onJump={onJump} onClose={() => { setHoverId(null); onSelect(null) }} />}
      </div>
        <footer className="cc-sky-footer">
          <div className="cc-sky-key"><span><i />因果与时序</span><span><i />共享关键词</span></div>
          <span>点击星点回看记忆</span>
        </footer>
    </>
  )

  return (
    <div ref={panelRef} className="cc-sky-panel" data-expanded={expanded}>
      <div className={expanded ? 'hidden' : 'contents'}>{preview}</div>
      {expanded && <OrbitAtlas graph={graph} layout={nodes} events={events} selectedId={selectedId} onSelect={onSelect}
        autoRotate={autoRotate} onToggleRotation={toggleRotation}
        onClose={toggleFullscreen} onJump={id => { toggleFullscreen(); onJump(id) }} />}
    </div>
  )
}
