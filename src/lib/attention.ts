import type { MemoryEvent } from '../types'
import { APP_COLOR, C } from './theme'

export interface AttentionItem {
  topic: string
  color: string
  value: number
  starredCount: number
}

export function computeAttention(events: MemoryEvent[]): AttentionItem[] {
  const apps = new Map<string, { count: number; starred: number }>()
  for (const event of events) {
    const item = apps.get(event.app) ?? { count: 0, starred: 0 }
    item.count++
    if (event.is_starred) item.starred++
    apps.set(event.app, item)
  }
  return Array.from(apps, ([app, item]) => ({
    topic: app,
    get color() { return APP_COLOR[app] || C.cyan },
    value: 100 * item.count / events.length,
    starredCount: item.starred,
  })).sort((a, b) => b.value - a.value)
}
