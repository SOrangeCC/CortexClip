import type { GraphData, MemoryEvent } from '../types'

export interface ReplayStep { event: MemoryEvent; label: string }

const MAX_STATIONS = 8

export function buildReplayPath(
  events: MemoryEvent[], graph: GraphData, selectedId: number | null,
): ReplayStep[] {
  if (selectedId === null) return []
  const labels = new Map(graph.nodes.map(node => [node.id, node.label]))
  // The API orders the timeline by capture timestamp, including sessions that
  // cross midnight. A displayed HH:mm:ss or an event ID cannot replace that order.
  const eligible = events.filter(event => labels.has(event.event_id) && event.category !== 'idle')
  const order = new Map(eligible.map((event, i) => [event.event_id, i]))
  if (!order.has(selectedId)) return []
  const links = new Map(eligible.map(event => [event.event_id, [] as number[]]))
  for (const edge of graph.edges) {
    const source = links.get(edge.source), target = links.get(edge.target)
    if (!source || !target || edge.source === edge.target) continue
    // The live API also calls plain chronological neighbors "causal". Only
    // take such an edge when the API recorded a shared keyword on it.
    if (edge.kind !== 'keyword' && !edge.label.startsWith('时序相邻 · ')) continue
    source.push(edge.target)
    target.push(edge.source)
  }

  function walk(start: number, direction: number) {
    const result: number[] = []
    let current = start
    while (result.length < MAX_STATIONS - 1) {
      const pos = order.get(current)!
      const candidates = links.get(current)!.filter(link => direction * (order.get(link)! - pos) > 0)
      candidates.sort((a, b) => direction * (order.get(a)! - order.get(b)!))
      if (!candidates.length) break
      current = candidates[0]
      result.push(current)
    }
    return result
  }

  const before = walk(selectedId, -1), after = walk(selectedId, 1)
  if (!before.length && !after.length) return []
  const spare = MAX_STATIONS - 1
  const left = Math.min(before.length, Math.max(Math.floor(spare / 2), spare - after.length))
  const ids = [...before.slice(0, left).reverse(), selectedId, ...after.slice(0, spare - left)]
  return ids.map(id => ({ event: eligible[order.get(id)!], label: labels.get(id)! }))
}
