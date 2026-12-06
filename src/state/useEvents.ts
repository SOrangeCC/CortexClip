import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CaptureExclusions, CaptureSession, MemoryEvent, RecordState, RecordStatus } from '../types'
import { api, ApiError, apiErrorMessage, type PrivacyShieldStatus } from '../api/client'
import { computeAttention } from '../lib/attention'
import { applyForgetting, hoursAt } from '../lib/forgetting'
import { shortTime } from '../lib/time'
import { HIGH_SALIENCE } from '../lib/theme'
import type { Notify } from './useToasts'

export const LIVE_CAPTURE_INTERVAL_SECONDS = 0.75
const STATUS_INTERVAL_MS = 1200
const FLASH_MS = 2400
const SESSION_KEY = 'cortexclip.selected-local-session'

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

const LIVE_EXCLUSIONS: Record<BlacklistApp, boolean> = { 微信: false, QQ: false, 密码管理器: false, 银行网页: false }
const isActive = (state: RecordState) => state === 'recording' || state === 'stopping' || state === 'indexing'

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

export function useEvents(notify: Notify) {
  const [raw, setRaw] = useState<MemoryEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [sessions, setSessions] = useState<CaptureSession[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [forgetPos, setForgetPos] = useState(0)
  const [nowMs, setNowMs] = useState(Date.now)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [flashId, setFlashId] = useState<number | null>(null)
  const [recordState, setRecordState] = useState<RecordState>('idle')
  const [recordBusy, setRecordBusy] = useState(false)
  const [forgetBusy, setForgetBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [clockRunning, setClockRunning] = useState(false)
  const [liveExclusions, setLiveExclusions] = useState(LIVE_EXCLUSIONS)
  const [liveCustomApps, setLiveCustomApps] = useState<string[]>([])
  const [enableAsr, setEnableAsr] = useState(false)
  const [compact, setCompact] = useState(false)
  const compactRef = useRef(compact)
  compactRef.current = compact
  const recordStateRef = useRef<RecordState>('idle')
  const clock = useRef<{ startedAt: number; stoppedAt: number | null } | null>(null)
  const operation = useRef(false)
  const loadVersion = useRef(0)
  const flashTimer = useRef<number | undefined>(undefined)
  const rawRef = useRef<MemoryEvent[]>([])
  const selection = useRef<string | null>(null)
  const current = useCallback((requested: string | null) => selection.current === requested, [])
  const timelineRequest = useRef(0)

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

  const updateState = useCallback((state: RecordState, startedAtMs?: number) => {
    recordStateRef.current = state
    setRecordState(state)
    if (state === 'recording') {
      if (clock.current === null) {
        const elapsedMs = startedAtMs === undefined ? 0 : Math.max(0, Date.now() - startedAtMs)
        startClock(performance.now() - elapsedMs)
      } else {
        clock.current.stoppedAt = null
        setClockRunning(true)
      }
    } else {
      stopClock()
    }
  }, [startClock, stopClock])

  const hours = hoursAt(forgetPos)
  const events = useMemo(() => applyForgetting(raw, 0, nowMs), [raw, nowMs])
  const timelineEvents = useMemo(() => hours ? applyForgetting(raw, hours, nowMs) : events, [raw, hours, nowMs, events])
  const attention = useMemo(() => computeAttention(raw), [raw])
  const selected = useMemo(() => events.find((e) => e.event_id === selectedId) ?? null, [events, selectedId])

  useEffect(() => {
    if (!sessionId) return
    const tick = () => { if (!document.hidden) setNowMs(Date.now()) }
    const timer = window.setInterval(tick, 60_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [sessionId])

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
    setLiveExclusions(allOn)
  }, [])

  const flash = useCallback((id: number) => {
    setFlashId(id)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlashId(null), FLASH_MS)
  }, [])

  const showEvents = useCallback((list: MemoryEvent[], liveTick = false) => {
    const known = new Set(rawRef.current.map((event) => event.event_id))
    const newest = liveTick ? list.filter((event) => !known.has(event.event_id)).pop() : undefined
    rawRef.current = list
    setNowMs(Date.now())
    setRaw(list)
    setSelectedId((id) => list.some((event) => event.event_id === id) ? id : (list[list.length - 1]?.event_id ?? null))
    if (newest) {
      flash(newest.event_id)
      if (newest.salience_score >= HIGH_SALIENCE) notify('info', '捕获高显著事件：' + shortTime(newest.time) + ' ' + newest.app)
    }
  }, [flash, notify])

  const changeSession = useCallback((id: string | null) => {
    selection.current = id
    timelineRequest.current++
    setSessionId(id)
    setForgetPos(0)
    try {
      if (id) sessionStorage.setItem(SESSION_KEY, id)
      else sessionStorage.removeItem(SESSION_KEY)
    } catch { /* Capture still works with browser storage disabled. */ }
    setSelectedId(null)
    showEvents([])
    setFlashId(null)
    resetClock()
    setLoadError('')
    updateState('idle')
  }, [resetClock, showEvents, updateState])

  const readTimeline = useCallback(async (id: string, liveTick = false) => {
    const request = ++timelineRequest.current
    const list = await api.timeline(id, compactRef.current)
    if (request === timelineRequest.current && current(id)) showEvents(list, liveTick)
  }, [current, showEvents])

  const reload = useCallback(async (preferred?: string | null) => {
    const version = ++loadVersion.current
    const latest = () => loadVersion.current === version
    setLoading(true)
    setLoadError('')
    try {
      const available = await api.sessions()
      if (!latest()) return
      setSessions(available)
      const active = available.find(item => item.record_state && isActive(item.record_state))
      const wanted = preferred === undefined ? selection.current : preferred
      const selected = available.find(item => item.session_id === wanted)
      const session = selected ?? (preferred === null ? undefined : active)
      const id = session?.session_id ?? null
      if (!current(id)) changeSession(id)
      if (!id) return
      const status = await api.recordStatus(id)
      if (!latest() || !current(id)) return
      updateState(status.state, status.started_at_ms)
      try {
        await readTimeline(id)
      } catch (error) {
        // An active recorder can exist before its database has been created.
        if (!(error instanceof ApiError && error.status === 404 && isActive(status.state))) throw error
      }
    } catch (error) {
      if (latest()) setLoadError(apiErrorMessage(error))
    } finally {
      if (latest()) setLoading(false)
    }
  }, [changeSession, current, readTimeline, updateState])

  useEffect(() => {
    let saved: string | undefined
    try { saved = sessionStorage.getItem(SESSION_KEY) ?? undefined } catch {}
    void reload(saved)
    return () => {
      loadVersion.current++
      timelineRequest.current++
    }
  }, [reload])

  useEffect(() => () => window.clearTimeout(flashTimer.current), [])

  const selectSession = async (id: string | null) => {
    if (operation.current || isActive(recordStateRef.current)) return
    if (id === sessionId) return
    changeSession(id)
    await reload(id)
  }

  const jumpTo = useCallback((id: number) => {
    setSelectedId(id)
    flash(id)
  }, [flash])

  const refreshFromHardware = useCallback(async (opts?: { bumpRevision?: boolean; focusEventId?: number }) => {
    if (operation.current) return
    const id = selection.current
    if (!id) return
    try {
      await readTimeline(id)
      if (!current(id)) return
      if (opts?.focusEventId !== undefined && rawRef.current.some((item) => item.event_id === opts.focusEventId)) {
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
        if (status) updateState(status.state, status.started_at_ms)
      }
    } catch {
      // Ignore transient errors during hardware-triggered background refresh.
    }
  }, [current, flash, readTimeline, updateState])

  const toggleStar = async (id: number) => {
    const event = rawRef.current.find((item) => item.event_id === id)
    if (!event) return
    try {
      const result = await api.star({ sessionId }, id, !event.is_starred)
      if (!current(sessionId)) return
      showEvents(rawRef.current.map((item) => item.event_id === id
        ? { ...item, is_starred: result.is_starred, memory_strength: result.memory_strength }
        : item))
      notify('success', result.is_starred ? '已加星标' : '已取消星标')
    } catch (error) {
      if (current(sessionId)) notify('error', apiErrorMessage(error))
    }
  }

  const reviewEvent = async (eventId: number) => {
    if (!sessionId) return
    try {
      const state = await api.review(sessionId, eventId, Date.now())
      if (!current(sessionId)) return
      // Discard any timeline read that started before the review was saved.
      timelineRequest.current++
      const { last_reviewed_at, review_count, stability_hours, base_strength } = state
      showEvents(rawRef.current.map(event => event.event_id === eventId
        ? { ...event, last_reviewed_at, review_count, stability_hours, base_strength }
        : event))
      notify('success', '已记录这次复习')
      if (compactRef.current) await readTimeline(sessionId)
    } catch (error) {
      if (current(sessionId)) notify('error', apiErrorMessage(error))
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
    if (!sessionId || !isActive(recordState)) return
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
          await readTimeline(sessionId, isActive(status.state))
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404 && isActive(status.state))) throw error
        }
        if (cancelled || !current(sessionId) || operation.current) return
        setLoadError('')
        updateState(status.state, status.started_at_ms)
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
        setLoadError(apiErrorMessage(error))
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
  }, [current, notify, recordState, sessionId, readTimeline, updateState])

  const toggleRecording = async () => {
    const clickedAt = performance.now()
    if (operation.current || recordState === 'stopping' || recordState === 'indexing') return
    const stop = recordState === 'recording'
    if (loading || (loadError && !stop)) return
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
        updateState(status.state, status.started_at_ms)
        if (status.state === 'failed') notify('error', status.error ?? '本机采集失败')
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
    const enabled = !liveExclusions[app]
    void api.updatePrivacyShield({ presets: { [PRESET_KEY_BY_APP[app]]: enabled } })
      .then(syncShieldFromBackend).catch(error => notify('error', apiErrorMessage(error)))
  }

  const addCustomApp = useCallback(async (raw: string) => {
    if (operation.current || isActive(recordStateRef.current)) return
    const clean = raw.trim()
    if (!clean) return
    try {
      const shield = await api.addCustomPrivacyApp(clean)
      syncShieldFromBackend(shield)
    } catch (error) {
      notify('error', apiErrorMessage(error))
    }
  }, [notify, syncShieldFromBackend])

  const removeCustomApp = useCallback(async (app: string) => {
    if (operation.current || isActive(recordStateRef.current)) return
    try {
      const shield = await api.removeCustomPrivacyApp(app)
      syncShieldFromBackend(shield)
    } catch (error) {
      notify('error', apiErrorMessage(error))
    }
  }, [notify, syncShieldFromBackend])

  const forgetRecent = async () => {
    if (operation.current || isActive(recordStateRef.current)) return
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
    let cancelled = false
    void api.getPrivacyShield().then((shield) => {
      if (!cancelled) syncShieldFromBackend(shield)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [syncShieldFromBackend])

  const lastCompact = useRef(compact)
  useEffect(() => {
    if (lastCompact.current === compact) return
    lastCompact.current = compact
    if (sessionId) void readTimeline(sessionId).catch(error => {
      if (current(sessionId)) setLoadError(apiErrorMessage(error))
    })
  }, [compact, sessionId, readTimeline, current])

  // Find recordings started in another tab, and recover when the local service comes back.
  useEffect(() => {
    if (loading || isActive(recordState)) return
    let cancelled = false
    let timer: number
    const checkSessions = async () => {
      try {
        if (operation.current) return
        const available = await api.sessions()
        if (cancelled || operation.current || !current(sessionId)) return
        const active = available.find(item => item.record_state && isActive(item.record_state))
        const previous = sessions.find(item => item.session_id === sessionId)
        const selected = available.find(item => item.session_id === sessionId)
        if (loadError || (active && (!sessionId || active.session_id === sessionId)) ||
            (sessionId && (!selected || selected.events !== previous?.events || selected.end_ms !== previous?.end_ms))) {
          await reload(sessionId ?? active?.session_id)
        } else {
          setSessions(available)
        }
      } catch (error) {
        if (!cancelled && current(sessionId)) setLoadError(apiErrorMessage(error))
      } finally {
        if (!cancelled) timer = window.setTimeout(checkSessions, 3500)
      }
    }
    timer = window.setTimeout(checkSessions, 3500)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [current, loadError, loading, recordState, reload, sessionId, sessions])

  return {
    events, timelineEvents, loading, loadError, sessions, sessionId, selectSession, revision, hours, forgetPos, setForgetPos,
    selectedId, setSelectedId, selected, flashId, recordState, recordBusy, forgetBusy,
    recording: recordState === 'recording', modeLocked: isActive(recordState) || recordBusy || forgetBusy,
    elapsed, enableAsr, setEnableAsr, compact, setCompact, toggleRecording, blacklist: liveExclusions, toggleBlacklist,
    customApps: liveCustomApps, addCustomApp, removeCustomApp, syncShieldFromBackend, enableAllBlacklist,
    forgetRecent, toggleStar, reviewEvent, jumpTo, reload,
    refreshFromHardware, attention,
  }
}
