import { useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react'
import type { GraphData, MemoryEvent } from '../../types'
import { api, type MemoryContext } from '../../api/client'
import { useSize } from '../../lib/useSize'
import { APP_COLOR, C, clamp } from '../../lib/theme'
import { GraphCard } from './GraphCard'
import { CHART_SIZE, useForceLayout } from './useForceLayout'
import { useAtlasFullscreen } from './AtlasFullscreen'
import { OrbitAtlas } from './OrbitAtlas'
import { placeStarLabels, STAR_LABEL_FONT } from './starLabels'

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
  const [hoverId, setHoverId] = useState<number | null>(null)
  const [edgeHint, setEdgeHint] = useState('')
  const gesture = useRef<Drag | null>(null)
  const eventKey = JSON.stringify(events.map(e => [e.event_id, e.keywords, e.kind, e.is_starred]))
  const byId = useMemo(() => new Map(events.map(e => [e.event_id, e])), [events])
  const { nodes, drag, release, wake } = useForceLayout(graph.nodes, graph.edges, !expanded)
  const positions = new Map(nodes.map(n => [n.id, n]))
  const selected = selectedId !== null ? byId.get(selectedId) : undefined
  const focusId = hoverId ?? selected?.event_id
  const neighbors = new Set<number>()
  graph.edges.forEach(e => {
    if (e.source === focusId) neighbors.add(e.target)
    if (e.target === focusId) neighbors.add(e.source)
  })

  useEffect(() => {
    let alive = true
    if (!context.mock && !context.sessionId) {
      setGraph({ nodes: [], edges: [] })
      return
    }
    void api.graph(context).then(g => { if (alive) setGraph(g) }).catch(() => {
      if (alive) setGraph({ nodes: [], edges: [] })
    })
    return () => { alive = false }
  }, [context, eventKey])

  const radius = Math.max(1, Math.min(w - 18, h - 12) / 2)
  const cx = w / 2, cy = h / 2
  const scale = radius / half
  const chartScale = scale * view.k
  const offsetX = cx - radius + view.tx * scale
  const offsetY = cy - radius + view.ty * scale
  const labelSize = w < 600 ? 10.5 : 11.5
  const labels = placeStarLabels(nodes.flatMap(n => {
    const event = byId.get(n.id)
    if (!event) return []
    const priority = n.id === selectedId ? 4 : n.id === hoverId ? 3 : event.is_starred ? 2 :
      w > 520 && event.salience_score >= .85 ? 1 + event.salience_score : 0
    return [{ id: n.id, text: n.label, priority, x: offsetX + n.x * chartScale, y: offsetY + n.y * chartScale,
      radius: (3.6 + clamp(event.memory_strength, 0, 1) * 3.2 + 4) * chartScale }]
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
      setView(v => zoomAt(v, e.deltaY < 0 ? 1.1 : 1 / 1.1, half + dx / scale, half + dy / scale))
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => svg.removeEventListener('wheel', wheel)
  }, [radius, cx, cy, scale])

  function start(e: React.PointerEvent<SVGElement>, nodeId: number | null) {
    if (e.button !== 0 || gesture.current) return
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
      drag(d.nodeId, (x - view.tx) / view.k, (y - view.ty) / view.k)
    } else {
      setView({ ...d.view, tx: d.view.tx + dx / scale, ty: d.view.ty + dy / scale })
    }
  }
  function end(e: React.PointerEvent<SVGSVGElement>, cancelled = false) {
    const d = gesture.current
    if (!d || d.pointerId !== e.pointerId) return
    gesture.current = null
    if (d.nodeId !== null) release(d.nodeId)
    if (!d.moved && !cancelled) onSelect(d.nodeId)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }

  const preview = (
    <>
      <header className="cc-sky-header">
        <div><h2>情景联想星图</h2><p>{nodes.length} 个记忆星点 · {graph.edges.length} 条关联</p></div>
        <div className="cc-sky-controls" role="group" aria-label="星图视角">
          <button type="button" title="缩小" aria-label="缩小" disabled={view.k <= .5} onClick={() => setView(v => zoomAt(v, 1 / 1.2, half, half))}><Minus size={14} /></button>
          <button type="button" title="复位" aria-label="复位" onClick={() => { setView(INITIAL); setEdgeHint(''); wake(.35) }}><RotateCcw size={13} /></button>
          <button type="button" title="放大" aria-label="放大" disabled={view.k >= 2.6} onClick={() => setView(v => zoomAt(v, 1.2, half, half))}><Plus size={14} /></button>
          <button type="button" className="cc-sky-expand" onClick={toggleFullscreen} aria-haspopup="dialog"><Maximize2 size={14} /><span>全屏探索</span></button>
        </div>
      </header>
      <div ref={ref} className="cc-sky-viewport">
        <svg ref={svgRef} width="100%" height="100%" aria-label="圆形情景星图，选择记忆星点查看切片" onPointerMove={move}
          onPointerUp={end} onPointerCancel={e => end(e, true)} onLostPointerCapture={e => end(e, true)}>
          <defs>
            <clipPath id="cc-sky-disc"><circle cx={cx} cy={cy} r={radius} /></clipPath>
          </defs>
          <g clipPath="url(#cc-sky-disc)" onPointerDown={e => start(e, null)}>
            <circle cx={cx} cy={cy} r={radius} style={{ fill: 'var(--mat)' }} />
            <g stroke={C.edge} strokeOpacity=".14" strokeWidth=".7" pointerEvents="none">
              <path d={`M${cx-radius},${cy}h${2*radius}M${cx},${cy-radius}v${2*radius}`} />
              <circle cx={cx} cy={cy} r={radius*.67} fill="none" strokeOpacity=".1" strokeDasharray="1 6" />
            </g>
            <g transform={`translate(${cx-radius} ${cy-radius}) scale(${scale})`}>
              <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
                {graph.edges.map(edge => {
                  const a = positions.get(edge.source), b = positions.get(edge.target)
                  if (!a || !b || !byId.has(a.id) || !byId.has(b.id)) return null
                  const hot = edge.source === focusId || edge.target === focusId
                  const shared = edge.kind === 'keyword'
                  return (
                    <g key={`${a.id}-${b.id}-${edge.kind}`}>
                      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={shared ? C.cyan : C.coral}
                        strokeOpacity={hot ? 0.95 : focusId !== undefined ? .2 : .45}
                        strokeWidth={hot ? 1.65 : .95} strokeDasharray={shared ? undefined : '5 4'} vectorEffect="non-scaling-stroke" />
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
                  const r = 3.6 + strong * 3.2
                  const color = ev.is_starred ? C.violet : APP_COLOR[ev.app]
                  return (
                    <g key={n.id} transform={`translate(${n.x} ${n.y})`} className="cc-memory-star" tabIndex={0} role="button"
                      aria-label={`${ev.time}，${n.label}，${ev.app}`} aria-pressed={n.id === selectedId}
                      opacity={focusId === undefined || hot || neighbors.has(n.id) ? 1 : .45}
                      onPointerDown={e => start(e, n.id)} onPointerEnter={() => setHoverId(n.id)} onPointerLeave={() => setHoverId(null)}
                      onFocus={() => setHoverId(n.id)} onBlur={() => setHoverId(null)}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(n.id) } }}>
                      <circle r={Math.max(14, 12 / (scale * view.k))} fill="transparent" />
                      <g pointerEvents="none">
                        <circle r={r} fill={color} stroke="var(--mat)" strokeWidth="1.5" />
                        {(hot || n.id === selectedId) && <circle r={r + 4} fill="none" stroke={color} strokeOpacity=".7" strokeWidth="1.4" />}
                        {label && <text x={(label.x - offsetX) / chartScale - n.x} y={(label.y - offsetY) / chartScale - n.y}
                          className="cc-sky-label" fontFamily={STAR_LABEL_FONT} fontSize={labelSize / chartScale}
                          style={{ strokeWidth: 3 / chartScale }}>{n.label}</text>}
                      </g>
                    </g>
                  )
                })}
              </g>
            </g>
          </g>
          <circle cx={cx} cy={cy} r={radius} fill="none" stroke={C.edge} strokeOpacity=".16" strokeWidth="1" pointerEvents="none" />
        </svg>
        {edgeHint && hoverId === null && <div className="cc-edge-hint">{edgeHint}</div>}
      </div>
      {selected ? <GraphCard event={selected} onJump={onJump} onClose={() => onSelect(null)} /> : (
        <footer className="cc-sky-footer">
          <div className="cc-sky-key"><span><i style={{ borderTopColor: C.cyan }} />共享关键词</span><span><i style={{ borderTopColor: C.coral, borderTopStyle: 'dashed' }} />因果与时序</span></div>
          <span>点击星点回看记忆</span>
        </footer>
      )}
    </>
  )

  return (
    <div ref={panelRef} className="cc-sky-panel" data-expanded={expanded}>
      <div className={expanded ? 'hidden' : 'contents'}>{preview}</div>
      {expanded && <OrbitAtlas graph={graph} layout={nodes} events={events} selectedId={selectedId} onSelect={onSelect}
        onClose={toggleFullscreen} onJump={id => { toggleFullscreen(); onJump(id) }} />}
    </div>
  )
}
