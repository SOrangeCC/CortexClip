import { useSize } from '../../lib/useSize'
import type { CSSProperties, ReactNode } from 'react'
import { clamp } from '../../lib/theme'
import { GraphCard, type GraphCardProps } from './GraphCard'
import { ReplayCard } from './ReplayCard'
import type { MemoryReplay } from './useMemoryReplay'

interface Placement {
  anchor: { x: number; y: number }
  width: number
  height: number
  topInset?: number
}

interface Props extends GraphCardProps, Placement {
  playback?: MemoryReplay | null
  mock: boolean
}

export function AnchoredGraphCard({ anchor, width, height, topInset, playback, mock, ...card }: Props) {
  return <GraphCallout anchor={anchor} width={width} height={height} topInset={topInset} wide={!!playback}>
    {playback ? <ReplayCard playback={playback} mock={mock} onJump={card.onJump} /> : <GraphCard {...card} />}
  </GraphCallout>
}

export function GraphCallout({ anchor, width, height, topInset = 0, wide, children }: Placement & { wide?: boolean; children: ReactNode }) {
  const [ref, measured] = useSize<HTMLDivElement>()
  const gutter = 8
  const top = Math.max(topInset, gutter)
  const room = height - top - gutter
  const cardWidth = Math.max(1, Math.min(wide ? 380 : 332, width - 2 * gutter))
  const gap = 32
  const right = width - gutter - anchor.x - gap
  const left = anchor.x - gap - gutter
  const beside = Math.max(left, right) >= cardWidth
  const below = height - gutter - anchor.y - gap
  const above = anchor.y - gap - top
  const openBelow = below >= above
  // For a narrow plot, keep the node clear above or below the card. Limited
  // vertical space scrolls the details while keeping both actions visible.
  const maxHeight = Math.max(1, Math.min(room, beside ? room : Math.max(wide ? 250 : 108, below, above)))
  const cardHeight = Math.min(maxHeight, measured.h || 222)
  const idealX = beside ? (right >= left ? anchor.x + gap : anchor.x - gap - cardWidth) : anchor.x - cardWidth / 2
  const idealY = beside ? anchor.y - cardHeight / 2 : (openBelow ? anchor.y + gap : anchor.y - gap - cardHeight)
  const x = clamp(idealX, gutter, Math.max(gutter, width - gutter - cardWidth))
  const y = clamp(idealY, top, Math.max(top, height - gutter - cardHeight))
  const end = { x: clamp(anchor.x, x, x + cardWidth), y: clamp(anchor.y, y, y + cardHeight) }
  const dx = end.x - anchor.x, dy = end.y - anchor.y
  const length = Math.hypot(dx, dy)
  return (
    <div className="cc-node-callout" style={{ visibility: measured.h && room > 0 ? 'visible' : 'hidden' }}>
      {length > 14 && <svg width="100%" height="100%" aria-hidden="true">
        <line x1={anchor.x + dx * 13 / length} y1={anchor.y + dy * 13 / length} x2={end.x} y2={end.y} />
      </svg>}
      <div ref={ref} className="cc-node-callout-box" style={{
        left: x, top: y, width: cardWidth, maxHeight, '--cc-callout-height': `${maxHeight}px`,
      } as CSSProperties}>
        {children}
      </div>
    </div>
  )
}
