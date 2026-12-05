import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MemoryEvent } from '../types'
import { api } from '../api/client'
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
  const [blacklist, setBlacklist] = useState<Record<BlacklistApp, boolean>>({
    微信: true,
    密码管理器: true,
    银行网页: true,
  })
  const flashTimer = useRef<number | undefined>(undefined)

  const hours = hoursAt(forgetPos)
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
      if (next) notify('success', `⭐ 突触强化完成：${shortTime(cur.time)} 的记忆已固化为长期记忆，不再随时间遗忘`)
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
        setRaw((prev) => {
          const known = new Set(prev.map((e) => e.event_id))
          const fresh = list.filter((e) => !known.has(e.event_id))
          const newest = fresh[fresh.length - 1]
          if (newest) {
            flash(newest.event_id)
            if (newest.salience_score >= HIGH_SALIENCE) notify('warn', `捕获高显著事件：${shortTime(newest.time)} ${newest.app}`)
          }
          return list
        })
      })
    }, RECORD_INTERVAL_MS)
    return () => {
      window.clearInterval(tick)
      window.clearInterval(feed)
    }
  }, [recording, flash, notify])

  const toggleRecording = useCallback(() => {
    setRecording((on) => {
      if (on) notify('info', '已暂停采集，本地时间轴保持不变')
      else {
        setElapsed(0)
        notify('success', '开始本地采集：屏幕 + 麦克风，数据不出设备')
      }
      return !on
    })
  }, [notify])

  const toggleBlacklist = useCallback(
    (app: BlacklistApp) => {
      setBlacklist((b) => {
        const on = !b[app]
        notify(on ? 'success' : 'warn', on ? `已屏蔽「${app}」，该应用画面不会被采集` : `已解除「${app}」屏蔽，请注意隐私风险`)
        return { ...b, [app]: on }
      })
    },
    [notify],
  )

  // 一键遗忘最近 5 分钟：物理删除时间轴末尾 2 条事件
  const forgetRecent = useCallback(() => {
    const ids = [...raw]
      .sort((a, b) => timeToSec(a.time) - timeToSec(b.time))
      .slice(-2)
      .map((e) => e.event_id)
    if (!ids.length) return notify('info', '时间轴为空，没有可遗忘的记忆')
    const gone = api.forgetRecent(ids)
    const remaining = raw.filter((e) => !gone.includes(e.event_id))
    setRaw(remaining)
    setSelectedId((cur) => (cur !== null && gone.includes(cur) ? remaining[remaining.length - 1]?.event_id ?? null : cur))
    notify('error', `🛡️ 已物理删除最近 5 分钟的 ${gone.length} 条记忆，数据无法恢复`)
  }, [raw, notify])

  return {
    events, loading, hours, forgetPos, setForgetPos, selectedId, setSelectedId, selected, flashId,
    recording, elapsed, toggleRecording, blacklist, toggleBlacklist, forgetRecent,
    toggleStar, jumpTo, reload, attention,
  }
}
