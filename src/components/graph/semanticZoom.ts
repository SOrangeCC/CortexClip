import type { GraphNode, MemoryEvent } from '../../types'

export interface SemanticGroup {
  category: MemoryEvent['category']
  label: string
  color: string
  ids: number[]
}

const categories = [
  { category: 'code', label: '代码与调试', color: '#a9baff' },
  { category: 'doc', label: '阅读与查阅', color: '#edca88' },
  { category: 'video', label: '影音活动', color: '#c4a2ed' },
  { category: 'idle', label: '休息与切换', color: '#8fcfc8' },
] as const

export function semanticLevel(zoom: number) {
  if (zoom <= .8) return 'overview'
  return zoom >= 1.5 ? 'detail' : 'events'
}

export function buildSemanticGroups(events: MemoryEvent[], nodes: GraphNode[]): SemanticGroup[] {
  const plotted = new Set(nodes.map(node => node.id))
  return categories.map(category => ({
    ...category,
    ids: events.filter(event => event.category === category.category && plotted.has(event.event_id)).map(event => event.event_id),
  })).filter(group => group.ids.length > 0)
}

export function eventDetailLabel(event: MemoryEvent) {
  return `${event.time} · ${event.app}`
}
