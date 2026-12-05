import type { ReactNode } from 'react'

export const MONO = "'JetBrains Mono','Cascadia Code',Consolas,'Microsoft YaHei',monospace"
export const SANS = "Inter,'PingFang SC','Microsoft YaHei',sans-serif"

export const TXT = '#CBD5E1'
export const KW = '#C084FC'
export const STR = '#86EFAC'
export const NUM = '#FBBF24'
export const FN = '#60A5FA'
export const CMT = '#64748B'
export const ERR = '#F43F5E'
export const OK = '#10B981'

export type Seg = [string, string]

export function PreviewSvg({ label, children }: { label: string; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 640 360"
      preserveAspectRatio="xMidYMid slice"
      className="block h-full w-full"
      role="img"
      aria-label={label}
    >
      {children}
    </svg>
  )
}

interface LinesProps {
  x: number
  y: number
  lines: Seg[][]
  lh?: number
  size?: number
}

// 逐行绘制带语法着色的等宽文本
export function Lines({ x, y, lines, lh = 15, size = 10.5 }: LinesProps) {
  return (
    <g fontFamily={MONO} fontSize={size} style={{ whiteSpace: 'pre' }}>
      {lines.map((segs, i) => (
        <text key={i} x={x} y={y + i * lh}>
          {segs.map(([t, c], j) => (
            <tspan key={j} fill={c}>
              {t}
            </tspan>
          ))}
        </text>
      ))}
    </g>
  )
}

// 灰色占位文本条，用来模拟正文段落
export function Bars({ x, y, widths, h = 5, gap = 11, fill = '#94A3B8', opacity = 0.5 }: {
  x: number
  y: number
  widths: number[]
  h?: number
  gap?: number
  fill?: string
  opacity?: number
}) {
  return (
    <g fill={fill} opacity={opacity}>
      {widths.map((w, i) => (
        <rect key={i} x={x} y={y + i * gap} width={w} height={h} rx={h / 2} />
      ))}
    </g>
  )
}

// Windows 风格标题栏：图标 + 标题 + 右侧窗口控制
export function TitleBar({ title, bg = '#0B1020', fg = '#94A3B8', accent = '#22D3EE' }: {
  title: string
  bg?: string
  fg?: string
  accent?: string
}) {
  return (
    <g>
      <rect width="640" height="28" fill={bg} />
      <rect x="10" y="8" width="12" height="12" rx="3" fill={accent} opacity="0.9" />
      <text x="30" y="18.5" fontFamily={SANS} fontSize="10.5" fill={fg}>
        {title}
      </text>
      <g stroke={fg} strokeWidth="1" fill="none" opacity="0.8">
        <path d="M566 14h10" />
        <rect x="592.5" y="9.5" width="9" height="9" />
        <path d="M618 9l9 10M627 9l-9 10" />
      </g>
    </g>
  )
}

// Edge 浏览器外壳：标签页 + 地址栏，内容区从 y=62 开始
export function BrowserShell({ tab, url, dark = true, children }: {
  tab: string
  url: string
  dark?: boolean
  children: ReactNode
}) {
  const strip = dark ? '#161B22' : '#DEE1E6'
  const bar = dark ? '#0D1117' : '#FFFFFF'
  const fg = dark ? '#C9D1D9' : '#202124'
  return (
    <g>
      <rect width="640" height="62" fill={strip} />
      <path d="M8 30 q0-8 8-8 h150 q8 0 8 8 v0z" fill={bar} />
      <rect x="8" y="22" width="166" height="40" rx="8" fill={bar} />
      <circle cx="24" cy="38" r="5" fill="#2DD4BF" />
      <text x="36" y="42" fontFamily={SANS} fontSize="10" fill={fg}>
        {tab.length > 22 ? `${tab.slice(0, 22)}…` : tab}
      </text>
      <path d="M156 34l6 6m0-6l-6 6" stroke={fg} strokeWidth="1" opacity="0.6" />
      <text x="188" y="42" fontFamily={SANS} fontSize="14" fill={fg} opacity="0.5">
        +
      </text>
      <rect y="30" width="640" height="32" fill={bar} />
      <g stroke={fg} strokeWidth="1.2" fill="none" opacity="0.6">
        <path d="M18 46h10m-4-4l-4 4 4 4" />
        <path d="M44 46h10m-4-4l4 4-4 4" />
        <path d="M72 43a5 5 0 1 0 2 4m0-6v4h-4" />
      </g>
      <rect x="92" y="36" width="470" height="20" rx="10" fill={dark ? '#21262D' : '#EEF1F6'} />
      <path d="M106 43v-2a3 3 0 0 1 6 0v2m-7 0h8v6h-8z" stroke="#10B981" strokeWidth="1" fill="none" />
      <text x="122" y="50" fontFamily={SANS} fontSize="10" fill={fg} opacity="0.85">
        {url}
      </text>
      <circle cx="590" cy="46" r="8" fill="#22D3EE" opacity="0.25" />
      <g fill={fg} opacity="0.6">
        <circle cx="616" cy="42" r="1.4" />
        <circle cx="616" cy="46" r="1.4" />
        <circle cx="616" cy="50" r="1.4" />
      </g>
      {children}
    </g>
  )
}
