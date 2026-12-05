import type { AppKey, EventKind, MemoryEvent } from '../types'

// Apple 系统色：浅色与深色各一套，数据语义色随外观切换
const PALETTE = {
  light: { cyan: '#32ADE6', coral: '#FF3B30', violet: '#AF52DE', emerald: '#34C759', amber: '#FFCC00', slate: '#8E8E93', blue: '#007AFF', pink: '#FF2D55', teal: '#30B0C7', edge: '#000000' },
  dark: { cyan: '#64D2FF', coral: '#FF453A', violet: '#BF5AF2', emerald: '#30D158', amber: '#FFD60A', slate: '#8E8E93', blue: '#0A84FF', pink: '#FF375F', teal: '#63E6E2', edge: '#FFFFFF' },
} as const

export type ThemeMode = 'light' | 'dark'

// 供 SVG 与行内样式读取的当前色板；applyTheme 会原地更新，渲染时读取即可
export const C = { ...PALETTE.dark }
export const APP_COLOR: Record<AppKey, string> = {
  'PDF阅读器': '', 'VS Code': '', Edge: '', Bilibili: '', '终端': '', '桌面': '', '音乐': '',
}

const THEME_KEY = 'cortexclip-theme'

export const applyTheme = (mode: ThemeMode): void => {
  Object.assign(C, PALETTE[mode])
  Object.assign(APP_COLOR, {
    'PDF阅读器': C.blue,
    'VS Code': C.cyan,
    Edge: C.teal,
    Bilibili: C.pink,
    '终端': C.emerald,
    '桌面': C.slate,
    '音乐': C.amber,
  })
  document.documentElement.classList.toggle('dark', mode === 'dark')
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch {
    /* 隐私模式下忽略 */
  }
}

export const initialTheme = (): ThemeMode => {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(THEME_KEY)
  } catch {
    saved = null
  }
  if (saved === 'light' || saved === 'dark') return saved
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

applyTheme(initialTheme())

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
