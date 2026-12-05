import type { AppKey, EventKind, MemoryEvent } from '../types'

export const C = {
  void: '#070B14',
  deep: '#0D1322',
  cyan: '#22D3EE',
  coral: '#F43F5E',
  violet: '#A78BFA',
  emerald: '#10B981',
  amber: '#FBBF24',
  slate: '#64748B',
} as const

export const APP_COLOR: Record<AppKey, string> = {
  'PDF阅读器': '#60A5FA',
  'VS Code': '#22D3EE',
  Edge: '#2DD4BF',
  Bilibili: '#F472B6',
  '终端': '#10B981',
  '桌面': '#64748B',
  '音乐': '#FBBF24',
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
