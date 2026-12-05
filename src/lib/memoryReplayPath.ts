import type { GraphData, MemoryEvent } from '../types'

export interface ReplayStep { event: MemoryEvent; label: string }

// The recorded CUDA example includes two distinct failures. Keep the change
// that triggered the second one and its verification in the main walkthrough.
const CUDA_STATIONS = new Set([2, 3, 8, 9, 10, 11, 12])
const CUDA_CONTEXT = new Set([1, 4, 5, ...CUDA_STATIONS])
const MAX_STATIONS = 8

interface Link { id: number; diagnosis: boolean }

export function buildReplayPath(
  events: MemoryEvent[], graph: GraphData, selectedId: number | null, mock: boolean,
): ReplayStep[] {
  if (selectedId === null) return []
  const labels = new Map(graph.nodes.map(node => [node.id, node.label]))
  const curated = mock && CUDA_CONTEXT.has(selectedId)
  // The API orders the timeline by capture timestamp, including sessions that
  // cross midnight. A displayed HH:mm:ss or an event ID cannot replace that order.
  const eligible = events.filter(event => labels.has(event.event_id) && event.category !== 'idle' &&
    (!curated || CUDA_STATIONS.has(event.event_id) || event.event_id === selectedId))
  const order = new Map(eligible.map((event, i) => [event.event_id, i]))
  if (!order.has(selectedId)) return []
  const links = new Map(eligible.map(event => [event.event_id, [] as Link[]]))
  for (const edge of graph.edges) {
    const source = links.get(edge.source), target = links.get(edge.target)
    if (!source || !target || edge.source === edge.target) continue
    const diagnosis = mock && edge.kind === 'causal' && edge.label === '因果排查链'
    // The live API also calls plain chronological neighbors "causal". Only
    // take such an edge when the API recorded a shared keyword on it.
    if (!diagnosis && edge.kind !== 'keyword' && !edge.label.startsWith('时序相邻 · ')) continue
    source.push({ id: edge.target, diagnosis })
    target.push({ id: edge.source, diagnosis })
  }

  function walk(start: number, direction: number) {
    const result: number[] = []
    let current = start
    while (result.length < MAX_STATIONS - 1) {
      const pos = order.get(current)!
      const candidates = links.get(current)!.filter(link => direction * (order.get(link.id)! - pos) > 0)
      // Prefer the explicit troubleshooting chain, then the nearest linked
      // station in timeline order. Every consecutive pair has an actual edge.
      candidates.sort((a, b) => Number(b.diagnosis) - Number(a.diagnosis) ||
        direction * (order.get(a.id)! - order.get(b.id)!))
      if (!candidates.length) break
      current = candidates[0].id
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
