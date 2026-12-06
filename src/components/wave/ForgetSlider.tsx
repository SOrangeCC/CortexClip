import { Clock, Info } from 'lucide-react'
import { useEffect } from 'react'
import { FORGET_STOPS, hoursLabel } from '../../lib/forgetting'

interface Props {
  pos: number
  hours: number
  onChange: (pos: number) => void
  onDragChange: (dragging: boolean) => void
}

export function ForgetSlider({ pos, hours, onChange, onDragChange }: Props) {
  const fill = (pos / (FORGET_STOPS.length - 1)) * 100
  useEffect(() => () => onDragChange(false), [onDragChange])

  return (
    <div className="cc-forget w-[330px] max-w-full shrink-0 rounded-[14px] bg-fill px-4 py-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-label">
          <Clock size={13} strokeWidth={1.8} className="text-label2" />
          预览未来的记忆强度
        </div>
        <span className="rounded-full bg-track px-2 py-0.5 text-[12px] tabular-nums text-label">
          {hoursLabel(hours)}
        </span>
      </div>
      <div className="relative mt-3 h-6">
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-[11px] top-1/2 h-1 -translate-y-1/2 rounded-full bg-track">
          <div className="h-full rounded-full bg-accent" style={{ width: `${fill}%` }} />
        </div>
        <input
          type="range"
          min={0}
          max={FORGET_STOPS.length - 1}
          step={0.01}
          value={pos}
          onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            onDragChange(true)
          }}
          onLostPointerCapture={(e) => { if (e.isPrimary) onDragChange(false) }}
          aria-label="预览遗忘时间"
          aria-valuetext={hoursLabel(hours)}
          className="cc-forget-range absolute inset-0 h-full w-full cursor-pointer"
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
        <span>强度从录制或上次复习时起估算。复习后衰减变慢，星标切片固定为 100%。</span>
      </div>
    </div>
  )
}
