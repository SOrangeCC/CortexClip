import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CaptureExclusions, CaptureSession, MemoryEvent, RecordState, RecordStatus } from '../types'
import { api, ApiError, apiErrorMessage, type PrivacyShieldStatus } from '../api/client'
import { computeAttention } from '../lib/attention'
import { applyForgetting, hoursAt } from '../lib/forgetting'
import { shortTime } from '../lib/time'
import { HIGH_SALIENCE } from '../lib/theme'
import type { Notify } from './useToasts'

export const RECORD_INTERVAL_MS = 4000
export const LIVE_CAPTURE_INTERVAL_SECONDS = 0.75
const STATUS_INTERVAL_MS = 1200
const FLASH_MS = 2400
const SESSION_KEY = 'cortexclip.live-session'

export const BLACKLIST_APPS = ['微信', 'QQ', '密码管理器', '银行网页'] as const
export type BlacklistApp = (typeof BLACKLIST_APPS)[number]

export const PRESET_KEY_BY_APP: Record<BlacklistApp, string> = {
  微信: 'wechat',
  QQ: 'qq',
  密码管理器: 'password_manager',
  银行网页: 'banking',
}

const APP_BY_PRESET_KEY: Record<string, BlacklistApp> = {
  wechat: '微信',
  qq: 'QQ',
  password_manager: '密码管理器',
  banking: '银行网页',
}

const MOCK_EXCLUSIONS: Record<BlacklistApp, boolean> = { 微信: true, QQ: true, 密码管理器: true, 银行网页: true }
const LIVE_EXCLUSIONS: Record<BlacklistApp, boolean> = { 微信: false, QQ: false, 密码管理器: false, 银行网页: false }
const MOCK_CUSTOM_APPS_KEY = 'cortexclip.mock.custom-apps'
const isActive = (state: RecordState) => state === 'recording' || state === 'stopping' || state === 'indexing'

function loadMockCustomApps(): string[] {
  try {
    const raw = localStorage.getItem(MOCK_CUSTOM_APPS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : []
  } catch {
    return []
  }
}

function exclusionsFor(blacklist: Record<BlacklistApp, boolean>, customApps: string[] = []): CaptureExclusions {
  const customProcesses: string[] = []
  const customTitles: string[] = []
  for (const raw of customApps) {
    const app = raw.trim()
    if (!app) continue
    customTitles.push(app)
    if (/^[A-Za-z0-9_.-]+$/.test(app)) {
      customProcesses.push(app.toLowerCase().endsWith('.exe') ? app : app + '.exe')
    }
  }
  return {
    exclude_processes: [
      ...(blacklist.微信 ? ['WeChat.exe', 'Weixin.exe'] : []),
      ...(blacklist.QQ ? ['QQ.exe', 'QQNT.exe', 'TIM.exe'] : []),
      ...(blacklist.密码管理器 ? ['1Password.exe', 'Bitwarden.exe', 'KeePass.exe', 'KeePassXC.exe'] : []),
      ...customProcesses,
    ],
    exclude_window_titles: [
      ...(blacklist.微信 ? ['微信', 'WeChat'] : []),
      ...(blacklist.QQ ? ['QQ', 'TIM'] : []),
      ...(blacklist.密码管理器 ? ['密码管理器', 'Password Manager', '1Password', 'Bitwarden', 'KeePass'] : []),
      ...(blacklist.银行网页 ? ['网上银行', '手机银行', '网银', 'Online Banking', 'Internet Banking'] : []),
      ...customTitles,
    ],
  }
}

function newSessionId() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15).toLowerCase()
  const suffix = crypto.getRandomValues(new Uint32Array(1))[0].toString(16)
  return 'capture-' + stamp + '-' + suffix
}

