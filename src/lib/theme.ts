import type { AppKey, EventKind, MemoryEvent } from '../types'

export const C = {
  void: '#0A0F1C',
  deep: '#0D1322',
  cyan: '#5AC8FA',
  coral: '#FF6B81',
  violet: '#B4A0F5',
  emerald: '#34C77B',
  amber: '#FFD60A',
  slate: '#8E96A8',
} as const

export const APP_COLOR: Record<AppKey, string> = {
  'PDF阅读器': '#6EA8FF',
  'VS Code': '#5AC8FA',
  Edge: '#5DD6C0',
  Bilibili: '#FF8AB0',
  '终端': '#34C77B',
  '桌面': '#8E96A8',
  '音乐': '#FFD60A',
}

export const KIND_LABEL: Record<EventKind, string> = {
  paper: '论文精读',
  traceback: '首次 CUDA OOM',
  issue: 'GitHub Issue',
  docs: '官方文档',
  video: 'B 站量化教程',
  idle: '桌面空闲',
  music: '切歌',
  edit: '改 batch_size',
  scale: '调图像缩放',
  traceback2: '再次 OOM',
  run: '修复重跑',
  success: '190 passed',
}

export const HIGH_SALIENCE = 0.85

type ToneSource = Pick<MemoryEvent, 'is_starred' | 'salience_score' | 'category'>

// 语义配色：星标=紫，高显著异常=珊瑚红，空闲=灰，其余=青
export const eventColor = (e: ToneSource): string => {
  if (e.is_starred) return C.violet
  if (e.salience_score >= HIGH_SALIENCE) return C.coral
  if (e.category === 'idle') return C.slate
  return C.cyan
}

export const eventToneName = (e: ToneSource): string => {
  if (e.is_starred) return '已巩固'
  if (e.salience_score >= HIGH_SALIENCE) return '高显著异常'
  if (e.category === 'idle') return '低显著'
  return '常规认知'
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
