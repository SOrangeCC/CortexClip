import type { GraphData, GraphEdge, GraphNode, MemoryEvent } from '../types'
import { KIND_LABEL } from './theme'

// 因果排查链：有明确前因后果的事件对（仅当两端事件都仍存在时生效）
const CAUSAL: Array<[number, number]> = [
  [1, 2],
  [2, 3],
  [3, 8],
  [5, 8],
  [8, 9],
  [9, 10],
  [10, 11],
  [11, 12],
]

const MAX_KEYWORD_FANOUT = 4

export function buildGraph(events: MemoryEvent[]): GraphData {
  const sorted = [...events].sort((a, b) => a.event_id - b.event_id)
  const ids = new Set(sorted.map((e) => e.event_id))
  const edges: GraphEdge[] = []
  const seen = new Set<string>()

  const add = (s: number, t: number, label: string, kind: GraphEdge['kind']) => {
    if (s === t || !ids.has(s) || !ids.has(t)) return
    const key = s < t ? `${s}-${t}` : `${t}-${s}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({ source: s, target: t, label, kind })
  }

  CAUSAL.forEach(([s, t]) => add(s, t, '因果排查链', 'causal'))

  // 共享关键词：同一关键词只出现在 2~4 个事件时，按时间顺序串联，避免出现全连接团
  const byKeyword = new Map<string, number[]>()
  sorted.forEach((e) =>
    e.keywords.forEach((kw) => {
      const list = byKeyword.get(kw) ?? []
      list.push(e.event_id)
      byKeyword.set(kw, list)
    }),
  )
  byKeyword.forEach((list, kw) => {
    if (list.length < 2 || list.length > MAX_KEYWORD_FANOUT) return
    for (let i = 0; i < list.length - 1; i++) add(list[i], list[i + 1], `共享关键词: ${kw}`, 'keyword')
  })

  // 孤立节点（如桌面空闲、切歌、新采集的事件）按时序与前一事件相连
  const degree = new Map<number, number>()
  edges.forEach((ed) => {
    degree.set(ed.source, (degree.get(ed.source) ?? 0) + 1)
    degree.set(ed.target, (degree.get(ed.target) ?? 0) + 1)
  })
  sorted.forEach((e, i) => {
    if (i === 0 || (degree.get(e.event_id) ?? 0) > 0) return
    add(sorted[i - 1].event_id, e.event_id, e.event_id > 12 ? '时序因果链' : '时序相邻', 'causal')
  })

  const nodes: GraphNode[] = sorted.map((e) => ({
    id: e.event_id,
    label: KIND_LABEL[e.kind],
    app: e.app,
    memory_strength: e.memory_strength,
  }))
  return { nodes, edges }
}
