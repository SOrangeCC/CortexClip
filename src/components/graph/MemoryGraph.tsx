import { useEffect, useMemo, useRef, useState } from 'react'
import type { GraphData, MemoryEvent } from '../../types'
import { api } from '../../api/client'
import { useSize } from '../../lib/useSize'
import { APP_COLOR, C, clamp } from '../../lib/theme'
import { GraphCard } from './GraphCard'
import { useForceLayout } from './useForceLayout'

interface Props {
  events: MemoryEvent[]
  selectedId: number | null
  onSelect: (id: number | null) => void
  onJump: (id: number) => void
}

interface View {
  k: number
  tx: number
  ty: number
}

type Drag = { kind: 'node'; id: number; moved: boolean } | { kind: 'pan'; sx: number; sy: number; tx: number; ty: number } | null

const K_MIN = 0.5
const K_MAX = 2.6
const edgeColor = (kind: 'keyword' | 'causal') => (kind === 'causal' ? C.coral : C.cyan)

export function MemoryGraph({ events, selectedId, onSelect, onJump }: Props) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const [graph, setGraph] = useState<GraphData>({ nodes: [], edges: [] })
  const [view, setView] = useState<View>({ k: 1, tx: 0, ty: 0 })
  const [hoverId, setHoverId] = useState<number | null>(null)
  const dragRef = useRef<Drag>(null)
  const idKey = events.map((e) => e.event_id).join(',')

  useEffect(() => {
    let alive = true
    void api.graph().then((g) => alive && setGraph(g))
    return () => {
      alive = false
    }
  }, [idKey])

  const byId = useMemo(() => new Map(events.map((e) => [e.event_id, e])), [events])
  const { nodes, drag, release, wake } = useForceLayout(graph.nodes, graph.edges, w, h)
  const pos = new Map(nodes.map((n) => [n.id, n]))
  const selected = selectedId !== null ? byId.get(selectedId) ?? null : null
  const focusId = hoverId ?? selectedId
  const toWorld = (cx: number, cy: number) => {
    const rect = ref.current?.getBoundingClientRect()
    const x = cx - (rect?.left ?? 0)
    const y = cy - (rect?.top ?? 0)
    return { x: (x - view.tx) / view.k, y: (y - view.ty) / view.k }
  }

  const onNodeDown = (e: React.PointerEvent, id: number) => {
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    dragRef.current = { kind: 'node', id, moved: false }
  }

  const onBgDown = (e: React.PointerEvent) => {
    dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, tx: view.tx, ty: view.ty }
  }

  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d) return
    if (d.kind === 'node') {
      d.moved = true
      const p = toWorld(e.clientX, e.clientY)
      drag(d.id, p.x, p.y)
    } else {
      setView((v) => ({ ...v, tx: d.tx + e.clientX - d.sx, ty: d.ty + e.clientY - d.sy }))
    }
  }

  const onUp = () => {
    const d = dragRef.current
    if (d?.kind === 'node') {
      release(d.id)
      if (!d.moved) onSelect(d.id)
    } else if (d?.kind === 'pan' && Math.abs(d.tx - view.tx) + Math.abs(d.ty - view.ty) < 3) {
      onSelect(null)
    }
    dragRef.current = null
  }

  const onWheel = (e: React.WheelEvent) => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    setView((v) => {
      const k = clamp(v.k * (e.deltaY < 0 ? 1.1 : 0.9), K_MIN, K_MAX)
      const r = k / v.k
      return { k, tx: mx - (mx - v.tx) * r, ty: my - (my - v.ty) * r }
    })
  }

  const zoomBy = (f: number) => setView((v) => ({ ...v, k: clamp(v.k * f, K_MIN, K_MAX) }))
  const reset = () => {
    setView({ k: 1, tx: 0, ty: 0 })
    wake(0.8)
  }
  const touching = (e: { source: number; target: number }) => focusId !== null && (e.source === focusId || e.target === focusId)

  return (
    <div ref={ref} className="relative h-full w-full overflow-hidden rounded-xl">
      {w > 0 && h > 0 && (
        <svg width={w} height={h} className="absolute inset-0 touch-none select-none" onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp} onWheel={onWheel}>
          <rect width={w} height={h} fill="transparent" onPointerDown={onBgDown} className="cursor-grab" />
          <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
            {graph.edges.map((e) => {
              const a = pos.get(e.source)
              const b = pos.get(e.target)
              if (!a || !b) return null
              const hot = touching(e)
              const color = edgeColor(e.kind)
              const mx = (a.x + b.x) / 2
              const my = (a.y + b.y) / 2
              return (
                <g key={`${e.source}-${e.target}`} pointerEvents="none">
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={hot ? 1.6 : 1} strokeOpacity={hot ? 0.9 : 0.32} strokeDasharray={e.kind === 'causal' ? '6 5' : undefined} className={e.kind === 'causal' ? 'flow-dash' : ''} />
                  {hot && (
                    <g transform={`translate(${mx} ${my})`}>
                      <rect x={-e.label.length * 3.7 - 8} y="-10" width={e.label.length * 7.4 + 16} height="20" rx="10" style={{ fill: 'var(--pop)' }} fillOpacity="0.94" stroke={C.edge} strokeOpacity="0.16" strokeWidth="0.5" />
                      <text textAnchor="middle" y="4" fontSize="10.5" className="fill-label">{e.label}</text>
                    </g>
                  )}
                </g>
              )
            })}
            {nodes.map((n, i) => {
              const ev = byId.get(n.id)
              if (!ev) return null
              const strength = ev.memory_strength
              const color = ev.is_starred ? C.violet : APP_COLOR[n.app]
              const r = 8 + strength * 17
              const active = n.id === selectedId
              const dim = focusId !== null && n.id !== focusId && !graph.edges.some((e) => touching(e) && (e.source === n.id || e.target === n.id))
              const dur = `${3.2 + (i % 4) * 0.6}s`
              return (
                <g key={n.id} transform={`translate(${n.x} ${n.y})`} style={{ opacity: dim ? 0.36 : 1, transition: 'opacity .25s' }} className="cursor-pointer" onPointerDown={(e) => onNodeDown(e, n.id)} onMouseEnter={() => setHoverId(n.id)} onMouseLeave={() => setHoverId(null)}>
                  <circle r={r + 6} fill={color} fillOpacity={0.05 + strength * 0.1}>
                    <animate attributeName="r" values={`${r + 4};${r + 9};${r + 4}`} dur={dur} repeatCount="indefinite" />
                  </circle>
                  {active && <circle r={r + 6} fill="none" stroke={C.edge} strokeOpacity="0.6" strokeWidth="1" strokeDasharray="3 4" className="flow-dash" />}
                  <circle r={r} fill={color} fillOpacity={0.2 + strength * 0.55} stroke={color} strokeOpacity={0.5 + strength * 0.5} strokeWidth="0.8" />
                  <text textAnchor="middle" y="3.5" fontSize="10" fontWeight="600" className="fill-label" fillOpacity={0.6 + strength * 0.4} pointerEvents="none">
                    {n.id}
                  </text>
                  <text textAnchor="middle" y={r + 15} fontSize="10.5" className="fill-label" fillOpacity={0.55 + strength * 0.45} pointerEvents="none">
                    {n.label}
                  </text>
                  <text textAnchor="middle" y={r + 27} fontSize="9.5" pointerEvents="none" className="fill-label2 tabular-nums">
                    {ev.time.slice(0, 5)}
                  </text>
                  {ev.is_starred && (
                    <svg x={-5.5} y={-r - 16} width="11" height="11" viewBox="0 0 24 24" pointerEvents="none">
                      <path d="M12 2.5l2.9 6.1 6.6.9-4.8 4.6 1.2 6.6L12 17.4l-5.9 3.3 1.2-6.6L2.5 9.5l6.6-.9z" fill={C.violet} />
                    </svg>
                  )}
                </g>
              )
            })}
          </g>
        </svg>
      )}

      <div className="pointer-events-none absolute left-4 top-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        {(Object.entries(APP_COLOR) as Array<[string, string]>).map(([app, c]) => (
          <span key={app} className="flex items-center gap-1.5 text-[11px] text-label2">
            <i className="h-2 w-2 rounded-full" style={{ background: c }} />
            {app}
          </span>
        ))}
        <span className="flex items-center gap-1.5 text-[11px] text-label2">
          <i className="h-2 w-2 rounded-full" style={{ background: C.violet }} />
          星标巩固
        </span>
      </div>
      <div className="pointer-events-none absolute right-4 top-3 text-right text-[11px] leading-relaxed text-label2">
        <div><i className="mr-1.5 inline-block w-4 border-t border-cyanx align-middle" />共享关键词</div>
        <div><i className="mr-1.5 inline-block w-4 border-t border-dashed border-coral align-middle" />因果排查链</div>
      </div>
      <div className="glass-strong absolute right-4 top-16 flex flex-col overflow-hidden rounded-[10px]">
        {[['＋', () => zoomBy(1.2), '放大'], ['－', () => zoomBy(1 / 1.2), '缩小'], ['⟲', reset, '复位']].map(([t, fn, tip]) => (
          <button key={String(tip)} title={String(tip)} onClick={fn as () => void} className="flex h-8 w-8 items-center justify-center text-[14px] text-label transition-colors hover:bg-fill [&:not(:first-child)]:border-t [&:not(:first-child)]:border-sep">
            {String(t)}
          </button>
        ))}
      </div>
      {!selected && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 text-[11px] text-label2">
          拖动节点 · 滚轮缩放 · 点击节点查看记忆卡 · 节点大小与亮度 = 记忆强度
        </div>
      )}
      {selected && <GraphCard event={selected} onJump={onJump} onClose={() => onSelect(null)} />}
    </div>
  )
}
