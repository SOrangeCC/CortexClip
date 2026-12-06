import { TrendingUp } from 'lucide-react'
import type { AttentionItem } from '../../lib/attention'
import { useEasedList } from '../../lib/useEased'

interface Props {
  items: AttentionItem[]
}

export function AttentionBars({ items }: Props) {
  const eased = useEasedList(items.map((i) => i.value), 700)
  return (
    <section className="rounded-[14px] bg-fill p-3.5" aria-label="个人注意力偏好">
      <div className="mb-3 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[13px] font-semibold text-label">
          <TrendingUp size={14} strokeWidth={1.8} className="text-label2" />
          个人注意力偏好
        </span>
        <span className="text-[11px] text-label2">按应用统计切片占比</span>
      </div>
      <div className="space-y-3">
        {!items.length && <p className="text-[12px] text-label2">采集到情景切片后显示应用占比。</p>}
        {items.map((it, i) => (
          <div key={it.topic}>
            <div className="mb-1 flex items-center justify-between text-[12px]">
              <span className="text-label">{it.topic}</span>
              <span className="flex items-center gap-1.5 tabular-nums">
                {it.starredCount > 0 && <span className="rounded-full bg-violetx/25 px-1.5 text-[10.5px] text-violetx">已星标 {it.starredCount}</span>}
                <span className="text-label2">{Math.round(eased[i] ?? it.value)}%</span>
              </span>
            </div>
            <div className="h-[5px] overflow-hidden rounded-full bg-track">
              <div className="h-full rounded-full" style={{ width: `${eased[i] ?? it.value}%`, background: it.color }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
