import type {
  ConsolidateResult,
  ExportStatus,
  ForgetResult,
  GraphData,
  MemoryEvent,
  ProactiveHint,
  RecallResult,
  RecordStatus,
  StarResult,
  ToastTone,
} from '../types'
import { timeToSec } from '../lib/time'
import { mockBackend } from './mockBackend'

export const SESSION_ID = 'demo-session-001'

// MOCK_MODE=true 使用本地状态；false 请求 FastAPI 后端
export const apiConfig = { MOCK_MODE: true, BASE_URL: 'http://127.0.0.1:8000' }

// 后端已响应但返回了错误状态码（区别于网络不通）；message 取自 FastAPI 的 detail
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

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
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const body = (await res.json()) as { detail?: unknown }
        if (typeof body.detail === 'string') detail = body.detail
      } catch {
        /* 响应体不是 JSON 时沿用状态码 */
      }
      throw new HttpError(res.status, detail)
    }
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

// 把后端的错误状态码翻成界面文案
export const errorText = (e: unknown): string => {
  if (e instanceof HttpError) {
    if (e.status === 409) return '正在录制、索引或导出，请等它们结束后再试'
    if (e.status === 503) return '媒体文件被占用，请稍后重试'
    if (e.status === 404) return '后端找不到对应的采集会话'
    return e.message
  }
  return `无法连接后端 ${apiConfig.BASE_URL}`
}

// 录制 / 遗忘这类会改变后端状态的操作：后端已响应的错误交给调用方展示，只有连不上才回退 Mock
async function action<T>(label: string, live: () => Promise<T>, mock: () => T): Promise<T> {
  if (apiConfig.MOCK_MODE) {
    await delay(120)
    return mock()
  }
  try {
    return await live()
  } catch (e) {
    if (e instanceof HttpError) throw e
    apiConfig.MOCK_MODE = true
    onFallback()
    notify('warn', `Live 后端不可用（${label}），已自动回退 Mock 模式`)
    return mock()
  }
}

// 非本机来源访问时后端把 asr.t 返回为 HH:MM:SS，这里统一成「相对切片起点的秒数」
const asrSeconds = (t: unknown, eventTime: string | undefined): number => {
  if (typeof t === 'number' && Number.isFinite(t)) return Math.max(0, t)
  return Math.max(0, timeToSec(String(t ?? '0')) - timeToSec(eventTime ?? '0'))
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
  breakdown: { visual: 0.3, speech: 0.3, semantic: 0.3 },
  category: 'doc',
  ...raw,
  asr: (raw.asr ?? []).map((a) => ({ ...a, t: asrSeconds(a.t, raw.time) })),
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

  // 一键遗忘最近 5 分钟：Live 由后端按时间窗口物理删除画面、音频与索引；Mock 删除本地最末 ids.length 条
  forgetRecent: (ids: number[]) =>
    action<ForgetResult>(
      '一键遗忘',
      () => http('/recent?minutes=5', { method: 'DELETE' }),
      () => ({ deleted_event_ids: mockBackend.forgetRecent(ids.length) }),
    ),

  recordStart: () =>
    action<RecordStatus>('开始录制', () => http('/record/start', { method: 'POST', body: JSON.stringify({}) }), () => ({ state: 'recording' })),

  recordStop: () => action<RecordStatus>('停止录制', () => http('/record/stop', { method: 'POST' }), () => ({ state: 'stopped' })),

  recordStatus: () => action<RecordStatus>('录制状态', () => http('/record/status'), () => ({ state: 'stopped' })),

  // 导出整个会话的记忆包（ZIP，保存在后端所在机器）。只有 Live 模式有此接口，错误直接抛给调用方
  exportStart: () => http<ExportStatus>('/export'),
  exportStatus: () => http<ExportStatus>('/export/status'),
}
