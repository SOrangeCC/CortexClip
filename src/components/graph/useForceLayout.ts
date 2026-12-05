import { useCallback, useEffect, useRef, useState } from 'react'
import type { GraphEdge, GraphNode } from '../../types'

export interface SimNode extends GraphNode {
  x: number
  y: number
  vx: number
  vy: number
  fixed: boolean
}

const ITER_COOLDOWN = 0.992
const MIN_ALPHA = 0.02
export const CHART_SIZE = 640
const CENTER = CHART_SIZE / 2
const NODE_LIMIT = CENTER * .83

export function initialChartPosition(index: number, count: number) {
  const angle = index * Math.PI * (3 - Math.sqrt(5)) - 1.1
  const radius = NODE_LIMIT * Math.sqrt((index + .5) / count)
  return { x: CENTER + Math.cos(angle) * radius, y: CENTER + Math.sin(angle) * radius }
}

function keepInside(n: SimNode) {
  const dx = n.x - CENTER, dy = n.y - CENTER
  const distance = Math.hypot(dx, dy)
  if (distance <= NODE_LIMIT) return
  n.x = CENTER + dx / distance * NODE_LIMIT
  n.y = CENTER + dy / distance * NODE_LIMIT
  n.vx = 0
  n.vy = 0
}

// 轻量力导向布局：节点互斥 + 边弹簧 + 向中心的弱引力。拖拽时固定节点并唤醒仿真
export function useForceLayout(nodes: GraphNode[], edges: GraphEdge[], active = true) {
  const simRef = useRef<SimNode[]>([])
  const alphaRef = useRef(1)
  const [, bump] = useState(0)

  useEffect(() => {
    const prev = new Map(simRef.current.map((n) => [n.id, n]))
    simRef.current = nodes.map((n, i) => {
      const old = prev.get(n.id)
      if (old) return { ...old, ...n }
      return { ...n, ...initialChartPosition(i, nodes.length), vx: 0, vy: 0, fixed: false }
    })
    alphaRef.current = 1
  }, [nodes])

  useEffect(() => {
    if (!active) return
    let raf = 0
    const step = () => {
      const list = simRef.current
      const alpha = alphaRef.current
      if (alpha > MIN_ALPHA && list.length) {
        const idx = new Map(list.map((n) => [n.id, n]))
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const a = list[i]
            const b = list[j]
            let dx = b.x - a.x
            let dy = b.y - a.y
            const d2 = Math.max(80, dx * dx + dy * dy)
            const d = Math.sqrt(d2)
            const f = (5200 / d2) * alpha
            dx /= d
            dy /= d
            a.vx -= dx * f
            a.vy -= dy * f
            b.vx += dx * f
            b.vy += dy * f
          }
        }
        edges.forEach((e) => {
          const a = idx.get(e.source)
          const b = idx.get(e.target)
          if (!a || !b) return
          const dx = b.x - a.x
          const dy = b.y - a.y
          const d = Math.max(1, Math.hypot(dx, dy))
          const f = (d - 132) * 0.012 * alpha
          a.vx += (dx / d) * f
          a.vy += (dy / d) * f
          b.vx -= (dx / d) * f
          b.vy -= (dy / d) * f
        })
        list.forEach((n) => {
          n.vx += (CENTER - n.x) * 0.0016 * alpha
          n.vy += (CENTER - n.y) * 0.0016 * alpha
          if (!n.fixed) {
            n.vx *= 0.82
            n.vy *= 0.82
            n.x += n.vx
            n.y += n.vy
            keepInside(n)
          }
        })
        alphaRef.current = alpha * ITER_COOLDOWN
        bump((v) => v + 1)
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [edges, active])

  const wake = useCallback((a = 0.5) => {
    alphaRef.current = Math.max(alphaRef.current, a)
  }, [])

  const drag = useCallback(
    (id: number, x: number, y: number) => {
      const n = simRef.current.find((s) => s.id === id)
      if (!n) return
      n.x = x
      n.y = y
      n.vx = 0
      n.vy = 0
      n.fixed = true
      keepInside(n)
      wake(0.35)
    },
    [wake],
  )

  const release = useCallback((id: number) => {
    const n = simRef.current.find((s) => s.id === id)
    if (n) n.fixed = false
  }, [])

  return { nodes: simRef.current, drag, release, wake }
}
