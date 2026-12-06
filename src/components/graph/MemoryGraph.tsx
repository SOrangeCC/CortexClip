import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react'
import type { GraphData, GraphEdge, MemoryEvent } from '../../types'
import { api, apiErrorMessage, type MemoryContext } from '../../api/client'
import { useSize } from '../../lib/useSize'
import { clamp } from '../../lib/theme'
import { AnchoredGraphCard } from './AnchoredGraphCard'
import { NeuralBackdrop } from '../NeuralBackdrop'
import { RotationButton, useAtlasMotion, useAtlasTween } from './atlasMotion'
import { CHART_SIZE, useForceLayout } from './useForceLayout'
import { skyTexture } from './starfield'
import { useAtlasFullscreen } from './AtlasFullscreen'
import { OrbitAtlas } from './OrbitAtlas'
import { WorkspaceSkeleton } from '../WorkspaceSkeleton'
import { placeStarLabels, STAR_LABEL_FONT } from './starLabels'
import { SolidStar } from './SolidStar'
import { RelationCallout, RelationLine, relationKey } from './RelationLine'
import { buildSemanticGroups, eventDetailLabel, semanticLevel } from './semanticZoom'
import { SemanticOverview } from './SemanticOverview'
import { SemanticScale, type StarCategory } from './SemanticScale'
import { buildReplayPath } from '../../lib/memoryReplayPath'
import { describeGraphRelation } from '../../lib/graphRelation'
import { useMemoryReplay } from './useMemoryReplay'

interface Props {
  events: MemoryEvent[]
  context: MemoryContext
  selectedId: number | null
  onSelect: (id: number | null) => void
  onReplayStation: (id: number) => void
  onJump: (id: number) => void
}

interface View { k: number; tx: number; ty: number }
interface Drag { nodeId: number | null; edgeKey?: string; category?: StarCategory; pointerId: number; x: number; y: number; view: View; moved: boolean }
const INITIAL: View = { k: 1, tx: 0, ty: 0 }
const half = CHART_SIZE / 2

function zoomAt(view: View, factor: number, x: number, y: number): View {
  const k = clamp(view.k * factor, .5, 2.6)
  return { k, tx: x - (x - view.tx) * k / view.k, ty: y - (y - view.ty) * k / view.k }
}

