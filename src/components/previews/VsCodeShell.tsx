import type { ReactNode } from 'react'
import { CMT, MONO, Lines, SANS, TitleBar, type Seg } from './common'

interface Props {
  title: string
  tabs: string[]
  active: string
  code: Seg[][]
  panelTitle: string
  panelAccent: string
  panel: ReactNode
  status: string
  statusColor: string
  highlight?: number[]
  files?: string[]
}

const FILES = ['train.py', 'config.yaml', 'preprocess.py', 'model.py', 'tests/']

// VS Code 外壳：活动栏 + 资源管理器 + 标签页 + 代码区 + 底部面板 + 状态栏
export function VsCodeShell(p: Props) {
  const files = p.files ?? FILES
  return (
    <g>
      <rect width="640" height="360" fill="#0F1524" />
      <TitleBar title={p.title} bg="#0A0F1C" accent="#3B82F6" />
      <rect y="28" width="34" height="316" fill="#0A0F1C" />
      <g fill="none" stroke="#64748B" strokeWidth="1.4">
        <rect x="11" y="42" width="12" height="14" rx="2" stroke="#E2E8F0" />
        <circle cx="17" cy="76" r="5" />
        <path d="M12 98h10M12 102h10M12 106h6" />
        <path d="M13 124l4-5 4 5-4 5z" />
      </g>
      <rect x="34" y="28" width="116" height="316" fill="#0C1220" />
      <text x="44" y="46" fontFamily={SANS} fontSize="9" fill={CMT} letterSpacing="1">
        资源管理器
      </text>
      {files.map((f, i) => (
        <g key={f}>
          {f === p.active && <rect x="34" y={54 + i * 18} width="116" height="18" fill="#22D3EE" opacity="0.12" />}
          <text x="48" y={67 + i * 18} fontFamily={SANS} fontSize="10.5" fill={f === p.active ? '#E2E8F0' : '#94A3B8'}>
            {f}
          </text>
        </g>
      ))}
      <rect x="150" y="28" width="490" height="24" fill="#0A0F1C" />
      {p.tabs.map((t, i) => (
        <g key={t}>
          <rect x={150 + i * 112} y="28" width="110" height="24" fill={t === p.active ? '#0F1524' : '#0A0F1C'} />
          {t === p.active && <rect x={150 + i * 112} y="28" width="110" height="1.5" fill="#22D3EE" />}
          <text x={162 + i * 112} y="44" fontFamily={SANS} fontSize="10.5" fill={t === p.active ? '#E2E8F0' : '#64748B'}>
            {t}
          </text>
        </g>
      ))}
      {p.highlight?.map((row) => (
        <rect key={row} x="150" y={57 + row * 15} width="490" height="15" fill={p.panelAccent} opacity="0.13" />
      ))}
      <g fontFamily={MONO} fontSize="9.5" fill="#475569">
        {p.code.map((_, i) => (
          <text key={i} x="160" y={68 + i * 15}>
            {String(i + 80).padStart(3, ' ')}
          </text>
        ))}
      </g>
      <Lines x={192} y={68} lines={p.code} />
      <rect x="150" y="190" width="490" height="154" fill="#090E1A" />
      <rect x="150" y="190" width="490" height="1.5" fill={p.panelAccent} opacity="0.8" />
      <text x="162" y="206" fontFamily={SANS} fontSize="9.5" fill="#E2E8F0" letterSpacing="1">
        {p.panelTitle}
      </text>
      <text x="224" y="206" fontFamily={SANS} fontSize="9.5" fill={CMT}>
        问题　输出　调试控制台
      </text>
      <g transform="translate(160 218)">{p.panel}</g>
      <rect y="344" width="640" height="16" fill={p.statusColor} opacity="0.9" />
      <text x="10" y="355" fontFamily={SANS} fontSize="9.5" fill="#0B1020" fontWeight="600">
        {p.status}
      </text>
      <text x="520" y="355" fontFamily={SANS} fontSize="9.5" fill="#0B1020">
        Python 3.11 · UTF-8 · LF
      </text>
    </g>
  )
}
