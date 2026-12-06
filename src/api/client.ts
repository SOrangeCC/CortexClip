import type {
  CaptureExclusions,
  CaptureSession,
  ConsolidateResult,
  DeleteRecentResult,
  ExportStatus,
  GraphData,
  HardwareDecayResult,
  HardwareStatus,
  HardwareSyncSnapshot,
  MemoryEvent,
  ProactiveHint,
  RecallResult,
  RecordStatus,
  StarResult,
} from '../types'
import { localClock, timeToSec } from '../lib/time'
import { mockBackend } from './mockBackend'

export const apiConfig = { BASE_URL: 'http://127.0.0.1:8000' }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export function apiErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 503) return '后端暂时无法完成操作，请释放占用的文件后重试'
    return error.message
  }
  if (error instanceof Error && error.name === 'AbortError') return '本地服务响应超时，请重试'
  return '无法连接本地服务，请确认 127.0.0.1:8000 正在运行，并从本地网页打开终端'
}

const sessionRoute = (id: string) => '/api/sessions/' + encodeURIComponent(id)
const globalShieldRoute = '/api/privacy/global-shield'
const mockShieldKey = 'cortexclip.mock.global-privacy-shield'

export interface GlobalPrivacyShieldState {
  enabled: boolean
}

export interface PrivacyShieldPreset {
  key: string
  label: string
  enabled: boolean
  processes: string[]
  titles: string[]
}

export interface PrivacyShieldStatus {
  presets: PrivacyShieldPreset[]
  custom_apps: string[]
  effective_exclude_processes: string[]
  effective_exclude_window_titles: string[]
  active_rule_count: number
}

export interface PrivacyModeStatus {
  enabled: boolean
  active_provider: 'local-gemma4' | 'gemini' | string
  cloud_blocked: boolean
  model_name: string
  model_alias: string
  model_path: string
  model_exists: boolean
  mmproj_path: string | null
  mmproj_exists: boolean
  vision_supported: boolean
  audio_supported: boolean
  llama_server_bin: string
  endpoint: string
  server_status: 'ready' | 'starting' | 'stopped' | string
  managed_by_backend: boolean
  error: string | null
  privacy_shield: PrivacyShieldStatus
}

async function http<T>(path: string, init?: RequestInit, expectedSession?: string, timeoutMs = 4000): Promise<T> {
  const ctrl = new AbortController()
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(apiConfig.BASE_URL + path, {
      ...init,
      cache: 'no-store',
      signal: ctrl.signal,
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    })
    if (!res.ok) {
      const data: { detail?: unknown } = await res.json().catch(() => ({}))
      throw new ApiError(res.status, typeof data.detail === 'string' ? data.detail : '本地服务返回 HTTP ' + res.status)
    }
    const resolved = res.headers.get('X-Cortex-Session')
    if (expectedSession && resolved && decodeURIComponent(resolved) !== expectedSession) {
      throw new ApiError(404, '该会话已不可用，请重新选择会话')
    }
    return (await res.json()) as T
  } finally {
    window.clearTimeout(timer)
  }
}

function sessionHttp<T>(sessionId: string, path: string, init?: RequestInit, timeoutMs = 4000): Promise<T> {
  return http(sessionRoute(sessionId) + path, init, sessionId, timeoutMs)
}

function post(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body) }
}

export type MemoryContext = { mock: boolean; sessionId: string | null; compact?: boolean; offlineDemo?: boolean }

function query<T>(context: MemoryContext, live: (sessionId: string) => Promise<T>, mock: () => T): Promise<T> {
  if (context.mock) return Promise.resolve(mock())
  if (!context.sessionId) return Promise.reject(new ApiError(404, '请先选择或录制一个会话'))
  return live(context.sessionId)
}

type TimelineEvent = Omit<Partial<MemoryEvent>, 'frame_path' | 'asr'> & {
  event_id: number
  frame_path?: string | null
  asr?: { t: number | string; text: string }[]
}

const normalize = (raw: TimelineEvent): MemoryEvent => ({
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
  breakdown: { visual: 0.3, speech: 0.3, semantic: 0.3 },
  category: 'doc',
  ...raw,
  time: raw.recorded_at === undefined ? raw.time ?? '00:00:00' : localClock(raw.recorded_at),
  frame_path: raw.frame_path ?? '',
  asr: (raw.asr ?? []).map(({ t, text }) => ({
    t: typeof t === 'number' && Number.isFinite(t) ? Math.max(0, t)
      : Math.max(0, timeToSec(String(t)) - timeToSec(raw.time ?? '00:00:00')),
    text,
  })),
})

const fetchTimeline = async (sessionId: string, compact = false): Promise<MemoryEvent[]> => {
  const suffix = compact ? '/timeline?compact=1' : '/timeline'
  const payload = await sessionHttp<TimelineEvent[] | { events: TimelineEvent[] }>(sessionId, suffix)
  return (Array.isArray(payload) ? payload : payload.events).map(normalize)
}

