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

// 记忆稳定性 S（小时）：显著度越高，遗忘越慢
// 下限抬到 24h —— 原来 8h 的下限会让低显著事件（VLM 常见 0.1~0.3）在 +12 小时就衰减到 15%，
// 到 +3 天直接归零，滑块后两档看不出任何差别。
export const stabilityHours = (salience: number): number => 24 + 150 * salience * salience

// 长期记忆平台：艾宾浩斯曲线的渐近线约 20%，记忆衰减到平台后不再继续下降
export const RETENTION_FLOOR = 0.18

// 艾宾浩斯遗忘曲线 R = (FLOOR + (1 - FLOOR)·exp(-t / S))；星标突触强化后固定为 1.0
export const decayedStrength = (e: MemoryEvent, hours: number): number => {
  if (e.is_starred) return 1
  const retention =
    RETENTION_FLOOR + (1 - RETENTION_FLOOR) * Math.exp(-hours / stabilityHours(e.salience_score))
  return e.base_strength * retention
}

export const applyForgetting = (events: MemoryEvent[], hours: number): MemoryEvent[] =>
  events.map((e) => ({ ...e, memory_strength: decayedStrength(e, hours) }))

export const hoursLabel = (hours: number): string => {
  if (hours < 0.5) return '此刻'
  if (hours < 24) return `+${Math.round(hours)}小时`
  return `+${Number((hours / 24).toFixed(1))}天`
}

export const HARDWARE_DECAY_MAX_STEP = 10

export const decayStepToForgetPos = (step: number): number => {
  const clamped = Math.min(HARDWARE_DECAY_MAX_STEP, Math.max(0, Number.isFinite(step) ? step : 0))
  return (clamped / HARDWARE_DECAY_MAX_STEP) * (FORGET_STOPS.length - 1)
}
