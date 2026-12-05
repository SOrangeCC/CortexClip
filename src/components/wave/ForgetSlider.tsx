import { Clock, Info } from 'lucide-react'
import { FORGET_STOPS, hoursLabel } from '../../lib/forgetting'

interface Props {
  pos: number
  hours: number
  onChange: (pos: number) => void
}

// 艾宾浩斯遗忘时间模拟滑块：拖动后未星标事件沿 R = exp(-t/S) 衰减，星标事件保持 100%
export function ForgetSlider({ pos, hours, onChange }: Props) {
  const fill = (pos / (FORGET_STOPS.length - 1)) * 100
  return (
    <div className="cc-forget w-[330px] max-w-full shrink-0 rounded-[14px] bg-fill px-4 py-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-label">
          <Clock size={13} strokeWidth={1.8} className="text-label2" />
          艾宾浩斯遗忘时间模拟
        </div>
        <span className="rounded-full bg-track px-2 py-0.5 text-[12px] tabular-nums text-label">
          t = {hoursLabel(hours)}
        </span>
      </div>
      <div className="relative mt-3 h-6">
        <div className="absolute left-0 right-0 top-1/2 h-[4px] -translate-y-1/2 rounded-full bg-track" />
        <div
          className="absolute left-0 top-1/2 h-[4px] -translate-y-1/2 rounded-full bg-accent"
          style={{ width: `${fill}%` }}
        />
        <input
          type="range"
          min={0}
          max={FORGET_STOPS.length - 1}
          step={0.01}
          value={pos}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-label="遗忘时间模拟"
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
        <div
          className="pointer-events-none absolute top-1/2 h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,.3),0_0_0_0.5px_rgba(0,0,0,.1)]"
          style={{ left: `${fill}%` }}
        />
      </div>
      <div className="mt-1.5 flex justify-between">
        {FORGET_STOPS.map((s, i) => (
          <button
            key={s.label}
            type="button"
            onClick={() => onChange(i)}
            className={`rounded px-1 text-[11px] transition-colors ${
              Math.abs(pos - i) < 0.5 ? 'font-semibold text-label' : 'text-label2 hover:text-label'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="mt-2 flex items-start gap-1.5 text-[11px] leading-snug text-label2">
        <Info size={11} className="mt-px shrink-0" />
        <span>未星标记忆沿遗忘曲线衰减变暗，星标记忆保持 100% 强度</span>
      </div>
    </div>
  )
}