export function MemoryGraph({ events, context, selectedId, onSelect, onReplayStation, onJump }: Props) {
  const { panelRef, expanded, toggleFullscreen } = useAtlasFullscreen()
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const svgRef = useRef<SVGSVGElement>(null)
  const [graph, setGraph] = useState<GraphData>({ nodes: [], edges: [] })
  const [graphError, setGraphError] = useState('')
  const [graphLoading, setGraphLoading] = useState(context.mock || Boolean(context.sessionId))
  const [graphAttempt, setGraphAttempt] = useState(0)
  const [view, setView] = useState<View>(INITIAL)
  const [angle, setAngle] = useState(0)
  const [autoRotate, setAutoRotate] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const beforeFocus = useRef<View | null>(null)
  const focused = useRef<number | null>(null)
  const viewRef = useRef(view)
  const orbitZoom = useRef<number | null>(null)
  viewRef.current = view
  const zoomOnExit = orbitZoom.current
  const { run, cancel } = useAtlasTween()
  const [hoverId, setHoverId] = useState<number | null>(null)
  const [edgeHint, setEdgeHint] = useState('')
  const [activeEdgeKey, setActiveEdgeKey] = useState<string | null>(null)
  const [category, setCategory] = useState<StarCategory | null>(null)
  const [sky, setSky] = useState('')
  const gesture = useRef<Drag | null>(null)
  const uid = 'cc-sky-' + useId().replace(/:/g, '')
  const idKey = events.map(e => e.event_id).join(',')
  const byId = useMemo(() => new Map(events.map(e => [e.event_id, e])), [events])
  const groups = useMemo(() => buildSemanticGroups(events, graph.nodes), [events, graph.nodes])
  const group = groups.find(g => g.category === category)
  const level = semanticLevel(view.k)
  const edgesByKey = useMemo(() => new Map(graph.edges.map(edge => [relationKey(edge), edge])), [graph.edges])
  const activeEdge = activeEdgeKey ? edgesByKey.get(activeEdgeKey) : undefined
  const relation = useMemo(() => {
    if (!activeEdge) return null
    const explanation = describeGraphRelation(activeEdge, events, context.mock)
    return explanation && { edge: activeEdge, explanation }
  }, [activeEdge, events, context.mock])
  useEffect(() => {
    if (activeEdgeKey && !relation) setActiveEdgeKey(null)
  }, [activeEdgeKey, relation])
  const route = useMemo(() => buildReplayPath(events, graph, selectedId, context.mock), [events, graph, selectedId, context.mock])
  const showStation = useCallback((id: number) => {
    setCategory(null)
    onSelect(id)
    onReplayStation(id)
    setHoverId(null)
    setEdgeHint('')
  }, [onSelect, onReplayStation])
  const { playback, start: startReplay, stop: stopReplay, pause: pauseReplay } = useMemoryReplay(route, showStation)
  const replaySteps = playback?.steps
  useEffect(() => {
    if (replaySteps && (selectedId === null || replaySteps.some(step => !byId.has(step.event.event_id)))) stopReplay()
  }, [replaySteps, selectedId, byId, stopReplay])
  const selectStar = useCallback((id: number | null) => {
    setActiveEdgeKey(null)
    setEdgeHint('')
    stopReplay()
    onSelect(id)
  }, [stopReplay, onSelect])
  function selectRelation(edge: GraphEdge) {
    stopReplay()
    onSelect(null)
    setHoverId(null)
    setEdgeHint('')
    setActiveEdgeKey(relationKey(edge))
  }
  function closeRelation() {
    setActiveEdgeKey(null)
    const line = panelRef.current?.querySelector<SVGLineElement>(
      `${expanded ? '.cc-orbit-map' : '.cc-sky-viewport'} [data-relation="${activeEdgeKey}"]`)
    line?.focus({ preventScroll: true })
  }
  const replayAction = route.length >= 2 ? startReplay : undefined
  const replayLabel = context.mock ? '回放这条排查过程' : '回放这条记忆路径'
  const { nodes, drag, release, wake } = useForceLayout(graph.nodes, graph.edges, !expanded)
  const { interrupt } = useAtlasMotion(autoRotate && !expanded && !relation && !edgeHint && selectedId === null && hoverId === null && Boolean(w && h), dt => {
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
  const focusId = playback ? selected?.event_id : hoverId ?? selected?.event_id
  const neighbors = new Set<number>()
  graph.edges.forEach(e => {
    if (e.source === focusId) neighbors.add(e.target)
    if (e.target === focusId) neighbors.add(e.source)
  })

  useEffect(() => {
    if (!context.mock && !context.sessionId) return
    let alive = true
    setGraphLoading(true)
    setGraphError('')
    void api.graph(context).then(g => { if (alive) setGraph(g) }).catch((error: unknown) => {
      if (!alive) return
      setGraph({ nodes: [], edges: [] })
      setGraphError(apiErrorMessage(error))
      stopReplay()
    }).finally(() => { if (alive) setGraphLoading(false) })
    return () => { alive = false }
  }, [context, idKey, graphAttempt, stopReplay])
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
  const positions = new Map(nodes.map(n => {
    const p = displayed.get(n.id)!
    return [n.id, { x: offsetX + p.x * chartScale, y: offsetY + p.y * chartScale }]
  }))
  const relationA = relation && displayed.get(relation.edge.source), relationB = relation && displayed.get(relation.edge.target)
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
    pauseReplay()
    setView(current => zoomAt(current, factor, x, y))
  }
  const recordOrbitZoom = useCallback((zoom: number) => { orbitZoom.current = zoom }, [])
  useEffect(() => {
    const k = orbitZoom.current
    if (expanded || k === null) return
    orbitZoom.current = null
    if (selectedId === null) {
      cancel()
      setView(v => zoomAt(v, k / v.k, half, half))
    }
  }, [expanded, selectedId, cancel])
  function openOverview(k: number) {
    selectStar(null)
    beforeFocus.current = null
    focused.current = null
    setCategory(null)
    setHoverId(null)
    animateView({ k, tx: half * (1-k), ty: half * (1-k) })
  }
  function switchLevel(k: number) {
    if (semanticLevel(k) !== 'detail') openOverview(k)
    else zoom(k / view.k)
  }
  function openGroup(next: StarCategory) {
    const members = nodes.filter(n => byId.get(n.id)?.category === next).map(n => displayed.get(n.id)!)
    if (!members.length) return
    selectStar(null)
    setHoverId(null)
    setCategory(next)
    const x = members.reduce((sum, p) => sum + p.x, 0) / members.length
    const y = members.reduce((sum, p) => sum + p.y, 0) / members.length
    const k = 1.12
    animateView({ k, tx: half - x * k, ty: half - y * k })
  }
  function reset() {
    cancel(); interrupt()
    setCategory(null)
    beforeFocus.current = null; focused.current = null
    selectStar(null); setHoverId(null); setEdgeHint(''); setAngle(0); setView(INITIAL); wake(.35)
  }
  const labelSize = w < 600 ? 10.5 : 11.5
  const labels = placeStarLabels(nodes.flatMap(n => {
    const event = byId.get(n.id)
    if (!event || (group && event.category !== group.category)) return []
    const priority = n.id === selectedId ? 4 : n.id === hoverId ? 3 : event.is_starred ? 2 :
      level === 'detail' || group ? 1 + event.salience_score :
      w > 520 && event.salience_score >= .85 ? 1 + event.salience_score : 0
    const p = displayed.get(n.id)!
    return [{ id: n.id, text: n.label, detail: level === 'detail' ? eventDetailLabel(event) : undefined, priority, x: offsetX + p.x * chartScale, y: offsetY + p.y * chartScale,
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
      pauseReplay()
      setView(v => zoomAt(v, e.deltaY < 0 ? 1.1 : 1 / 1.1, half + dx / scale, half + dy / scale))
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => svg.removeEventListener('wheel', wheel)
  }, [radius, cx, cy, scale, interrupt, cancel, pauseReplay])

  // A wheel gesture may cross the overview threshold while a card is open.
  useEffect(() => {
    if (level !== 'overview' || expanded || (zoomOnExit !== null && semanticLevel(zoomOnExit) !== 'overview')) return
    beforeFocus.current = null
    focused.current = null
    stopReplay()
    setCategory(null)
    setActiveEdgeKey(null)
    onSelect(null)
    setHoverId(null)
    setEdgeHint('')
  }, [level, expanded, zoomOnExit, onSelect, stopReplay])

  function start(e: React.PointerEvent<SVGElement>, nodeId: number | null) {
    if (e.button !== 0 || gesture.current) return
    interrupt(); cancel(); pauseReplay()
    e.stopPropagation()
    svgRef.current?.setPointerCapture(e.pointerId)
    const edgeKey = (e.target as Element).closest('[data-relation]')?.getAttribute('data-relation') ?? undefined
    const category = (e.target as Element).closest('[data-star-group]')?.getAttribute('data-star-group') as StarCategory | undefined
    gesture.current = { nodeId, edgeKey, category, pointerId: e.pointerId, x: e.clientX, y: e.clientY, view, moved: false }
  }
  function move(e: React.PointerEvent<SVGSVGElement>) {
    const d = gesture.current
    if (!d || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 8 : 4)) return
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
    if (!d.moved && !cancelled) {
      const edge = d.edgeKey && edgesByKey.get(d.edgeKey)
      if (d.category) openGroup(d.category)
      else if (edge) selectRelation(edge)
      else selectStar(d.nodeId)
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }

  const preview = (
    <>
      {!expanded && <NeuralBackdrop variant="atlas" />}
      <header className="cc-sky-header">
        <div><h2>情景联想星图</h2>
          {graphError ? <p role="alert">{graphError} <button type="button" className="underline" onClick={() => setGraphAttempt(v => v + 1)}>重试</button></p>
            : <p>{nodes.length} 个记忆星点 · {graph.edges.length} 条关联</p>}
        </div>
        <div className="cc-sky-controls" role="group" aria-label="星图视角">
          <RotationButton enabled={autoRotate} onToggle={toggleRotation} />
          <button type="button" title="缩小" aria-label="缩小" disabled={view.k <= .5} onClick={() => zoom(1 / 1.2)}><Minus size={14} /></button>
          <button type="button" title="复位" aria-label="复位" onClick={reset}><RotateCcw size={13} /></button>
          <button type="button" title="放大" aria-label="放大" disabled={view.k >= 2.6} onClick={() => zoom(1.2)}><Plus size={14} /></button>
          <button type="button" className="cc-sky-expand" onClick={toggleFullscreen} aria-label="全屏探索" title="全屏探索" aria-haspopup="dialog"><Maximize2 size={14} /><span>全屏探索</span></button>
        </div>
      </header>
      <div ref={ref} className="cc-sky-viewport">
        <svg ref={svgRef} width="100%" height="100%" aria-label="圆形情景星图，选择星点回看记忆，选择连线追问关系" onPointerMove={move}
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
            <circle cx={cx} cy={cy} r={radius} fill="#0b121f" fillOpacity=".24" />
            <g transform={`translate(${cx-radius} ${cy-radius}) scale(${scale})`}>
              <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
                <rect x={(-view.tx)/view.k} y={(-view.ty)/view.k} width={CHART_SIZE/view.k} height={CHART_SIZE/view.k}
                  fill={`url(#${uid}-field)`} opacity=".78" pointerEvents="none" />
              </g>
            </g>
            <g stroke="#ddd3ad" strokeOpacity=".23" strokeWidth=".7" pointerEvents="none">
              <path d={`M${cx-radius},${cy}h${2*radius}M${cx},${cy-radius}v${2*radius}`} />
              <circle cx={cx} cy={cy} r={radius*.67} fill="none" strokeOpacity=".12" strokeDasharray="1 6" />
            </g>
            {level === 'overview' && <SemanticOverview groups={groups} positions={positions} edges={graph.edges}
              width={w} height={h} disc={{ x: cx, y: cy, radius }} onOpen={openGroup} />}
            <g display={level === 'overview' ? 'none' : undefined} transform={`translate(${cx-radius} ${cy-radius}) scale(${scale})`}>
              <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
                {graph.edges.map(edge => {
                  const a = displayed.get(edge.source), b = displayed.get(edge.target)
                  const from = byId.get(edge.source), to = byId.get(edge.target)
                  if (!a || !b || !from || !to || (group && (from.category !== group.category || to.category !== group.category))) return null
                  const chosen = edge === activeEdge
                  const hot = chosen || edge.source === focusId || edge.target === focusId
                  const shared = edge.kind === 'keyword'
                  return (
                    <g key={`${edge.source}-${edge.target}-${edge.kind}`}>
                      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={chosen ? '#9de1ff' : shared ? '#c1b5f3' : '#f5d999'}
                        strokeOpacity={hot ? 1 : relation || focusId !== undefined ? .20 : shared ? .56 : .8}
                        strokeWidth={chosen ? 2.6 : hot ? 1.65 : .95} strokeDasharray={shared ? '3 4' : undefined} vectorEffect="non-scaling-stroke" />
                      <RelationLine edge={edge} a={a} b={b} source={from} target={to} selected={chosen} onHint={setEdgeHint} onActivate={selectRelation} />
                    </g>
                  )
                })}
                {nodes.map(n => {
                  const ev = byId.get(n.id)
                  if (!ev || (group && ev.category !== group.category)) return null
                  const strong = clamp(ev.memory_strength, 0, 1)
                  const hot = n.id === focusId || n.id === activeEdge?.source || n.id === activeEdge?.target
                  const label = labels.get(n.id)
                  const p = displayed.get(n.id)!
                  const core = 1.9 + strong * 2.4
                  const color = ev.is_starred ? '#dbb8ff' : '#fff0ba'
                  return (
                    <g key={n.id} data-event-id={n.id} transform={`translate(${p.x} ${p.y})`} className="cc-memory-star" tabIndex={0} role="button"
                      aria-label={`${ev.time}，${n.label}，${ev.app}`} aria-pressed={n.id === selectedId}
                      opacity={hot || (!relation && (focusId === undefined || neighbors.has(n.id))) ? 1 : .48}
                      onPointerDown={e => start(e, n.id)} onPointerEnter={() => setHoverId(n.id)} onPointerLeave={() => setHoverId(null)}
                      onFocus={() => setHoverId(n.id)} onBlur={() => setHoverId(null)}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectStar(n.id) } }}>
                      <circle r={Math.max(14, 12 / (scale * view.k))} fill="transparent" />
                      <g pointerEvents="none">
                        <circle className="cc-stellar-halo" r={core * 4.2} fill={`url(#${uid}-light)`} style={{ animationDelay: `${-(n.id % 11) * .47}s` }} />
                        <SolidStar size={core * 2.9} eventId={n.id} active={hot || n.id === selectedId} starred={ev.is_starred} />
                        {(hot || n.id === selectedId || ev.is_starred) && <circle r={core*2.9+3} fill="none" stroke={color} strokeOpacity=".7" strokeWidth=".9" />}
                        {label && <text x={(label.x - offsetX) / chartScale - p.x} y={(label.y - offsetY) / chartScale - p.y}
                          className="cc-sky-label" fontFamily={STAR_LABEL_FONT} fontSize={labelSize / chartScale}>{n.label}
                          {level === 'detail' && <tspan x={(label.x - offsetX) / chartScale - p.x} dy={(labelSize+3)/chartScale}
                            className="cc-sky-label-detail" fontSize={(labelSize-1)/chartScale}>{eventDetailLabel(ev)}</tspan>}</text>}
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
        {graphLoading && !graph.nodes.length ? <div className="studio-graph-loading"><WorkspaceSkeleton kind="plot" label="正在读取记忆关联"/></div> :
          <SemanticScale zoom={view.k} group={group} onChange={switchLevel} />}
        {edgeHint && !relation && hoverId === null && <div className="cc-edge-hint">{edgeHint}</div>}
        {!expanded && relation && relationA && relationB && <RelationCallout relation={relation} width={w} height={h}
          a={{ x: offsetX + relationA.x * chartScale, y: offsetY + relationA.y * chartScale }}
          b={{ x: offsetX + relationB.x * chartScale, y: offsetY + relationB.y * chartScale }}
          onJump={onJump} onClose={closeRelation} />}
        {!expanded && selected && anchor && <AnchoredGraphCard event={selected} anchor={anchor} width={w} height={h}
          mock={context.mock} playback={playback} onReplay={replayAction} replayLabel={replayLabel}
          onJump={onJump} onClose={() => { setHoverId(null); selectStar(null) }} />}
      </div>
        <footer className="cc-sky-footer">
          <div className="cc-sky-key"><span><i />因果与时序</span><span><i />共享关键词</span></div>
          <span>{level === 'overview' ? '选择星群，展开其中的记忆' : '点星回看记忆 · 点线追问关系'}</span>
        </footer>
    </>
  )

  return (
    <div ref={panelRef} className="cc-sky-panel" data-expanded={expanded} onKeyDown={e => {
      if (relation && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeRelation() }
    }}>
      <div className={expanded ? 'hidden' : 'contents'}>{preview}</div>
      {expanded && <OrbitAtlas graph={graph} layout={nodes} events={events} selectedId={selectedId} onSelect={selectStar}
        relation={relation} onRelation={selectRelation} onCloseRelation={closeRelation}
        groups={groups} group={group} onGroup={setCategory} initialZoom={view.k} onZoomChange={recordOrbitZoom}
        mock={context.mock} playback={playback} onReplay={replayAction} replayLabel={replayLabel} onCameraInput={pauseReplay}
        autoRotate={autoRotate} onToggleRotation={toggleRotation}
        onClose={toggleFullscreen} onJump={id => { toggleFullscreen(); onJump(id) }} />}
    </div>
  )
}
