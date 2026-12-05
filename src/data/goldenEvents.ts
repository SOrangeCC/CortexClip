import type { MemoryEvent } from '../types'
import { goldenA } from './goldenA'
import { goldenB } from './goldenB'
import { goldenC } from './goldenC'

// 12 条黄金事件：10:02 – 10:28，开发者排查 CUDA OOM 的完整因果链
export const GOLDEN_EVENTS: MemoryEvent[] = [...goldenA, ...goldenB, ...goldenC]

// 事件 3 与事件 10 构成「既视感唤醒」的触发对
export const DEJAVU_SOURCE_ID = 10
export const DEJAVU_TARGET_ID = 3

export const cloneGolden = (): MemoryEvent[] =>
  GOLDEN_EVENTS.map((e) => ({
    ...e,
    keywords: [...e.keywords],
    asr: e.asr.map((a) => ({ ...a })),
    breakdown: { ...e.breakdown },
  }))
