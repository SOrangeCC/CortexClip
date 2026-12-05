/*! From Uiverse.io by bhaveshxrawat - https://uiverse.io/bhaveshxrawat/dangerous-quail-58
 * MIT License, Copyright (c) bhaveshxrawat (Bhavesh Rawat) */
import { TrendingUp } from 'lucide-react'
import type { AttentionItem } from '../../lib/attention'
import { useEasedList } from '../../lib/useEased'

interface Props {
  items: AttentionItem[]
}

// 个人注意力偏好：每次星标巩固都会强化对应主题（突触强化）
export function AttentionBars({ items }: Props) {
  const eased = useEasedList(items.map((i) => i.value), 700)
  return (
    <section className="cc-attention-card" aria-label="个人注意力偏好">
      <div className="cc-attention-content">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-200">
          <TrendingUp size={13} className="text-cyanx" />
          个人注意力偏好
        </span>
        <span className="text-[10px] text-slate-500">随星标实时更新</span>
      </div>
      <div className="space-y-2.5">
        {items.map((it, i) => (
          <div key={it.topic}>
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="text-slate-300">{it.topic}</span>
              <span className="flex items-center gap-1.5 font-mono">
                {it.starredCount > 0 && <span className="rounded bg-violetx/20 px-1 text-[9.5px] text-violetx">+{it.starredCount * 4}</span>}
                <span className="text-slate-400">{Math.round(eased[i] ?? it.value)}%</span>
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${eased[i] ?? it.value}%`,
                  background: `linear-gradient(90deg, ${it.color}55, ${it.color})`,
                  boxShadow: `0 0 8px ${it.color}77`,
                }}
              />
            </div>
          </div>
        ))}
      </div>
      </div>
    </section>
  )
}
