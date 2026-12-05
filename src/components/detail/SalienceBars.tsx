import type { SalienceBreakdown } from '../../types'

interface Props {
  breakdown: SalienceBreakdown
  total: number
  color: string
}

const ROWS: Array<{ key: keyof SalienceBreakdown; label: string; hint: string }> = [
  { key: 'visual', label: '画面突变度', hint: '相邻帧差异、红色文本、窗口切换' },
  { key: 'speech', label: '语音密度', hint: '单位时间内的有效语音与情绪起伏' },
  { key: 'semantic', label: '语义重要度', hint: 'VLM 对内容与当前任务相关性的判断' },
]

export function SalienceBars({ breakdown, total, color }: Props) {
  return (
    <div className="rounded-[12px] bg-fill p-3">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="label-dim">显著度拆解</span>
        <span className="text-[12px] tabular-nums" style={{ color }}>
          综合 {Math.round(total * 100)}%
        </span>
      </div>
      <div className="space-y-2.5">
        {ROWS.map((r) => (
          <div key={r.key} title={r.hint}>
            <div className="mb-1 flex justify-between text-[12px]">
              <span className="text-label">{r.label}</span>
              <span className="tabular-nums text-label2">{Math.round(breakdown[r.key] * 100)}%</span>
            </div>
            <div className="h-[4px] overflow-hidden rounded-full bg-track">
              <div
                className="h-full rounded-full transition-all duration-700"
                style={{ width: `${Math.round(breakdown[r.key] * 100)}%`, background: color }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
