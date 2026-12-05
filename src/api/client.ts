import type {
  ConsolidateResult,
  GraphData,
  MemoryEvent,
  ProactiveHint,
  RecallResult,
  StarResult,
  ToastTone,
} from '../types'
import { mockBackend } from './mockBackend'

export const SESSION_ID = 'demo-session-001'

// MOCK_MODE=true 使用本地状态；false 请求 FastAPI 后端
export const apiConfig = { MOCK_MODE: true, BASE_URL: 'http://127.0.0.1:8000' }

let notify: (tone: ToastTone, text: string) => void = () => {}
let onFallback: () => void = () => {}

export const bindApi = (n: (tone: ToastTone, text: string) => void, fallback: () => void): void => {
  notify = n
  onFallback = fallback
}

const delay = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms))

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController()
  const timer = window.setTimeout(() => ctrl.abort(), 4000)
  try {
    const res = await fetch(`${apiConfig.BASE_URL}/api/sessions/${SESSION_ID}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    window.clearTimeout(timer)
  }
}

// Live 请求失败时提示用户，并自动回退到 Mock，保证演示不中断
async function call<T>(label: string, live: () => Promise<T>, mock: () => T): Promise<T> {
  if (apiConfig.MOCK_MODE) {
    await delay(120)
    return mock()
  }
  try {
    return await live()
  } catch {
    apiConfig.MOCK_MODE = true
    onFallback()
    notify('warn', `Live 后端不可用（${label}），已自动回退 Mock 模式`)
    return mock()
  }
}

const normalize = (raw: Partial<MemoryEvent> & { event_id: number }): MemoryEvent => ({
  time: '00:00:00',
  app: '桌面',
  window_title: '',
  kind: 'idle',
  summary: '',
  keywords: [],
  salience_score: 0.3,
  memory_strength: 0.3,
  base_strength: raw.memory_strength ?? 0.3,
  is_starred: false,
  duration: 30,
  frame_path: '',
  asr: [],
  breakdown: { visual: 0.3, speech: 0.3, semantic: 0.3 },
  category: 'doc',
  ...raw,
})

const fetchTimeline = async (): Promise<MemoryEvent[]> => {
  const r = await http<MemoryEvent[] | { events: MemoryEvent[] }>('/timeline')
  return (Array.isArray(r) ? r : r.events).map(normalize)
}

export const api = {
  timeline: () => call('时间轴', fetchTimeline, () => mockBackend.timeline()),

  recall: (query: string) =>
    call<RecallResult>(
      '语义召回',
      () => http('/recall', { method: 'POST', body: JSON.stringify({ query }) }),
      () => mockBackend.recall(query),
    ),

  star: (eventId: number, starred: boolean) =>
    call<StarResult>(
      '星标巩固',
      () => http(`/events/${eventId}/star`, { method: 'POST', body: JSON.stringify({ starred }) }),
      () => mockBackend.star(eventId, starred),
    ),

  graph: () => call<GraphData>('联想星图', () => http('/graph'), () => mockBackend.graph()),

  consolidate: () =>
    call<ConsolidateResult>(
      '睡眠巩固',
      () => http('/consolidate', { method: 'POST', body: JSON.stringify({}) }),
      () => mockBackend.consolidate(),
    ),

  hint: (currentEventId: number) =>
    call<ProactiveHint>(
      '主动联想',
      () => http(`/proactive-hint?current_event_id=${currentEventId}`),
      () => mockBackend.hint(currentEventId),
    ),

  // 录制心跳：Mock 模式追加一条新事件；Live 模式重新拉取时间轴
  recordTick: () => call('录制同步', fetchTimeline, () => mockBackend.appendLive()),

  // 一键遗忘：契约未定义删除接口，物理删除在本地数据层执行
  forgetRecent: (ids: number[]): number[] => {
    if (apiConfig.MOCK_MODE) return mockBackend.forgetRecent(ids.length)
    return ids
  },
}