export const api = {
  async getGlobalPrivacyShield(mock = false): Promise<GlobalPrivacyShieldState> {
    if (mock) return { enabled: localStorage.getItem(mockShieldKey) === 'true' }
    return http<GlobalPrivacyShieldState>(globalShieldRoute)
  },
  async setGlobalPrivacyShield(enabled: boolean, mock = false): Promise<GlobalPrivacyShieldState> {
    if (mock) {
      localStorage.setItem(mockShieldKey, String(enabled))
      return { enabled }
    }
    return http<GlobalPrivacyShieldState>(globalShieldRoute, post({ enabled }))
  },
  getPrivacyMode: () => http<PrivacyModeStatus>('/api/privacy-mode'),
  setPrivacyMode: (
    enabled: boolean,
    opts?: { auto_start?: boolean; stop_server_on_disable?: boolean },
  ) =>
    http<PrivacyModeStatus>(
      '/api/privacy-mode',
      post({
        enabled,
        auto_start: opts?.auto_start ?? true,
        stop_server_on_disable: opts?.stop_server_on_disable ?? true,
      }),
      undefined,
      60000,
    ),
  getPrivacyShield: () => http<PrivacyShieldStatus>('/api/privacy-shield'),
  updatePrivacyShield: (payload: { presets?: Record<string, boolean>; custom_apps?: string[] }) =>
    http<PrivacyShieldStatus>('/api/privacy-shield', post(payload)),
  addCustomPrivacyApp: (app: string) =>
    http<PrivacyShieldStatus>('/api/privacy-shield/custom', post({ app })),
  removeCustomPrivacyApp: (app: string) =>
    http<PrivacyShieldStatus>('/api/privacy-shield/custom?app=' + encodeURIComponent(app), { method: 'DELETE' }),

  sessions: () => http<CaptureSession[]>('/api/sessions'),
  timeline: fetchTimeline,
  mockTimeline: () => mockBackend.timeline(),
  mockRecordTick: (recordedAt?: number) => mockBackend.appendLive(recordedAt),
  mockForgetRecent: (count: number) => mockBackend.forgetRecent(count),

  recall: async (context: MemoryContext, text: string): Promise<RecallResult> => {
    if (context.mock && context.offlineDemo) return mockBackend.recall(text)
    if (!context.mock) {
      if (!context.sessionId) return Promise.reject(new ApiError(404, '请先选择或录制一个会话'))
      return sessionHttp<RecallResult>(context.sessionId, '/recall', post({ query: text, compact: Boolean(context.compact) }), 45000)
    }
    try {
      return await http<RecallResult>('/api/recall/chat', post({ query: text, events: mockBackend.timeline() }), undefined, 20000)
    } catch {
      return mockBackend.recall(text)
    }
  },
  star: (context: MemoryContext, eventId: number, starred: boolean) => query(
    context,
    id => sessionHttp<StarResult>(id, '/events/' + eventId + '/star', post({ starred })),
    () => mockBackend.star(eventId, starred),
  ),
  consolidate: (context: MemoryContext) => query(
    context, id => sessionHttp<ConsolidateResult>(id, '/consolidate', post({})), () => mockBackend.consolidate(),
  ),
  graph: (context: MemoryContext) => query(
    context,
    id => sessionHttp<GraphData>(id, context.compact ? '/graph?compact=1' : '/graph'),
    () => mockBackend.graph(),
  ),
  hint: (context: MemoryContext, eventId: number) => query(
    context, id => sessionHttp<ProactiveHint>(id, '/proactive-hint?current_event_id=' + eventId),
    () => mockBackend.hint(eventId),
  ),

  startRecord: (sessionId: string, interval: number, exclusions: CaptureExclusions, enableAsr = false) =>
    sessionHttp<RecordStatus>(sessionId, '/record/start', post({ duration: null, interval, ...exclusions, enable_asr: enableAsr })),
  stopRecord: (sessionId: string) =>
    sessionHttp<RecordStatus>(sessionId, '/record/stop', { method: 'POST' }),
  recordStatus: (sessionId: string) => sessionHttp<RecordStatus>(sessionId, '/record/status'),
  forgetRecent: (sessionId: string) =>
    sessionHttp<DeleteRecentResult>(sessionId, '/recent?minutes=5', { method: 'DELETE' }),
  startExport: (sessionId: string) => sessionHttp<ExportStatus>(sessionId, '/export'),
  exportStatus: (sessionId: string) => sessionHttp<ExportStatus>(sessionId, '/export/status'),
  hardwareStatus: (sessionId?: string) =>
    http<HardwareStatus>(
      sessionId ? '/api/hardware/status?session_id=' + encodeURIComponent(sessionId) : '/api/hardware/status',
    ),
  hardwareSync: async (sessionId?: string): Promise<HardwareSyncSnapshot> => {
    const path = sessionId
      ? '/api/hardware/status?session_id=' + encodeURIComponent(sessionId)
      : '/api/hardware/status'
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 4000)
    try {
      const res = await fetch(apiConfig.BASE_URL + path, {
        cache: 'no-store',
        signal: ctrl.signal,
      })
      if (!res.ok) {
        const data: { detail?: unknown } = await res.json().catch(() => ({}))
        throw new ApiError(res.status, typeof data.detail === 'string' ? data.detail : '本地服务返回 HTTP ' + res.status)
      }
      const status = (await res.json()) as HardwareStatus
      const rawSeq = Number(res.headers.get('X-Cortex-Hardware-Seq') ?? '0')
      const resolvedSession = res.headers.get('X-Cortex-Session')
      return {
        status,
        seq: Number.isFinite(rawSeq) ? rawSeq : 0,
        action: res.headers.get('X-Cortex-Hardware-Action') ?? '',
        sessionId: resolvedSession ? decodeURIComponent(resolvedSession) : null,
      }
    } finally {
      window.clearTimeout(timer)
    }
  },
  hardwareSelectSession: (sessionId: string | null) =>
    http<{ session_id: string | null }>('/api/hardware/session', post({ session_id: sessionId })),
  hardwareDecay: (delta: 1 | -1) => http<HardwareDecayResult>('/api/hardware/decay', post({ delta })),
}
