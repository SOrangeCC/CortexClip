import { useEffect, useId, useRef, useState } from 'react'

export type MascotMood = 'calm' | 'happy' | 'recording' | 'thinking' | 'alert' | 'sleep'

interface Props {
  size?: number
  mood?: MascotMood
  className?: string
}

/**
 * CortexClip 拟人化脑云双眸 Logo：
 * 2.5D 鼠标全局视线跟随 + 头部微倾 + 自然随机眨眼 + 移出视口自动回中。
 */
export function CortexLogo({ size = 36, mood = 'calm', className = '' }: Props) {
  const uid = useId().replace(/:/g, '')
  const svgRef = useRef<SVGSVGElement>(null)
  const bodyRef = useRef<SVGGElement>(null)
  const faceRef = useRef<SVGGElement>(null)
  const leftEyeRef = useRef<SVGGElement>(null)
  const rightEyeRef = useRef<SVGGElement>(null)
  const [hovered, setHovered] = useState(false)

  const displayMood: MascotMood = hovered && mood === 'calm' ? 'happy' : mood

  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const svg = svgRef.current
    if (!svg) return

    let targetX = 0
    let targetY = 0
    let curX = 0
    let curY = 0
    let blinkScaleY = 1
    let blinkState: 'idle' | 'closing' | 'opening' = 'idle'
    let blinkProgress = 0
    let doubleBlink = false
    let rafId = 0
    let lastTs = 0
    let blinkTimer = 0

    const applyTransforms = (nx: number, ny: number, sy: number) => {
      if (bodyRef.current) {
        const bx = (nx * 2.4).toFixed(2)
        const by = (ny * 2.0).toFixed(2)
        const rot = (nx * 5.5).toFixed(2)
        bodyRef.current.setAttribute('transform', `translate(${bx}, ${by}) rotate(${rot} 32 33)`)
      }
      if (faceRef.current) {
        const fx = (nx * 5.8).toFixed(2)
        const fy = (ny * 4.4).toFixed(2)
        faceRef.current.setAttribute('transform', `translate(${fx}, ${fy})`)
      }
      const leftScaleX = (1 - Math.max(0, -nx) * 0.22).toFixed(3)
      const rightScaleX = (1 - Math.max(0, nx) * 0.22).toFixed(3)
      const ey = sy.toFixed(3)
      if (leftEyeRef.current) {
        leftEyeRef.current.setAttribute('transform', `translate(24.5, 33.5) scale(${leftScaleX}, ${ey})`)
      }
      if (rightEyeRef.current) {
        rightEyeRef.current.setAttribute('transform', `translate(39.5, 33.5) scale(${rightScaleX}, ${ey})`)
      }
    }

    if (reduced) {
      applyTransforms(0, 0, 1)
      return
    }

    const wake = () => {
      if (rafId) return
      lastTs = performance.now()
      rafId = window.requestAnimationFrame(step)
    }

    const step = (now: number) => {
      rafId = 0
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000))
      lastTs = now

      const alpha = 1 - Math.exp(-dt * 14)
      curX += (targetX - curX) * alpha
      curY += (targetY - curY) * alpha

      if (blinkState === 'closing') {
        blinkProgress = Math.min(1, blinkProgress + dt / 0.065)
        blinkScaleY = Math.max(0.08, 1 - blinkProgress * 0.92)
        if (blinkProgress >= 1) {
          blinkState = 'opening'
          blinkProgress = 0
        }
      } else if (blinkState === 'opening') {
        blinkProgress = Math.min(1, blinkProgress + dt / 0.085)
        blinkScaleY = 0.08 + blinkProgress * 0.92
        if (blinkProgress >= 1) {
          blinkScaleY = 1
          if (doubleBlink) {
            doubleBlink = false
            blinkState = 'closing'
            blinkProgress = 0
          } else {
            blinkState = 'idle'
          }
        }
      }

      applyTransforms(curX, curY, blinkScaleY)

      const settled =
        Math.abs(targetX - curX) < 0.002 &&
        Math.abs(targetY - curY) < 0.002 &&
        blinkState === 'idle'

      if (settled) {
        curX = targetX
        curY = targetY
        applyTransforms(curX, curY, 1)
      } else {
        rafId = window.requestAnimationFrame(step)
      }
    }

    const onPointerMove = (event: PointerEvent) => {
      const rect = svg.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      targetX = Math.tanh((event.clientX - cx) / 240)
      targetY = Math.tanh((event.clientY - cy) / 220)
      wake()
    }

    const resetGaze = () => {
      targetX = 0
      targetY = 0
      wake()
    }

    const scheduleBlink = () => {
      const delay = 2800 + Math.random() * 2400
      blinkTimer = window.setTimeout(() => {
        if (blinkState === 'idle') {
          blinkState = 'closing'
          blinkProgress = 0
          doubleBlink = Math.random() < 0.22
          wake()
        }
        scheduleBlink()
      }, delay)
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    document.documentElement.addEventListener('pointerleave', resetGaze)
    window.addEventListener('blur', resetGaze)
    scheduleBlink()

    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      document.documentElement.removeEventListener('pointerleave', resetGaze)
      window.removeEventListener('blur', resetGaze)
      window.clearTimeout(blinkTimer)
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [])

  const gradId = `${uid}-body`
  const sheenId = `${uid}-sheen`
  const clipId = `${uid}-clip`
  const recGlow = mood === 'recording'
  const alertGlow = mood === 'alert'

  return (
    <svg
      ref={svgRef}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      className={`select-none overflow-visible ${className}`}
    >
      <defs>
        <linearGradient id={gradId} x1="10" y1="8" x2="54" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={alertGlow ? '#f5d28b' : '#d2b7ff'} />
          <stop offset="48%" stopColor={alertGlow ? '#b983ff' : '#9666fb'} />
          <stop offset="100%" stopColor={recGlow ? '#3b82f6' : '#6550f4'} />
        </linearGradient>
        <linearGradient id={sheenId} x1="32" y1="10" x2="32" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d="M 32 13 C 23 11 14 15 12 24 C 7 26 5 32 7 38 C 9 45 15 50 23 50 C 27 50 30 49 32 47.5 C 34 49 37 50 41 50 C 49 50 55 45 57 38 C 59 32 57 26 52 24 C 50 15 41 11 32 13 Z" />
        </clipPath>
      </defs>

      {(recGlow || alertGlow) && (
        <circle
          cx="32"
          cy="32"
          r="28"
          fill="none"
          stroke={recGlow ? '#30d158' : '#ffd60a'}
          strokeWidth="1.8"
          strokeOpacity="0.55"
          className="animate-breathe"
        />
      )}

      <g ref={bodyRef}>
        {/* 脑云双半球主体 */}
        <path
          d="M 32 13 C 23 11 14 15 12 24 C 7 26 5 32 7 38 C 9 45 15 50 23 50 C 27 50 30 49 32 47.5 C 34 49 37 50 41 50 C 49 50 55 45 57 38 C 59 32 57 26 52 24 C 50 15 41 11 32 13 Z"
          fill={`url(#${gradId})`}
          stroke="rgba(255,255,255,0.28)"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* 顶部光泽 */}
        <ellipse cx="32" cy="21" rx="18" ry="8.5" fill={`url(#${sheenId})`} clipPath={`url(#${clipId})`} />
        {/* 极简顶部脑沟微纹 */}
        <path
          d="M 32 13.5 C 32 16.5 31 19 29.2 21 M 32 15.5 C 33.3 17.5 34.4 18.8 36 19.6"
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.34"
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        {/* 前景面部视差层 */}
        <g ref={faceRef}>
          <ellipse
            cx="18.2"
            cy="39.8"
            rx="3.4"
            ry="1.9"
            fill="#ff9eb8"
            fillOpacity={displayMood === 'happy' ? '0.68' : '0.4'}
          />
          <ellipse
            cx="45.8"
            cy="39.8"
            rx="3.4"
            ry="1.9"
            fill="#ff9eb8"
            fillOpacity={displayMood === 'happy' ? '0.68' : '0.4'}
          />

          <g ref={leftEyeRef} transform="translate(24.5, 33.5)">
            {displayMood === 'happy' ? (
              <path
                d="M -4.2 1.2 Q 0 -4.2 4.2 1.2"
                fill="none"
                stroke="#141024"
                strokeWidth="3.2"
                strokeLinecap="round"
              />
            ) : displayMood === 'sleep' ? (
              <path
                d="M -4 -0.5 Q 0 3.6 4 -0.5"
                fill="none"
                stroke="#141024"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
            ) : (
              <>
                <rect x="-3.4" y="-5.7" width="6.8" height="11.4" rx="3.4" fill="#141024" />
                <circle cx="-1.1" cy="-2.3" r="1.35" fill="#ffffff" fillOpacity="0.92" />
              </>
            )}
          </g>

          <g ref={rightEyeRef} transform="translate(39.5, 33.5)">
            {displayMood === 'happy' ? (
              <path
                d="M -4.2 1.2 Q 0 -4.2 4.2 1.2"
                fill="none"
                stroke="#141024"
                strokeWidth="3.2"
                strokeLinecap="round"
              />
            ) : displayMood === 'sleep' ? (
              <path
                d="M -4 -0.5 Q 0 3.6 4 -0.5"
                fill="none"
                stroke="#141024"
                strokeWidth="2.8"
                strokeLinecap="round"
              />
            ) : (
              <>
                <rect x="-3.4" y="-5.7" width="6.8" height="11.4" rx="3.4" fill="#141024" />
                <circle cx="-1.1" cy="-2.3" r="1.35" fill="#ffffff" fillOpacity="0.92" />
              </>
            )}
          </g>
        </g>
      </g>
    </svg>
  )
}
