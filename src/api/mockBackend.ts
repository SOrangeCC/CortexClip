import type { ConsolidateResult, GraphData, MemoryEvent, ProactiveHint, RecallResult, StarResult } from '../types'
import { cloneGolden, DEJAVU_SOURCE_ID, DEJAVU_TARGET_ID } from '../data/goldenEvents'
import { LIVE_POOL } from '../data/livePool'
import { buildConsolidation } from '../lib/consolidate'
import { buildGraph } from '../lib/graph'
import { localRecall } from '../lib/recall'
import { minutesBetween, secToTime, timeToSec } from '../lib/time'

// 本地模拟后端：与 FastAPI 契约一一对应，状态保存在内存中
let store: MemoryEvent[] = cloneGolden()
let liveCursor = 0
let nextId = 13

const snapshot = (): MemoryEvent[] =>
  store.map((e) => ({ ...e, keywords: [...e.keywords], asr: e.asr.map((a) => ({ ...a })), breakdown: { ...e.breakdown } }))

const similarity = (id: number): { target: MemoryEvent; value: number } | null => {
  const cur = store.find((e) => e.event_id === id)
  if (!cur) return null
  if (id === DEJAVU_SOURCE_ID) {
    const target = store.find((e) => e.event_id === DEJAVU_TARGET_ID)
    return target ? { target, value: 0.89 } : null
  }
  if (cur.kind !== 'traceback' && cur.kind !== 'traceback2') return null
  const target = store.find((e) => e.kind === 'issue' && e.keywords.some((k) => cur.keywords.includes(k)))
  return target && target.event_id < id ? { target, value: 0.86 } : null
}

export const mockBackend = {
  reset(): void {
    store = cloneGolden()
    liveCursor = 0
    nextId = 13
  },

  timeline(): MemoryEvent[] {
    return snapshot()
  },

  recall(query: string): RecallResult {
    return localRecall(query, store)
  },

  star(eventId: number, starred: boolean): StarResult {
    const e = store.find((x) => x.event_id === eventId)
    if (!e) throw new Error(`event ${eventId} not found`)
    e.is_starred = starred
    e.memory_strength = starred ? 1 : e.base_strength
    return { event_id: eventId, is_starred: starred, memory_strength: e.memory_strength }
  },

  graph(): GraphData {
    return buildGraph(store)
  },

  consolidate(): ConsolidateResult {
    return buildConsolidation(store, Math.max(0, nextId - 13))
  },

  hint(currentEventId: number): ProactiveHint {
    const hit = similarity(currentEventId)
    if (!hit) return { triggered: false, message: '', related_event_id: null, similarity: 0 }
    const cur = store.find((e) => e.event_id === currentEventId) as MemoryEvent
    const minutes = minutesBetween(hit.target.time, cur.time)
    const kindName = hit.target.kind === 'issue' ? 'GitHub Issue' : hit.target.app
    return {
      triggered: true,
      message: `✨ 既视感唤醒：${minutes} 分钟前你在 ${kindName} 查阅过高度相似的 CUDA OOM 解法（相似度 ${Math.round(hit.value * 100)}%），点击一键回溯`,
      related_event_id: hit.target.event_id,
      similarity: hit.value,
    }
  },

  appendLive(): MemoryEvent[] {
    const tpl = LIVE_POOL[liveCursor++ % LIVE_POOL.length]
    const last = store.length ? Math.max(...store.map((e) => timeToSec(e.time))) : timeToSec('10:28:41')
    store.push({
      ...tpl,
      keywords: [...tpl.keywords],
      asr: tpl.asr.map((a) => ({ ...a })),
      breakdown: { ...tpl.breakdown },
      event_id: nextId++,
      time: secToTime(last + 95),
    })
    return snapshot()
  },

  // 一键遗忘：物理删除时间轴最末的 count 条事件
  forgetRecent(count: number): number[] {
    const sorted = [...store].sort((a, b) => timeToSec(a.time) - timeToSec(b.time))
    const gone = sorted.slice(-count).map((e) => e.event_id)
    store = store.filter((e) => !gone.includes(e.event_id))
    return gone
  },
}