export function useEvents(notify: Notify, mock: boolean) {
  const [raw, setRaw] = useState<MemoryEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [sessions, setSessions] = useState<CaptureSession[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [forgetPos, setForgetPos] = useState(0)
  const [selectedId, setSelectedId] = useState<number | null>(2)
  const [flashId, setFlashId] = useState<number | null>(null)
  const [recordState, setRecordState] = useState<RecordState>('idle')
  const [recordBusy, setRecordBusy] = useState(false)
  const [forgetBusy, setForgetBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [clockRunning, setClockRunning] = useState(false)
  const [mockExclusions, setMockExclusions] = useState(MOCK_EXCLUSIONS)
  const [liveExclusions, setLiveExclusions] = useState(LIVE_EXCLUSIONS)
  const [mockCustomApps, setMockCustomApps] = useState<string[]>(loadMockCustomApps)
  const [liveCustomApps, setLiveCustomApps] = useState<string[]>([])
  const [enableAsr, setEnableAsr] = useState(false)
  const [compact, setCompact] = useState(true)
  const compactRef = useRef(compact)
  compactRef.current = compact
  const recordStateRef = useRef<RecordState>('idle')
  const clock = useRef<{ startedAt: number; stoppedAt: number | null } | null>(null)
  const operation = useRef(false)
  const loadVersion = useRef(0)
  const flashTimer = useRef<number | undefined>(undefined)
  const rawRef = useRef<MemoryEvent[]>([])
  const selection = useRef({ mock, sessionId })

  selection.current = { mock, sessionId }
  const current = useCallback((requested: string | null, requestedMock = false) =>
    selection.current.mock === requestedMock && selection.current.sessionId === requested, [])

  const startClock = useCallback((startedAt: number) => {
    clock.current = { startedAt, stoppedAt: null }
    setElapsed(0)
    setClockRunning(true)
  }, [])

  const stopClock = useCallback((stoppedAt = performance.now()) => {
    const run = clock.current
    if (run && run.stoppedAt === null) {
      run.stoppedAt = stoppedAt
      setElapsed(Math.floor((stoppedAt - run.startedAt) / 1000))
    }
    setClockRunning(false)
  }, [])

  const resetClock = useCallback(() => {
    clock.current = null
    setClockRunning(false)
    setElapsed(0)
  }, [])

  const updateState = useCallback((state: RecordState) => {
    recordStateRef.current = state
    setRecordState(state)
    if (state === 'recording') {
      if (clock.current === null) startClock(performance.now())
      else {
        clock.current.stoppedAt = null
        setClockRunning(true)
      }
    } else {
      stopClock()
    }
  }, [startClock, stopClock])

  const hours = hoursAt(forgetPos)
  const events = useMemo(() => applyForgetting(raw, hours), [raw, hours])
  const attention = useMemo(() => computeAttention(raw), [raw])
  const selected = useMemo(() => events.find((e) => e.event_id === selectedId) ?? null, [events, selectedId])
  const blacklist = mock ? mockExclusions : liveExclusions
  const customApps = mock ? mockCustomApps : liveCustomApps

  const syncShieldFromBackend = useCallback((shield: PrivacyShieldStatus) => {
    setLiveExclusions((prev) => {
      const next = { ...prev }
      for (const preset of shield.presets) {
        const app = APP_BY_PRESET_KEY[preset.key]
        if (app) next[app] = preset.enabled
      }
      return next
    })
    setLiveCustomApps(shield.custom_apps)
  }, [])

  const enableAllBlacklist = useCallback(() => {
    const allOn: Record<BlacklistApp, boolean> = { 微信: true, QQ: true, 密码管理器: true, 银行网页: true }
    if (mock) setMockExclusions(allOn)
    else setLiveExclusions(allOn)
  }, [mock])

  const flash = useCallback((id: number) => {
    setFlashId(id)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlashId(null), FLASH_MS)
  }, [])

  const showEvents = useCallback((list: MemoryEvent[], liveTick = false) => {
    const known = new Set(rawRef.current.map((event) => event.event_id))
    const newest = liveTick ? list.filter((event) => !known.has(event.event_id)).pop() : undefined
    rawRef.current = list
    setRaw(list)
    setSelectedId((id) => list.some((event) => event.event_id === id) ? id : (list[list.length - 1]?.event_id ?? null))
    if (newest) {
      flash(newest.event_id)
      if (newest.salience_score >= HIGH_SALIENCE) notify('info', '捕获高显著事件：' + shortTime(newest.time) + ' ' + newest.app)
    }
  }, [flash, notify])

  const changeSession = useCallback((id: string | null, remember = true) => {
    selection.current.sessionId = id
    setSessionId(id)
    if (remember) {
      if (id) localStorage.setItem(SESSION_KEY, id)
      else localStorage.removeItem(SESSION_KEY)
    }
    setSelectedId(null)
    showEvents([])
    setFlashId(null)
    resetClock()
    setLoadError('')
    updateState('idle')
  }, [resetClock, showEvents, updateState])

  const reload = useCallback(async (preferred?: string | null) => {
    const version = ++loadVersion.current
    const latest = () => loadVersion.current === version
    const requestedMock = selection.current.mock
    const previous = selection.current.sessionId
    setLoading(true)
    setLoadError('')
    try {
      if (requestedMock) {
        showEvents(api.mockTimeline())
        return
      }
      const available = await api.sessions()
      if (!latest() || !current(previous)) return
      setSessions(available)
      const saved = preferred === undefined ? previous ?? localStorage.getItem(SESSION_KEY) : preferred
      const id = preferred === null ? null : saved ?? available[0]?.session_id ?? null
      if (previous !== id) changeSession(id)
      else if (id) localStorage.setItem(SESSION_KEY, id)
      if (id) {
        const listed = available.some((item) => item.session_id === id)
        const status = await api.recordStatus(id).catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 404 && !listed) return null
          throw error
        })
        if (!latest() || !current(id)) return
        if (status) updateState(status.state)
        else if (!listed) {
          changeSession(available[0]?.session_id ?? null)
          if (selection.current.sessionId) {
            const fallback = selection.current.sessionId
            const list = await api.timeline(fallback, compactRef.current)
            if (latest() && current(fallback)) showEvents(list)
          }
          return
        }
        if (listed) {
          const list = await api.timeline(id, compactRef.current)
          if (latest() && current(id)) showEvents(list)
        }
      }
    } catch (error) {
      if (latest() && selection.current.mock === requestedMock) setLoadError(apiErrorMessage(error))
    } finally {
      if (latest() && selection.current.mock === requestedMock) setLoading(false)
    }
  }, [changeSession, current, showEvents, updateState])

  useEffect(() => {
    const saved = localStorage.getItem(SESSION_KEY) ?? undefined
    changeSession(null, false)
    if (mock) setSelectedId(2)
    void reload(mock ? null : saved)
    return () => { loadVersion.current++ }
  }, [mock, changeSession, reload])

  useEffect(() => () => window.clearTimeout(flashTimer.current), [])

  const selectSession = async (id: string | null) => {
    if (mock || operation.current || isActive(recordStateRef.current)) return
    if (id === sessionId) return
    changeSession(id)
    await reload(id)
  }

  const jumpTo = useCallback((id: number) => {
    setSelectedId(id)
    flash(id)
  }, [flash])

  const refreshFromHardware = useCallback(async (opts?: { bumpRevision?: boolean; focusEventId?: number }) => {
    if (selection.current.mock || operation.current) return
    const id = selection.current.sessionId
    if (!id) return
    try {
      const list = await api.timeline(id, compactRef.current)
      if (!current(id)) return
      showEvents(list)
      if (opts?.focusEventId !== undefined && list.some((item) => item.event_id === opts.focusEventId)) {
        setSelectedId(opts.focusEventId)
        flash(opts.focusEventId)
      }
      if (opts?.bumpRevision) {
        setRevision((value) => value + 1)
        const [available, status] = await Promise.all([
          api.sessions().catch(() => null),
          api.recordStatus(id).catch(() => null),
        ])
        if (!current(id)) return
        if (available) setSessions(available)
        if (status) updateState(status.state)
      }
    } catch {
      // Ignore transient errors during hardware-triggered background refresh.
    }
  }, [current, flash, showEvents, updateState])

  const toggleStar = async (id: number) => {
    const event = rawRef.current.find((item) => item.event_id === id)
    if (!event) return
    try {
      const result = await api.star({ mock, sessionId }, id, !event.is_starred)
      if (!current(sessionId, mock)) return
      showEvents(rawRef.current.map((item) => item.event_id === id
        ? { ...item, is_starred: result.is_starred, memory_strength: result.memory_strength }
        : item))
      notify('success', result.is_starred ? '已加星标' : '已取消星标')
    } catch (error) {
      if (current(sessionId, mock)) notify('error', apiErrorMessage(error))
    }
  }

  useEffect(() => {
    if (!clockRunning) return
    let timer: number
    const tick = () => {
      const run = clock.current
      if (!run || run.stoppedAt !== null) return
      const milliseconds = Math.max(0, performance.now() - run.startedAt)
      setElapsed(Math.floor(milliseconds / 1000))
      timer = window.setTimeout(tick, 1000 - (milliseconds % 1000))
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [clockRunning])

  useEffect(() => {
    if (!mock || recordState !== 'recording') return
    const timer = window.setInterval(() => showEvents(api.mockRecordTick(), true), RECORD_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [mock, recordState, showEvents])

  useEffect(() => {
    if (mock || !sessionId || !isActive(recordState)) return
    let cancelled = false
    let timer: number | undefined
    let failed = false

    const poll = async () => {
      if (operation.current) {
        timer = window.setTimeout(poll, STATUS_INTERVAL_MS)
        return
      }
      let status: RecordStatus | undefined
      try {
        status = await api.recordStatus(sessionId)
        if (cancelled || !current(sessionId)) return
        try {
          const list = await api.timeline(sessionId, compactRef.current)
          if (!cancelled && current(sessionId) && !operation.current) showEvents(list, isActive(status.state))
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404 && isActive(status.state))) throw error
        }
        if (cancelled || !current(sessionId) || operation.current) return
        updateState(status.state)
        if (!isActive(status.state)) {
          if (status.state === 'stopped') {
            const warning = [...(status.capture?.warnings ?? []), ...(status.warnings ?? [])][0]
            notify(warning ? 'warn' : 'success', warning ? '录制已结束。' + warning : '录制已结束，记忆索引已更新')
          } else if (status.state === 'failed') {
            notify('error', '录制失败：' + (status.error ?? '请检查本地服务'))
          }
          void api.sessions().then((available) => { if (current(sessionId)) setSessions(available) }).catch(() => {})
          return
        }
        failed = false
      } catch (error) {
        if (cancelled || !current(sessionId)) return
        if (status?.state === 'failed' || (error instanceof ApiError && error.status === 404 && !status)) {
          updateState(status?.state ?? 'idle')
          notify('error', status?.error ?? '当前录制不存在')
          return
        }
        if (!failed) notify('warn', '暂时无法同步录制状态，正在重试')
        failed = true
      }
      if (!cancelled) timer = window.setTimeout(poll, STATUS_INTERVAL_MS)
    }

    timer = window.setTimeout(poll, STATUS_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [current, mock, notify, recordState, sessionId, showEvents, updateState])

  const toggleRecording = async () => {
    const clickedAt = performance.now()
    if (operation.current || recordState === 'stopping' || recordState === 'indexing') return
    const stop = recordState === 'recording'
    if (mock) {
      if (stop) stopClock(clickedAt)
      else {
        startClock(clickedAt)
        showEvents(api.mockRecordTick(Date.now()), true)
      }
      updateState(stop ? 'stopped' : 'recording')
      notify('info', stop ? '已停止模拟录制' : '已开始模拟录制')
      return
    }
    if (loading || loadError) return
    operation.current = true
    setRecordBusy(true)
    const id = sessionId ?? newSessionId()
    if (!sessionId) changeSession(id)
    if (stop) stopClock(clickedAt)
    else startClock(clickedAt)
    try {
      const status = stop
        ? await api.stopRecord(id)
        : await api.startRecord(id, LIVE_CAPTURE_INTERVAL_SECONDS, exclusionsFor(liveExclusions, liveCustomApps), enableAsr)
      if (current(id)) {
        updateState(status.state)
        if (!stop && status.state === 'recording') notify('info', '本地录制已开始')
      }
    } catch (error) {
      if (current(id)) {
        // A timed-out request may already have reached the recorder.
        if (!(error instanceof ApiError) && !stop) {
          recordStateRef.current = 'stopping'
          setRecordState('stopping')
        } else if (stop) {
          // Resume on an explicit rejection. For an uncertain result the
          // status poll will resume only if recording is still active.
          if (error instanceof ApiError) updateState('recording')
        } else stopClock()
        notify('error', apiErrorMessage(error))
      }
    } finally {
      operation.current = false
      setRecordBusy(false)
    }
  }

  const toggleBlacklist = (app: BlacklistApp) => {
    if (operation.current || isActive(recordStateRef.current)) return
    const currentVal = (mock ? mockExclusions : liveExclusions)[app]
    const nextVal = !currentVal
    const set = mock ? setMockExclusions : setLiveExclusions
    set((previous) => ({ ...previous, [app]: nextVal }))
    if (!mock) {
      void api.updatePrivacyShield({ presets: { [PRESET_KEY_BY_APP[app]]: nextVal } }).then(syncShieldFromBackend).catch(() => {})
    }
  }

  const addCustomApp = useCallback(async (raw: string) => {
    if (operation.current || isActive(recordStateRef.current)) return
    const clean = raw.trim()
    if (!clean) return
    if (mock) {
      setMockCustomApps((prev) => {
        if (prev.some((item) => item.toLowerCase() === clean.toLowerCase())) return prev
        const next = [...prev, clean]
        try { localStorage.setItem(MOCK_CUSTOM_APPS_KEY, JSON.stringify(next)) } catch {}
        return next
      })
      return
    }
    try {
      const shield = await api.addCustomPrivacyApp(clean)
      syncShieldFromBackend(shield)
    } catch (error) {
      notify('error', apiErrorMessage(error))
    }
  }, [mock, notify, syncShieldFromBackend])

  const removeCustomApp = useCallback(async (app: string) => {
    if (operation.current || isActive(recordStateRef.current)) return
    if (mock) {
      setMockCustomApps((prev) => {
        const next = prev.filter((item) => item.toLowerCase() !== app.toLowerCase())
        try { localStorage.setItem(MOCK_CUSTOM_APPS_KEY, JSON.stringify(next)) } catch {}
        return next
      })
      return
    }
    try {
      const shield = await api.removeCustomPrivacyApp(app)
      syncShieldFromBackend(shield)
    } catch (error) {
      notify('error', apiErrorMessage(error))
    }
  }, [mock, notify, syncShieldFromBackend])

  const forgetRecent = async () => {
    if (operation.current || isActive(recordStateRef.current)) return
    if (mock) {
      const list = rawRef.current
      const count = Math.min(2, list.length)
      if (!count) return notify('info', '时间轴为空')
      const removed = api.mockForgetRecent(count)
      showEvents(list.filter((event) => !removed.includes(event.event_id)))
      setRevision((value) => value + 1)
      notify('info', '已移除 ' + removed.length + ' 条模拟记忆')
      return
    }
    if (!sessionId) return
    operation.current = true
    setForgetBusy(true)
    try {
      const result = await api.forgetRecent(sessionId)
      if (!current(sessionId)) return
      showEvents(rawRef.current.filter((event) => !result.deleted_event_ids.includes(event.event_id)))
      if (result.deleted_events || result.deleted_files || result.deleted_asr_segments) {
        notify(result.wal_truncated ? 'success' : 'warn',
          '已删除 ' + result.deleted_events + ' 条采集记录和 ' + result.deleted_files + ' 个文件'
          + (result.wal_truncated ? '' : '。SQLite 正被读取，关闭其它读取程序后可重试清理'))
      } else {
        notify('info', '最近五分钟没有可删除的数据')
      }
    } catch (error) {
      if (current(sessionId)) notify('error', apiErrorMessage(error))
    } finally {
      if (current(sessionId)) {
        // The database may already have changed when the OS refuses a file unlink.
        setRevision((value) => value + 1)
        await reload(sessionId)
      }
      operation.current = false
      setForgetBusy(false)
    }
  }

  useEffect(() => {
    if (mock) return
    let cancelled = false
    void api.getPrivacyShield().then((shield) => {
      if (!cancelled) syncShieldFromBackend(shield)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [mock, syncShieldFromBackend])

  useEffect(() => {
    if (mock || !sessionId || loading || operation.current) return
    let cancelled = false
    void api.timeline(sessionId, compact).then((list) => {
      if (!cancelled && current(sessionId)) showEvents(list)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [compact, mock, sessionId, loading, current, showEvents])

  return {
    events, loading, loadError, sessions, sessionId, selectSession, revision, hours, forgetPos, setForgetPos,
    selectedId, setSelectedId, selected, flashId, recordState, recordBusy, forgetBusy,
    recording: recordState === 'recording', modeLocked: isActive(recordState) || recordBusy || forgetBusy,
    elapsed, enableAsr, setEnableAsr, compact, setCompact, toggleRecording, blacklist, toggleBlacklist,
    customApps, addCustomApp, removeCustomApp, syncShieldFromBackend, enableAllBlacklist,
    forgetRecent, toggleStar, jumpTo, reload,
    refreshFromHardware, attention,
  }
}
