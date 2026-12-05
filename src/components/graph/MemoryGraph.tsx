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
const EDGE_COLOR = { keyword: C.cyan, causal: '#FB7185' } as const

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
          <defs>
            <filter id="gGlow" x="-100%" y="-100%" width="300%" height="300%">
              <feGaussianBlur stdDeviation="7" />
            </filter>
          </defs>
          <rect width={w} height={h} fill="transparent" onPointerDown={onBgDown} className="cursor-grab" />
          <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
            {graph.edges.map((e) => {
              const a = pos.get(e.source)
              const b = pos.get(e.target)
              if (!a || !b) return null
              const hot = touching(e)
              const color = EDGE_COLOR[e.kind]
              const mx = (a.x + b.x) / 2
              const my = (a.y + b.y) / 2
              return (
                <g key={`${e.source}-${e.target}`} pointerEvents="none">
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={hot ? 5 : 3} strokeOpacity={hot ? 0.28 : 0.1} filter="url(#gGlow)" />
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={hot ? 1.8 : 1.1} strokeOpacity={hot ? 0.95 : 0.4} strokeDasharray={e.kind === 'causal' ? '6 5' : undefined} className={e.kind === 'causal' ? 'flow-dash' : ''} />
                  {hot && (
                    <g transform={`translate(${mx} ${my})`}>
                      <rect x={-e.label.length * 3.7 - 8} y="-10" width={e.label.length * 7.4 + 16} height="20" rx="10" fill="#0D1322" fillOpacity="0.92" stroke={color} strokeOpacity="0.7" />
                      <text textAnchor="middle" y="4" fontSize="10.5" fill={color}>{e.label}</text>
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
              return (
                <g key={n.id} transform={`translate(${n.x} ${n.y})`} style={{ opacity: dim ? 0.38 : 1, transition: 'opacity .25s' }} className="cursor-pointer" onPointerDown={(e) => onNodeDown(e, n.id)} onMouseEnter={() => setHoverId(n.id)} onMouseLeave={() => setHoverId(null)}>
                  <circle r={r + 12} fill={color} opacity={0.12 + strength * 0.4} filter="url(#gGlow)">
                    <animate attributeName="r" values={`${r + 9};${r + 15};${r + 9}`} dur={`${3 + (i % 4) * 0.55}s`} repeatCount="indefinite" />
                    <animate attributeName="opacity" values={`${0.1 + strength * 0.3};${0.18 + strength * 0.5};${0.1 + strength * 0.3}`} dur={`${3 + (i % 4) * 0.55}s`} repeatCount="indefinite" />
                  </circle>
                  {active && <circle r={r + 6} fill="none" stroke={color} strokeWidth="1.6" strokeDasharray="4 4" className="flow-dash" />}
                  <circle r={r} fill={color} fillOpacity={0.18 + strength * 0.62} stroke={color} strokeWidth={ev.is_starred ? 2.6 : 1.6} strokeOpacity={0.45 + strength * 0.55} />
                  <text textAnchor="middle" y="3.5" fontSize="10" fontWeight="700" fill="#F8FAFC" fillOpacity={0.55 + strength * 0.45} pointerEvents="none">
                    {n.id}
                  </text>
                  <text textAnchor="middle" y={r + 15} fontSize="10.5" fill="#CBD5E1" fillOpacity={0.55 + strength * 0.45} pointerEvents="none">
                    {n.label}
                  </text>
                  <text textAnchor="middle" y={r + 27} fontSize="9" fill="#64748B" pointerEvents="none" className="font-mono">
                    {ev.time.slice(0, 5)}
                  </text>
                  {ev.is_starred && (
                    <text textAnchor="middle" y={-r - 6} fontSize="11" pointerEvents="none">⭐</text>
                  )}
                </g>
              )
            })}
          </g>
        </svg>
      )}

      <div className="pointer-events-none absolute left-4 top-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        {(Object.entries(APP_COLOR) as Array<[string, string]>).map(([app, c]) => (
          <span key={app} className="flex items-center gap-1.5 text-[10.5px] text-slate-400">
            <i className="h-2 w-2 rounded-full" style={{ background: c, boxShadow: `0 0 6px ${c}` }} />
            {app}
          </span>
        ))}
        <span className="flex items-center gap-1.5 text-[10.5px] text-slate-400">
          <i className="h-2 w-2 rounded-full" style={{ background: C.violet, boxShadow: `0 0 6px ${C.violet}` }} />
          星标巩固
        </span>
      </div>
      <div className="pointer-events-none absolute right-4 top-3 text-right text-[10.5px] leading-relaxed text-slate-500">
        <div><i className="mr-1.5 inline-block w-4 border-t border-cyanx align-middle" />共享关键词</div>
        <div><i className="mr-1.5 inline-block w-4 border-t border-dashed border-rose-400 align-middle" />因果排查链</div>
      </div>
      <div className="absolute right-4 top-16 flex flex-col gap-1.5">
        {[['＋', () => zoomBy(1.2), '放大'], ['－', () => zoomBy(1 / 1.2), '缩小'], ['⟲', reset, '复位']].map(([t, fn, tip]) => (
          <button key={String(tip)} title={String(tip)} onClick={fn as () => void} className="glass flex h-7 w-7 items-center justify-center rounded-lg text-[13px] text-slate-300 hover:border-cyanx/50 hover:text-cyanx">
            {String(t)}
          </button>
        ))}
      </div>
      {!selected && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 text-[11px] text-slate-500">
          拖动节点 · 滚轮缩放 · 点击节点查看记忆卡 · 节点大小与亮度 = 记忆强度
        </div>
      )}
      {selected && <GraphCard event={selected} onJump={onJump} onClose={() => onSelect(null)} />}
    </div>
  )
}
