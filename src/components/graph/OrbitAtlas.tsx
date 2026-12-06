import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Minimize2, Minus, Plus, RotateCcw } from 'lucide-react'
import type { GraphData, GraphEdge, MemoryEvent } from '../../types'
import { clamp } from '../../lib/theme'
import { useSize } from '../../lib/useSize'
import { AnchoredGraphCard } from './AnchoredGraphCard'
import { NeuralBackdrop } from '../NeuralBackdrop'
import { RotationButton, useAtlasMotion, useAtlasTween } from './atlasMotion'
import { CHART_SIZE, initialChartPosition, type SimNode } from './useForceLayout'
import { HOME_ORBIT, dragPosition, drawAtlasSky, memoryPosition, projectPoint, rotateOrbit, type Orbit, type Vec3 } from './atlasSpace'
import { placeStarLabels, STAR_LABEL_FONT } from './starLabels'
import { SolidStar } from './SolidStar'
import type { MemoryReplay } from './useMemoryReplay'
import { RelationLine, RelationCallout, relationKey, type SelectedRelation } from './RelationLine'
import { eventDetailLabel, semanticLevel, type SemanticGroup } from './semanticZoom'
import { SemanticOverview } from './SemanticOverview'
import { SemanticScale, type StarCategory } from './SemanticScale'

interface Props {
  graph: GraphData
  layout: SimNode[]
  events: MemoryEvent[]
  selectedId: number | null
  autoRotate: boolean
  mock: boolean
  playback: MemoryReplay | null
  replayLabel: string
  onReplay?: () => void
  onCameraInput: () => void
  onToggleRotation: () => void
  onSelect: (id: number | null) => void
  relation: SelectedRelation | null
  onRelation: (edge: GraphEdge) => void
  onCloseRelation: () => void
  groups: SemanticGroup[]
  group?: SemanticGroup
  initialZoom: number
  onZoomChange: (zoom: number) => void
  onGroup: (category: StarCategory | null) => void
  onClose: () => void
  onJump: (id: number) => void
}

interface Point { x: number; y: number }
interface Contact extends Point {
  start: Point
  nodeId: number | null
  edge?: GraphEdge
  category?: StarCategory
  depth: number
  offset: Point
  moved: boolean
}

// The focus pivot lives in world space. Once the camera arrives, orbiting around
// the selected memory keeps the crystal and its callout together on screen.
interface View { orbit: Orbit; zoom: number; pivot: Vec3; screen: Point }
const HOME_VIEW: View = { orbit: HOME_ORBIT, zoom: 1, pivot: { x: 0, y: 0, z: 0 }, screen: { x: .5, y: .5 } }
const MIN_ZOOM = .55
const MAX_ZOOM = 2.4

function relativeTo(point: Vec3, pivot: Vec3): Vec3 {
  return { x: point.x - pivot.x, y: point.y - pivot.y, z: point.z - pivot.z }
}

function between(start: View, end: View, t: number): View {
  const mix = (a: number, b: number) => a + (b - a) * t
  // The same quaternion and its negation describe the same orientation.
  // Interpolate on the short arc when returning from a manual orbit.
  const a = start.orbit, b = end.orbit
  const sign = a.x*b.x + a.y*b.y + a.z*b.z + a.w*b.w < 0 ? -1 : 1
  const x = mix(a.x, sign*b.x), y = mix(a.y, sign*b.y), z = mix(a.z, sign*b.z), w = mix(a.w, sign*b.w)
  const length = Math.hypot(x,y,z,w)
  return { orbit: { x:x/length, y:y/length, z:z/length, w:w/length }, zoom: mix(start.zoom, end.zoom),
    pivot: { x: mix(start.pivot.x,end.pivot.x), y: mix(start.pivot.y,end.pivot.y), z: mix(start.pivot.z,end.pivot.z) },
    screen: { x: mix(start.screen.x,end.screen.x), y: mix(start.screen.y,end.screen.y) } }
}

