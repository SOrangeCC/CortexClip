import type { MemoryEvent } from '../types'

export interface ForgetStop {
  label: string
  hours: number
}

export const FORGET_STOPS: ForgetStop[] = [
  { label: '此刻', hours: 0 },
  { label: '+12小时', hours: 12 },
  { label: '+3天', hours: 72 },
  { label: '+7天', hours: 168 },
]

// 滑块位置 pos ∈ [0, 3]，在相邻刻度之间线性插值为小时数
export const hoursAt = (pos: number): number => {
  const last = FORGET_STOPS.length - 1
  const p = Math.min(last, Math.max(0, pos))
  const i = Math.min(last - 1, Math.floor(p))
  const a = FORGET_STOPS[i].hours
  const b = FORGET_STOPS[i + 1].hours
  return a + (b - a) * (p - i)
}

// New recordings carry the model's stability from the backend. Older responses
// without it use the original salience-based stability.
export const decayedStrength = (e: MemoryEvent, previewHours: number, nowMs: number): number => {
  if (e.is_starred) return 1
  const anchor = e.last_reviewed_at ?? e.recorded_at
  const ageHours = anchor == null ? 0 : (nowMs - anchor) / 3_600_000
  const elapsed = Math.max(0, ageHours + previewHours)
  const stability = e.stability_hours ?? (24 + 150 * e.salience_score ** 2) * (1 + Math.min(e.review_count ?? 0, 8))
  return e.base_strength * Math.exp(-elapsed / stability)
}

export const applyForgetting = (events: MemoryEvent[], previewHours: number, nowMs: number): MemoryEvent[] =>
  events.map((e) => ({ ...e, memory_strength: decayedStrength(e, previewHours, nowMs) }))

export const hoursLabel = (hours: number): string => {
  if (hours === 0) return '此刻'
  if (hours < 1) return `+${Math.round(hours * 60)}分钟`
  if (hours < 24) return `+${Math.round(hours)}小时`
  return `+${Number((hours / 24).toFixed(1))}天`
}

export const HARDWARE_DECAY_MAX_STEP = 10

export const decayStepToForgetPos = (step: number): number => {
  const clamped = Math.min(HARDWARE_DECAY_MAX_STEP, Math.max(0, Number.isFinite(step) ? step : 0))
  return (clamped / HARDWARE_DECAY_MAX_STEP) * (FORGET_STOPS.length - 1)
}
