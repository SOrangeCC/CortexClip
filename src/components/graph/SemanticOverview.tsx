import { useId, useMemo } from 'react'
import type { GraphEdge } from '../../types'
import { SolidStar } from './SolidStar'
import type { SemanticGroup } from './semanticZoom'
import { STAR_LABEL_FONT } from './starLabels'

interface Point { x: number; y: number }
interface Props {
  groups: SemanticGroup[]
  positions: ReadonlyMap<number, Point>
  edges: GraphEdge[]
  width: number
  height: number
  disc?: Point & { radius: number }
  onOpen: (category: SemanticGroup['category']) => void
}

export function SemanticOverview({ groups, positions, edges, width, height, disc, onOpen }: Props) {
  const glowId = useId().replace(/:/g, '')
  const links = useMemo(() => {
    const owner = new Map<number, number>()
    groups.forEach((group, index) => group.ids.forEach(id => owner.set(id, index)))
    const pairs = new Map<string, { a: number; b: number; count: number }>()
    for (const edge of edges) {
      const source = owner.get(edge.source), target = owner.get(edge.target)
      if (source === undefined || target === undefined || source === target) continue
      const a = Math.min(source, target), b = Math.max(source, target)
      const key = `${a}-${b}`
      const pair = pairs.get(key)
      if (pair) pair.count++
      else pairs.set(key, { a, b, count: 1 })
    }
    return Array.from(pairs.values())
  }, [edges, groups])

  if (!width || !height || !groups.length) return null
  const center = disc ?? { x: width / 2, y: height / 2 }
  const radius = disc?.radius ?? Math.min(width, height) / 2
  const size = Math.max(6, Math.min(19, radius * .095))
  const fontSize = Math.max(9, Math.min(14, radius * .085))
  // Separate category anchors even when their members project to the same point.
  // A small offset follows each category's projected centre as the view rotates.
  const anchors = groups.map((group, index) => {
    const angle = groups.length === 2 ? Math.PI * index : -Math.PI / 2 + Math.PI / groups.length + 2 * Math.PI * index / groups.length
    const spread = groups.length === 1 ? 0 : .52
    let dx = 0, dy = 0, count = 0
    for (const id of group.ids) {
      const point = positions.get(id)
      if (!point) continue
      dx += point.x - center.x
      dy += point.y - center.y
      count++
    }
    const drift = Math.max(1, Math.hypot(dx, dy) / (radius * .07), count * 5)
    return {
      x: center.x + radius * spread * Math.cos(angle) + dx / drift,
      y: center.y + radius * spread * Math.sin(angle) + dy / drift - fontSize,
    }
  })

  return <g className="cc-semantic-overview" role="group" aria-label="记忆星群">
    <defs>{groups.map(group => <radialGradient key={group.category} id={`${glowId}-${group.category}`}>
      <stop offset="0" stopColor={group.color} stopOpacity=".66" />
      <stop offset=".43" stopColor={group.color} stopOpacity=".21" />
      <stop offset="1" stopColor={group.color} stopOpacity="0" />
    </radialGradient>)}</defs>
    <g pointerEvents="none" aria-hidden="true" stroke="#c7bad8" strokeOpacity=".52" strokeDasharray="2 5">
      {links.map(({ a, b, count }) => <line key={`${a}-${b}`} x1={anchors[a].x} y1={anchors[a].y}
        x2={anchors[b].x} y2={anchors[b].y} strokeWidth={Math.min(2, .65 + Math.sqrt(count) * .32)} />)}
    </g>
    {groups.map((group, index) => {
      const { x, y } = anchors[index]
      const labelY = size * 1.3 + fontSize
      return <g key={group.category} data-star-group={group.category} role="button" tabIndex={0}
        aria-label={`展开${group.label}，${group.ids.length} 条记忆`} style={{ cursor: 'pointer' }}
        transform={`translate(${x} ${y})`}
        onClick={event => { if (event.detail === 0) onOpen(group.category) }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          onOpen(group.category)
        }}>
        <rect x={-fontSize * 3} y={-size * 1.8} width={fontSize * 6} height={size * 1.8 + labelY + fontSize * 1.65}
          fill="transparent" rx="7" />
        <g pointerEvents="none" aria-hidden="true">
          <circle r={size * 2.4} fill={`url(#${glowId}-${group.category})`} />
          <SolidStar eventId={group.ids[0]} size={size} />
          {group.ids.slice(1, 7).map((id, i) => {
            const angle = i * 2.4 - .4
            const orbit = size * (1.05 + (i % 3) * .16)
            return <circle key={id} cx={Math.cos(angle) * orbit} cy={Math.sin(angle) * orbit}
              r={size * .12} fill={group.color} />
          })}
          <text textAnchor="middle" y={labelY} fontFamily={STAR_LABEL_FONT} fontSize={fontSize} fontWeight="600"
            fill="#f5f2ed" stroke="#0c1120" strokeWidth="3" paintOrder="stroke">{group.label}</text>
          <text textAnchor="middle" y={labelY + fontSize * 1.3} fontFamily={STAR_LABEL_FONT} fontSize={fontSize * .85}
            fill={group.color} stroke="#0c1120" strokeWidth="2" paintOrder="stroke">{group.ids.length} 条记忆</text>
        </g>
      </g>
    })}
  </g>
}
