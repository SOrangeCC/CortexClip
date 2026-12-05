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
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="label-dim">显著度拆解</span>
        <span className="font-mono text-[12px]" style={{ color }}>
          综合 {Math.round(total * 100)}%
        </span>
      </div>
      <div className="space-y-2.5">
        {ROWS.map((r) => (
          <div key={r.key} title={r.hint}>
            <div className="mb-1 flex justify-between text-[11px]">
              <span className="text-slate-300">{r.label}</span>
              <span className="font-mono text-slate-400">{Math.round(breakdown[r.key] * 100)}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full transition-all duration-700"
                style={{
                  width: `${Math.round(breakdown[r.key] * 100)}%`,
                  background: `linear-gradient(90deg, ${color}66, ${color})`,
                  boxShadow: `0 0 8px ${color}88`,
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
