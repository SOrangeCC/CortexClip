import type { GraphEdge, MemoryEvent } from '../types'
import { timeToSec } from './time'

export interface GraphRelation {
  title: string
  first: MemoryEvent
  second: MemoryEvent
  sharedKeywords: string[]
  questions: { label: string; answer: string }[]
}

function clockInterval(events: readonly MemoryEvent[]) {
  // The API supplies local clock readings in capture order. Include observed
  // midnight rollovers between endpoints. Full dates are unavailable.
  let previous = timeToSec(events[0].time)
  let seconds = 0
  for (const event of events.slice(1)) {
    const next = timeToSec(event.time)
    seconds += (next - previous + 86400) % 86400
    previous = next
  }
  if (!Number.isFinite(seconds)) return ''
  if (!seconds) return '同一秒'
  const hours = Math.floor(seconds / 3600)
  const mins = Math.floor(seconds % 3600 / 60)
  const secs = seconds % 60
  return [hours && `${hours} 小时`, mins && `${mins} 分`, secs && `${secs} 秒`].filter(Boolean).join(' ')
}

export function describeGraphRelation(edge: GraphEdge, events: readonly MemoryEvent[]): GraphRelation | null {
  const sourceIndex = events.findIndex(event => event.event_id === edge.source)
  const targetIndex = events.findIndex(event => event.event_id === edge.target)
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return null
  const start = Math.min(sourceIndex, targetIndex), end = Math.max(sourceIndex, targetIndex)
  const first = events[start], second = events[end]
  const normalize = (word: string) => word.trim().toLowerCase()
  const otherKeywords = new Set(second.keywords.map(normalize))
  const common = new Map<string, string>()
  for (const keyword of first.keywords) {
    const key = normalize(keyword)
    if (key && otherKeywords.has(key) && !common.has(key)) common.set(key, keyword.trim())
  }
  const sharedKeywords = Array.from(common.values())
  const quotedWords = sharedKeywords.map(word => `「${word}」`).join('、')
  const labelTerm = edge.label.match(/^(?:共享关键词\s*[:：·]|时序相邻\s*·)\s*(.+)$/)?.[1]
  let title: string
  let reason: string
  if (edge.kind === 'keyword' || labelTerm) {
    title = edge.kind === 'keyword' ? '共享关键词' : '相邻记录中的共同线索'
    const term = labelTerm ? `「${common.get(normalize(labelTerm)) ?? labelTerm}」` : quotedWords
    const evidence = term ? `图谱用${term}连接这两条记录。` : '图谱将这两条记录标为关键词关联。'
    reason = edge.kind === 'keyword' ? evidence : `它们在采集顺序上相邻。${evidence}`
  } else {
    title = '时间相邻'
    reason = '图谱按采集顺序把相邻的两条记录连在一起。这条线提供的是时间线索。'
  }
  const interval = clockInterval(events.slice(start, end + 1))
  const timing = interval === '同一秒' ? '两条记录的钟点相同。'
    : interval ? `按记录中的钟点推算，两个起点相隔 ${interval}。` : ''
  const firstText = first.summary.trim() || first.window_title.trim() || first.app
  const secondText = second.summary.trim() || second.window_title.trim() || second.app
  const between = end - start - 1
  return {
    title, first, second, sharedKeywords,
    questions: [
      { label: '为什么相连？', answer: reason },
      { label: '分别记录了什么？', answer: `${first.time} · ${firstText}\n\n${second.time} · ${secondText}` },
      { label: '时间上相隔多久？', answer: `${first.time} 在前，${second.time} 在后。${timing}${between ? `中间还有 ${between} 条记录。` : '两条记录在时间轴上相邻。'}` },
    ],
  }
}