export function OrbitAtlas({ graph, layout, events, selectedId, autoRotate, onToggleRotation, onSelect, onClose, onJump,
  mock, playback, onReplay, replayLabel, onCameraInput, relation, onRelation, onCloseRelation, groups, group, onGroup, initialZoom, onZoomChange }: Props) {
  const [sceneRef, { w, h }] = useSize<HTMLDivElement>()
  const svgRef = useRef<SVGSVGElement>(null)
  const skyRef = useRef<HTMLCanvasElement>(null)
  const [view, setView] = useState(() => ({ ...HOME_VIEW, zoom: clamp(initialZoom, MIN_ZOOM, MAX_ZOOM) }))
  const level = semanticLevel(view.zoom)
  useEffect(() => { onZoomChange(view.zoom) }, [view.zoom, onZoomChange])
  const [edits, setEdits] = useState<Map<number, Vec3>>(() => new Map())
  const [hoverId, setHoverId] = useState<number | null>(null)
  const [edgeHint, setEdgeHint] = useState('')
  const contacts = useRef(new Map<number, Contact>())
  const [interacting, setInteracting] = useState(false)
  const viewRef = useRef(view)
  const bookmark = useRef<View | null>(null)
  const lastFrame = useRef<{ id: number; w: number; h: number } | null>(null)
  const { run, cancel } = useAtlasTween()
  const redraw = useRef(0)
  const glowId = useId().replace(/:/g, '') + '-orbit-glow'
  const cx = w / 2, cy = h / 2
  const cameraX = w * view.screen.x, cameraY = h * view.screen.y
  const radius = Math.max(1, Math.min(w * .48, h * .46))
  const byId = useMemo(() => new Map(events.map(event => [event.event_id, event])), [events])
  const edgesByKey = useMemo(() => new Map(graph.edges.map(edge => [relationKey(edge), edge])), [graph.edges])
  const selected = selectedId === null ? undefined : byId.get(selectedId)
  const focusId = playback ? selected?.event_id : hoverId ?? selected?.event_id

  // Keep the preview constellation recognizable from the opening angle. Stable
  // depth layers and perspective separate overlapping links as the viewer turns.
  const base = useMemo(() => {
    const positions = new Map(layout.map(n => [n.id, n]))
    return graph.nodes.map((node, i) => {
      const pos = positions.get(node.id) ?? initialChartPosition(i, graph.nodes.length)
      const world = memoryPosition(node.id, pos.x, pos.y, CHART_SIZE)
      return { node, world: { x: world.x * 1.15, y: world.y, z: world.z } }
    })
  }, [layout, graph.nodes])
  const stars = base.filter(({ node }) => byId.has(node.id)).map(({ node, world }) => ({
    node, event: byId.get(node.id)!, point: projectPoint(relativeTo(edits.get(node.id) ?? world, view.pivot), view.orbit, cameraX, cameraY, radius, view.zoom),
  })).sort((a, b) => a.point.z - b.point.z)
  const projected = new Map(stars.map(star => [star.node.id, star.point]))
  const visibleStars = group ? stars.filter(star => star.event.category === group.category) : stars
  const relationA = relation && projected.get(relation.edge.source), relationB = relation && projected.get(relation.edge.target)
  const labelSize = w < 600 ? 11 : 12
  const labels = placeStarLabels(visibleStars.map(({ node, event, point }) => ({
    ...point, id: node.id, text: node.label, detail: level === 'detail' ? eventDetailLabel(event) : undefined,
    radius: Math.max(9, clamp(point.scale, .64, 1.9) * 15),
    priority: node.id === selectedId ? 4 : node.id === hoverId ? 3 : event.is_starred ? 2 :
      level === 'detail' || group || event.salience_score >= (w < 600 ? .9 : .78) ? 1 + event.salience_score : 0,
  })), labelSize, { left: 6, right: w - 6, top: 6, bottom: h - 8 })
  const links = graph.edges.flatMap(edge => {
    const a = projected.get(edge.source), b = projected.get(edge.target)
    if (!a || !b || (group && (byId.get(edge.source)?.category !== group.category || byId.get(edge.target)?.category !== group.category))) return []
    return [{ edge, a, b, hot: edge === relation?.edge || focusId === edge.source || focusId === edge.target }]
  }).sort((a, b) => Number(a.hot) - Number(b.hot) || a.a.z + a.b.z - b.a.z - b.b.z)
  const neighbors = new Set<number>()
  graph.edges.forEach(edge => {
    if (edge.source === focusId) neighbors.add(edge.target)
    if (edge.target === focusId) neighbors.add(edge.source)
  })

  const updateView = useCallback((next: typeof HOME_VIEW) => {
    viewRef.current = next
    if (!redraw.current) redraw.current = requestAnimationFrame(() => {
      redraw.current = 0
      setView(viewRef.current)
    })
  }, [])
  const { interrupt } = useAtlasMotion(autoRotate && !selected && !relation && !edgeHint && hoverId === null && !interacting, dt => {
    const current = viewRef.current
    updateView({ ...current, orbit: rotateOrbit(current.orbit, dt, 0, .065) })
  })
  const takeControl = useCallback(() => { interrupt(); cancel(); onCameraInput() }, [interrupt, cancel, onCameraInput])

  useLayoutEffect(() => {
    const start = viewRef.current
    if (!selected) {
      lastFrame.current = null
      const previous = bookmark.current
      if (previous) {
        bookmark.current = null
        interrupt()
        run(t => updateView(between(start, previous, t)))
      }
      return
    }
    const id = selected.event_id
    if (!w || !h || (lastFrame.current?.id === id && lastFrame.current.w === w && lastFrame.current.h === h)) return
    const world = edits.get(id) ?? base.find(item => item.node.id === id)?.world
    if (!world) return
    lastFrame.current = { id, w, h }
    const overview = bookmark.current ?? start
    bookmark.current = overview
    const scale = projectPoint(relativeTo(world, overview.pivot), overview.orbit, 0, 0, 1, overview.zoom).scale
    const end: View = { orbit: start.orbit, zoom: clamp(Math.max(1.85, scale * 1.45), MIN_ZOOM, MAX_ZOOM),
      pivot: world, screen: w < 620 && h > w ? { x: .5, y: .33 } : { x: .38, y: .5 } }
    run(t => updateView(between(start, end, t)))
  }, [selected, w, h, edits, base, interrupt, run, updateView])

  const zoomBy = useCallback((factor: number) => {
    takeControl()
    const current = viewRef.current
    const zoom = clamp(current.zoom * factor, MIN_ZOOM, MAX_ZOOM)
    if (semanticLevel(zoom) === 'overview' && semanticLevel(current.zoom) !== 'overview') {
      bookmark.current = null; lastFrame.current = null
      onSelect(null); onGroup(null); setHoverId(null); setEdgeHint('')
      updateView({ ...HOME_VIEW, orbit: current.orbit, zoom })
    } else updateView({ ...current, zoom })
  }, [takeControl, updateView, onSelect, onGroup])
  function switchLevel(zoom: number) {
    takeControl()
    const current = viewRef.current
    if (semanticLevel(zoom) === 'detail') { updateView({ ...current, zoom }); return }
    bookmark.current = null; lastFrame.current = null
    onSelect(null); onGroup(null); setHoverId(null); setEdgeHint('')
    const end = { ...HOME_VIEW, orbit: current.orbit, zoom }
    run(t => updateView(between(current, end, t)))
  }
  function openGroup(category: StarCategory) {
    const members = base.filter(item => byId.get(item.node.id)?.category === category)
    if (!members.length) return
    takeControl()
    onSelect(null); onGroup(category); setHoverId(null); setEdgeHint('')
    const start = viewRef.current
    const pivot = { x: 0, y: 0, z: 0 }
    for (const member of members) {
      const point = edits.get(member.node.id) ?? member.world
      pivot.x += point.x / members.length; pivot.y += point.y / members.length; pivot.z += point.z / members.length
    }
    const end = { ...HOME_VIEW, pivot, orbit: start.orbit, zoom: 1.12 }
    run(t => updateView(between(start, end, t)))
  }
  function rotate(dx: number, dy: number) {
    takeControl()
    const current = viewRef.current
    updateView({ ...current, orbit: rotateOrbit(current.orbit, dx, dy, Math.PI / Math.max(180, radius * 1.2)) })
  }
  function reset() {
    takeControl()
    onGroup(null)
    bookmark.current = null
    lastFrame.current = null
    onSelect(null)
    contacts.current.clear()
    setInteracting(false)
    updateView(HOME_VIEW)
    setEdits(new Map())
    setHoverId(null)
    setEdgeHint('')
  }
  useEffect(() => () => { cancelAnimationFrame(redraw.current); redraw.current = 0 }, [])
  useLayoutEffect(() => {
    if (skyRef.current) drawAtlasSky(skyRef.current, view.orbit, view.zoom, w, h, radius)
  }, [view.orbit, view.zoom, w, h, radius])
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    function wheel(e: WheelEvent) {
      e.preventDefault()
      const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1)
      zoomBy(Math.exp(-clamp(pixels, -260, 260) * .0016))
    }
    svg.addEventListener('wheel', wheel, { passive: false })
    return () => svg.removeEventListener('wheel', wheel)
  }, [zoomBy])

  function localPoint(e: React.PointerEvent<SVGSVGElement>): Point {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }
  function start(e: React.PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || contacts.current.size >= 2) return
    takeControl()
    setInteracting(true)
    const p = localPoint(e)
    const hit = (e.target as Element).closest('[data-event-id]')
    const nodeId = hit ? Number(hit.getAttribute('data-event-id')) : null
    const edgeKey = (e.target as Element).closest('[data-relation]')?.getAttribute('data-relation')
    const edge = edgeKey ? edgesByKey.get(edgeKey) : undefined
    const category = (e.target as Element).closest('[data-star-group]')?.getAttribute('data-star-group') as StarCategory | undefined
    const star = nodeId === null ? undefined : projected.get(nodeId)
    contacts.current.set(e.pointerId, { ...p, start: p, nodeId, edge, category, depth: star?.z ?? 0,
      offset: { x: (star?.x ?? p.x) - p.x, y: (star?.y ?? p.y) - p.y }, moved: false })
    e.currentTarget.setPointerCapture(e.pointerId)
    if (contacts.current.size === 2) {
      // Both fingers are now a camera gesture, even if one started on a star.
      contacts.current.forEach(contact => { contact.moved = true; contact.nodeId = null })
      setHoverId(null)
      setEdgeHint('')
    }
  }
  function move(e: React.PointerEvent<SVGSVGElement>) {
    const contact = contacts.current.get(e.pointerId)
    if (!contact) return
    const p = localPoint(e)
    if (!contact.moved && Math.hypot(p.x - contact.start.x, p.y - contact.start.y) < (e.pointerType === 'touch' ? 8 : 4)) return
    const other = [...contacts.current].find(([id]) => id !== e.pointerId)?.[1]
    if (other) {
      const before = Math.hypot(contact.x - other.x, contact.y - other.y)
      const after = Math.hypot(p.x - other.x, p.y - other.y)
      if (before > 5 && after > 5) zoomBy(after / before)
    } else if (contact.nodeId !== null) {
      const id = contact.nodeId
      const current = viewRef.current
      const pos = dragPosition(p.x + contact.offset.x, p.y + contact.offset.y, contact.depth,
        current.orbit, w*current.screen.x, h*current.screen.y, radius, current.zoom)
      pos.x += current.pivot.x
      pos.y += current.pivot.y
      pos.z += current.pivot.z
      const length = Math.hypot(pos.x, pos.y, pos.z)
      if (length > 2) { pos.x *= 2 / length; pos.y *= 2 / length; pos.z *= 2 / length }
      setEdits(previous => new Map(previous).set(id, pos))
    } else rotate(p.x - contact.x, p.y - contact.y)
    if (!contact.moved) { setHoverId(null); setEdgeHint('') }
    contact.x = p.x
    contact.y = p.y
    contact.moved = true
  }
  function end(e: React.PointerEvent<SVGSVGElement>, cancelled = false) {
    const contact = contacts.current.get(e.pointerId)
    if (!contact) return
    contacts.current.delete(e.pointerId)
    if (!contacts.current.size) {
      setInteracting(false)
      interrupt()
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (!cancelled && !contact.moved) {
      if (contact.category) openGroup(contact.category)
      else if (contact.edge) onRelation(contact.edge)
      else onSelect(contact.nodeId)
    }
    setHoverId(null)
  }
  function keys(e: React.KeyboardEvent<SVGSVGElement>) {
    const step = radius * .11
    switch (e.key) {
      case 'ArrowLeft': rotate(-step, 0); break
      case 'ArrowRight': rotate(step, 0); break
      case 'ArrowUp': rotate(0, -step); break
      case 'ArrowDown': rotate(0, step); break
      case '+': case '=': zoomBy(1.2); break
      case '-': zoomBy(1 / 1.2); break
      case 'Home': reset(); break
      default: return
    }
    e.preventDefault()
  }
  return (
    <div ref={sceneRef} className="cc-orbit-scene" role="dialog" aria-modal="true" aria-label="全屏情景联想星图">
      <canvas ref={skyRef} className="cc-orbit-sky" aria-hidden="true" />
      <NeuralBackdrop variant="atlas" />
      <svg ref={svgRef} className="cc-orbit-map" width="100%" height="100%" tabIndex={0} role="group"
        aria-label="三维记忆星图，方向键旋转，Tab 选择星点或连线，回车查看" onKeyDown={keys}
        onPointerDown={start} onPointerMove={move} onPointerUp={end}
        onPointerCancel={e => end(e, true)} onLostPointerCapture={e => end(e, true)}>
        <defs>
          <radialGradient id={glowId}>
            <stop stopColor="#fff5cc" stopOpacity=".94" /><stop offset=".13" stopColor="#ffdfa3" stopOpacity=".75" />
            <stop offset=".41" stopColor="#e8b967" stopOpacity=".26" /><stop offset="1" stopColor="#d99451" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g aria-hidden="true" fill="none" stroke="#cbccd7" pointerEvents="none">
          <circle cx={cx} cy={cy} r={radius} strokeWidth=".7" opacity=".2" />
          <path d={`M${cx-7},${cy}h14 M${cx},${cy-7}v14`} strokeWidth=".8" opacity=".35" />
          {Array.from({ length: 72 }, (_, i) => <line key={i} x1={cx} x2={cx} y1={cy-radius}
            y2={cy-radius+(i%6 === 0 ? 7 : 2.5)} transform={`rotate(${i*5} ${cx} ${cy})`} strokeWidth=".75" opacity={i%6 === 0 ? .49 : .25} />)}
        </g>
        {level === 'overview' && <SemanticOverview groups={groups} positions={projected} edges={graph.edges} width={w} height={h} onOpen={openGroup} />}
        {level !== 'overview' && links.map(({ edge, a, b, hot }) => {
          const shared = edge.kind === 'keyword'
          const chosen = edge === relation?.edge
          const color = chosen ? '#9de1ff' : shared ? '#d3c7ff' : '#f4d396'
          const key = `${glowId}-link-${edge.source}-${edge.target}-${edge.kind}`
          const brightness = (z: number) => hot ? 1 : clamp(.65 + z * .38, .25, .94)
          return <g key={key}>
            <defs><linearGradient id={key} gradientUnits="userSpaceOnUse" x1={a.x} y1={a.y} x2={b.x} y2={b.y}>
              <stop stopColor={color} stopOpacity={brightness(a.z)} />
              <stop offset="1" stopColor={color} stopOpacity={brightness(b.z)} />
            </linearGradient></defs>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#080e1b" strokeWidth={hot ? 4.6 : 3.3} strokeOpacity=".72" pointerEvents="none" />
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={`url(#${key})`} strokeOpacity={(relation || focusId !== undefined) && !hot ? .3 : 1}
              strokeWidth={chosen ? 2.6 : hot ? 1.75 : clamp(1.05 + (a.z + b.z) * .12, .75, 1.45)} strokeDasharray={shared ? '3 5' : undefined} />
            <RelationLine edge={edge} a={a} b={b} source={byId.get(edge.source)!} target={byId.get(edge.target)!}
              selected={chosen} onHint={setEdgeHint} onActivate={onRelation} />
          </g>
        })}
        {level !== 'overview' && visibleStars.map(({ node, point, event }) => {
          const active = node.id === focusId || node.id === selectedId || node.id === relation?.edge.source || node.id === relation?.edge.target
          const label = labels.get(node.id)
          const core = (2.2 + 2.5 * clamp(event.memory_strength, 0, 1)) * clamp(point.scale, .64, 1.9)
          const extent = core * 3.1
          const color = event.is_starred ? '#e4c6ff' : '#fff0c2'
          return <g key={node.id} data-event-id={node.id} className="cc-memory-star" transform={`translate(${point.x} ${point.y})`}
            tabIndex={0} role="button" aria-label={`${event.time}，${node.label}，${event.app}`} aria-pressed={selectedId === node.id}
            opacity={!active && (relation || (focusId !== undefined && !neighbors.has(node.id))) ? .45 : clamp(.91 + point.z * .16, .67, 1)}
            onPointerEnter={e => { if (e.pointerType !== 'touch' && !contacts.current.size) setHoverId(node.id) }} onPointerLeave={() => setHoverId(null)}
            onFocus={() => setHoverId(node.id)} onBlur={() => setHoverId(null)}
            onClick={e => { if (e.detail === 0) onSelect(node.id) }}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(node.id) } }}>
            <circle r={Math.max(16, extent + 3)} fill="transparent" />
            <g pointerEvents="none">
              <circle className="cc-stellar-halo" r={core * 4.7} fill={`url(#${glowId})`} style={{ animationDelay: `${-(node.id % 11)*.47}s` }} />
              <SolidStar size={extent} eventId={node.id} orbit={view.orbit} active={active} starred={event.is_starred} />
              {(active || event.is_starred) && <circle r={extent + 3} fill="none" stroke={color} strokeOpacity=".72" strokeWidth="1" />}
              {label && <text className="cc-sky-label" x={label.x - point.x} y={label.y - point.y} fontFamily={STAR_LABEL_FONT} fontSize={labelSize}>{node.label}
                {level === 'detail' && <tspan x={label.x - point.x} dy={labelSize+3} className="cc-sky-label-detail"
                  fontSize={labelSize-1}>{eventDetailLabel(event)}</tspan>}</text>}
            </g>
          </g>
        })}
      </svg>
      <SemanticScale zoom={view.zoom} group={group} onChange={switchLevel} />
      <header className="cc-sky-header cc-orbit-header">
        <div><h2>情景联想星图</h2><p>{stars.length} 个记忆星点 · {graph.edges.length} 条关联</p></div>
        <div className="cc-sky-controls" role="group" aria-label="星图视角">
          <RotationButton enabled={autoRotate} onToggle={onToggleRotation} />
          <button type="button" title="缩小" aria-label="缩小" disabled={view.zoom <= MIN_ZOOM} onClick={() => zoomBy(1 / 1.2)}><Minus size={16} /></button>
          <button type="button" title="复位" aria-label="复位" onClick={reset}><RotateCcw size={15} /></button>
          <button type="button" title="放大" aria-label="放大" disabled={view.zoom >= MAX_ZOOM} onClick={() => zoomBy(1.2)}><Plus size={16} /></button>
          <button type="button" className="cc-sky-expand cc-orbit-exit" title="退出全屏" aria-label="退出全屏" onClick={onClose}><Minimize2 size={16} /><span>退出全屏</span></button>
        </div>
      </header>
      {edgeHint && !relation && hoverId === null && <div className="cc-edge-hint">{edgeHint}</div>}
      {relation && relationA && relationB ? <RelationCallout relation={relation} a={relationA} b={relationB}
        width={w} height={h} topInset={70} onJump={onJump} onClose={onCloseRelation} /> :
        selected && projected.has(selected.event_id) ? <AnchoredGraphCard event={selected} orbit={view.orbit}
        mock={mock} playback={playback} onReplay={onReplay} replayLabel={replayLabel}
        anchor={projected.get(selected.event_id)!} width={w} height={h} topInset={70}
        onClose={() => onSelect(null)} onJump={onJump} /> :
        <footer className="cc-sky-footer cc-orbit-footer">
          <div className="cc-sky-key"><span><i />因果与时序</span><span><i />共享关键词</span></div>
          <span>拖动环视 · <span className="hidden sm:inline">拖动星点调位 · </span>滚轮或双指缩放 · 点线追问关系</span>
        </footer>}
    </div>
  )
}
