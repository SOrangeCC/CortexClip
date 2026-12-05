import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MemoryEvent } from '../types'
import { api, apiConfig, errorText } from '../api/client'
import { computeAttention } from '../lib/attention'
import { applyForgetting, hoursAt } from '../lib/forgetting'
import { shortTime, timeToSec } from '../lib/time'
import { HIGH_SALIENCE } from '../lib/theme'
import type { Notify } from './useToasts'

export const RECORD_INTERVAL_MS = 4000
const FLASH_MS = 2400

export const BLACKLIST_APPS = ['微信', '密码管理器', '银行网页'] as const
export type BlacklistApp = (typeof BLACKLIST_APPS)[number]

// 事件、遗忘滑块、选中态、录制、隐私盾：时间线相关的全部状态
export function useEvents(notify: Notify) {
  const [raw, setRaw] = useState<MemoryEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [forgetPos, setForgetPos] = useState(0)
  const [selectedId, setSelectedId] = useState<number | null>(2)
  const [flashId, setFlashId] = useState<number | null>(null)
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [finishing, setFinishing] = useState(false)
  const [blacklist, setBlacklist] = useState<Record<BlacklistApp, boolean>>({
    微信: true,
    密码管理器: true,
    银行网页: true,
  })
  const flashTimer = useRef<number | undefined>(undefined)
  const rawRef = useRef<MemoryEvent[]>([])

  const hours = hoursAt(forgetPos)
  rawRef.current = raw
  const events = useMemo(() => applyForgetting(raw, hours), [raw, hours])
  const attention = useMemo(() => computeAttention(raw), [raw])
  const selected = useMemo(() => events.find((e) => e.event_id === selectedId) ?? null, [events, selectedId])

  const reload = useCallback(async () => {
    const list = await api.timeline()
    setRaw(list)
    setLoading(false)
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const flash = useCallback((id: number) => {
    setFlashId(id)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlashId(null), FLASH_MS)
  }, [])

  const jumpTo = useCallback(
    (id: number) => {
      setSelectedId(id)
      flash(id)
    },
    [flash],
  )

  const toggleStar = useCallback(
    async (id: number) => {
      const cur = raw.find((e) => e.event_id === id)
      if (!cur) return
      const next = !cur.is_starred
      const res = await api.star(id, next)
      setRaw((list) =>
        list.map((e) => (e.event_id === id ? { ...e, is_starred: res.is_starred, memory_strength: res.memory_strength } : e)),
      )
      if (next) notify('success', `突触强化完成：${shortTime(cur.time)} 的记忆已固化为长期记忆，不再随时间遗忘`)
      else notify('info', '已取消星标，该记忆将重新沿遗忘曲线衰减')
    },
    [raw, notify],
  )

  // 录制：每 4 秒追加一条新事件，波形实时跳变
  useEffect(() => {
    if (!recording) return
    const tick = window.setInterval(() => setElapsed((n) => n + 1), 1000)
    const feed = window.setInterval(() => {
      void api.recordTick().then((list) => {
        const known = new Set(rawRef.current.map((e) => e.event_id))
        const newest = list.filter((e) => !known.has(e.event_id)).pop()
        setRaw(list)
        if (!newest) return
        flash(newest.event_id)
        if (newest.salience_score >= HIGH_SALIENCE) notify('warn', `捕获高显著事件：${shortTime(newest.time)} ${newest.app}`)
      })
    }, RECORD_INTERVAL_MS)
    return () => {
      window.clearInterval(tick)
      window.clearInterval(feed)
    }
  }, [recording, flash, notify])

  // 开始：Live 请求后端 /record/start；Mock 只在本地计时
  const startRecording = useCallback(async () => {
    try {
      const st = await api.recordStart()
      setElapsed(0)
      if (st.state === 'stopping' || st.state === 'indexing') {
        setFinishing(true)
        return notify('info', '后端正在收尾上一次采集，完成后可再次开始')
      }
      setRecording(true)
      notify('success', apiConfig.MOCK_MODE ? '开始本地采集：屏幕 + 麦克风，数据不出设备' : '已通知后端开始采集；停止后会建立索引并刷新时间轴')
    } catch (e) {
      notify('error', `无法开始录制：${errorText(e)}`)
    }
  }, [notify])

  // 停止：Live 下后端还要收尾并建立索引（stopping → indexing → stopped），进入 finishing 轮询
  const stopRecording = useCallback(async () => {
    try {
      const st = await api.recordStop()
      setRecording(false)
      if (st.state === 'recording' || st.state === 'stopping' || st.state === 'indexing') {
        setFinishing(true)
        notify('info', '已请求停止，正在建立索引…')
      } else {
        notify('info', apiConfig.MOCK_MODE ? '已暂停采集，本地时间轴保持不变' : '采集已停止')
      }
    } catch (e) {
      notify('error', `无法停止录制：${errorText(e)}`)
    }
  }, [notify])

  const toggleRecording = useCallback(() => {
    if (finishing) return
    void (recording ? stopRecording() : startRecording())
  }, [finishing, recording, startRecording, stopRecording])

  useEffect(() => {
    if (!finishing) return
    let cancelled = false
    let inFlight = false
    const poll = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const st = await api.recordStatus()
        if (cancelled) return
        if (st.state === 'stopped' || st.state === 'failed' || st.state === 'idle') {
          setFinishing(false)
          await reload()
          if (st.state === 'failed') notify('error', `采集或索引失败：${st.error ?? '后端未给出原因'}`)
          else if (st.warnings?.length) notify('warn', `索引完成，但有提示：${st.warnings[0]}`)
          else notify('success', '索引完成，时间轴已刷新')
        }
      } catch (e) {
        if (cancelled) return
        setFinishing(false)
        notify('error', `读取录制状态失败：${errorText(e)}`)
      } finally {
        inFlight = false
      }
    }
    const id = window.setInterval(() => void poll(), 1500)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [finishing, reload, notify])

  const toggleBlacklist = useCallback(
    (app: BlacklistApp) => {
      const on = !blacklist[app]
      const note = apiConfig.MOCK_MODE ? '' : '（后端的黑名单参数尚未接入，Live 采集不受此开关影响）'
      notify(on ? 'success' : 'warn', (on ? `已屏蔽「${app}」，该应用画面不会被采集` : `已解除「${app}」屏蔽，请注意隐私风险`) + note)
      setBlacklist((b) => ({ ...b, [app]: on }))
    },
    [blacklist, notify],
  )

  // 一键遗忘最近 5 分钟：Mock 删除时间轴末尾 2 条；Live 由后端按时间窗口物理删除画面、音频与索引
  const forgetRecent = useCallback(async () => {
    const ids = [...rawRef.current]
      .sort((a, b) => timeToSec(a.time) - timeToSec(b.time))
      .slice(-2)
      .map((e) => e.event_id)
    if (!ids.length) return notify('info', '时间轴为空，没有可遗忘的记忆')
    try {
      const gone = (await api.forgetRecent(ids)).deleted_event_ids
      if (!gone.length) return notify('info', '最近 5 分钟内没有可遗忘的记忆')
      const remaining = rawRef.current.filter((e) => !gone.includes(e.event_id))
      setRaw(remaining)
      setSelectedId((cur) => (cur !== null && gone.includes(cur) ? remaining[remaining.length - 1]?.event_id ?? null : cur))
      notify('error', `已物理删除最近 5 分钟的 ${gone.length} 条记忆，数据无法恢复`)
    } catch (e) {
      notify('error', `无法遗忘：${errorText(e)}`)
    }
  }, [notify])

  return {
    events, loading, hours, forgetPos, setForgetPos, selectedId, setSelectedId, selected, flashId,
    recording, finishing, elapsed, toggleRecording, blacklist, toggleBlacklist, forgetRecent,
    toggleStar, jumpTo, reload, attention,
  }
}
