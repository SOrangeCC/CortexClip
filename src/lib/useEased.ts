import { useEffect, useRef, useState } from 'react'

// 数组缓动：目标值变化时，各项以 easeOutCubic 平滑过渡；新增项从 0 起跳（波形"跳变"效果）
export function useEasedList(target: number[], ms = 650): number[] {
  const [cur, setCur] = useState<number[]>(target)
  const curRef = useRef<number[]>(target)
  const key = target.map((v) => v.toFixed(4)).join(',')

  useEffect(() => {
    const from = curRef.current
    const start = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms)
      const k = 1 - Math.pow(1 - p, 3)
      const next = target.map((v, i) => {
        const f = from[i] ?? 0
        return f + (v - f) * k
      })
      curRef.current = next
      setCur(next)
      if (p < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ms])

  return cur
}

export function useEasedNumber(target: number, ms = 500): number {
  const [v] = useEasedList([target], ms)
  return v ?? target
}
