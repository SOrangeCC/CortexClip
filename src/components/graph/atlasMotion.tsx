import { useCallback, useEffect, useRef } from 'react'
import { Pause, Play } from 'lucide-react'

export function RotationButton({ enabled, onToggle }: { enabled: boolean; onToggle: () => void }) {
  const action = enabled ? '暂停自动旋转' : '开启自动旋转'
  return <button type="button" className="cc-rotation-button" aria-label={action} title={action}
    aria-pressed={enabled} onClick={onToggle}>{enabled ? <Pause size={15} /> : <Play size={15} />}</button>
}

export function useAtlasMotion(enabled: boolean, onStep: (dtSeconds: number) => void) {
  const tick = useRef(onStep)
  tick.current = onStep
  const pausedUntil = useRef(0)
  const interrupt = useCallback(() => { pausedUntil.current = performance.now() + 1800 }, [])
  useEffect(() => {
    if (!enabled) return
    const dialog = window.frameElement?.closest('dialog')
    let frame = 0, last = 0
    function step(now: number) {
      if (last && now - last >= 1000 / 30 - 1) {
        if (now >= pausedUntil.current) tick.current(Math.min(.08, (now - last) / 1000))
        last = now
      } else if (!last) last = now
      frame = requestAnimationFrame(step)
    }
    function sync() {
      cancelAnimationFrame(frame)
      last = 0
      if (!document.hidden && (!dialog || dialog.open)) frame = requestAnimationFrame(step)
    }
    const observer = dialog ? new MutationObserver(sync) : null
    if (dialog) observer?.observe(dialog, { attributes: true, attributeFilter: ['open'] })
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      observer?.disconnect()
      document.removeEventListener('visibilitychange', sync)
      cancelAnimationFrame(frame)
    }
  }, [enabled])
  return { interrupt }
}

export function useAtlasTween() {
  const frame = useRef(0)
  const cancel = useCallback(() => { cancelAnimationFrame(frame.current); frame.current = 0 }, [])
  useEffect(() => cancel, [cancel])
  const run = useCallback((apply: (fraction: number) => void) => {
    cancel()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { apply(1); return }
    const start = performance.now()
    function animate(now: number) {
      const t = Math.min(1, (now - start) / 520)
      apply(t * t * (3 - 2 * t))
      frame.current = t < 1 ? requestAnimationFrame(animate) : 0
    }
    frame.current = requestAnimationFrame(animate)
  }, [cancel])
  return { run, cancel }
}
