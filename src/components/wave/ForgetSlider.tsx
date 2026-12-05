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
    <div className="cc-forget glass w-[300px] max-w-full shrink-0 rounded-xl px-3 py-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-200">
          <Clock size={13} className="text-cyanx" />
          艾宾浩斯遗忘时间模拟
        </div>
        <span className="rounded-md bg-cyanx/10 px-2 py-0.5 font-mono text-[11px] text-cyanx">
          t = {hoursLabel(hours)}
        </span>
      </div>
      <div className="relative mt-3 h-5">
        <div className="absolute left-0 right-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/10" />
        <div
          className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-gradient-to-r from-cyanx to-violetx"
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
          className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-cyanx bg-void shadow-[0_0_12px_#22D3EE]"
          style={{ left: `${fill}%` }}
        />
      </div>
      <div className="mt-1.5 flex justify-between">
        {FORGET_STOPS.map((s, i) => (
          <button
            key={s.label}
            onClick={() => onChange(i)}
            className={`rounded px-1 text-[10.5px] transition-colors ${
              Math.abs(pos - i) < 0.5 ? 'text-cyanx' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="mt-2 flex items-start gap-1.5 text-[10.5px] leading-snug text-slate-500">
        <Info size={11} className="mt-px shrink-0" />
        <span>未星标记忆沿遗忘曲线衰减变暗，星标记忆保持 100% 强度</span>
      </div>
    </div>
  )
}
