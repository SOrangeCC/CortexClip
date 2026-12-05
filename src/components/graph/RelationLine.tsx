import type { GraphEdge, MemoryEvent } from '../../types'
import { GraphCallout } from './AnchoredGraphCard'
import { RelationCard } from './RelationCard'
import type { GraphRelation } from '../../lib/graphRelation'

interface Point { x: number; y: number }

export function relationKey(edge: GraphEdge) {
  return `${edge.source}-${edge.target}-${edge.kind}`
}

export function RelationLine({ edge, a, b, source, target, selected, onHint, onActivate }: {
  edge: GraphEdge; a: Point; b: Point; source: MemoryEvent; target: MemoryEvent
  selected: boolean; onHint: (hint: string) => void; onActivate: (edge: GraphEdge) => void
}) {
  const hint = () => onHint(`${edge.label} · 点击追问`)
  return <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="cc-relation-line"
    stroke="transparent" strokeWidth="18" vectorEffect="non-scaling-stroke" pointerEvents="stroke"
    data-relation={relationKey(edge)} tabIndex={0} role="button" aria-pressed={selected}
    aria-label={`追问关系，${source.time} ${source.window_title}，${target.time} ${target.window_title}`}
    onPointerEnter={e => { if (e.pointerType !== 'touch' && !e.buttons) hint() }}
    onPointerLeave={() => onHint('')} onFocus={hint} onBlur={() => onHint('')}
    onKeyDown={e => {
      if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); onActivate(edge) }
    }}
    onClick={e => { if (e.detail === 0) onActivate(edge) }} />
}

export interface SelectedRelation { edge: GraphEdge; explanation: GraphRelation }

export function RelationCallout({ relation, a, b, width, height, topInset, onJump, onClose }: {
  relation: SelectedRelation; a: Point; b: Point; width: number; height: number; topInset?: number
  onJump: (id: number) => void; onClose: () => void
}) {
  return <GraphCallout anchor={{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }}
    width={width} height={height} topInset={topInset} wide>
    <RelationCard key={relationKey(relation.edge)} relation={relation.explanation} onJump={onJump} onClose={onClose} />
  </GraphCallout>
}
