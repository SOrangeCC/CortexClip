import type { EventKind, MemoryEvent } from '../types'
import { C } from './theme'

export interface AttentionItem {
  topic: string
  color: string
  base: number
  value: number
  starredCount: number
}

interface TopicDef {
  topic: string
  color: () => string
  base: number
  kinds: EventKind[]
}

const TOPICS: TopicDef[] = [
  { topic: '代码报错', color: () => C.coral, base: 92, kinds: ['traceback', 'traceback2'] },
  { topic: '技术文档', color: () => C.blue, base: 78, kinds: ['issue', 'docs'] },
  { topic: '视频教程', color: () => C.pink, base: 65, kinds: ['video'] },
  { topic: '参数调优', color: () => C.emerald, base: 52, kinds: ['edit', 'scale', 'run', 'success'] },
  { topic: '论文精读', color: () => C.violet, base: 38, kinds: ['paper'] },
]

// 每次星标巩固都会强化对应主题的注意力偏好（突触强化）
export const computeAttention = (events: MemoryEvent[]): AttentionItem[] =>
  TOPICS.map((t) => {
    const starredCount = events.filter((e) => e.is_starred && t.kinds.includes(e.kind)).length
    return {
      topic: t.topic,
      get color() {
        return t.color()
      },
      base: t.base,
      starredCount,
      value: Math.min(99, t.base + starredCount * 4),
    }
  })

export const topicOfKind = (kind: EventKind): string | null =>
  TOPICS.find((t) => t.kinds.includes(kind))?.topic ?? null
