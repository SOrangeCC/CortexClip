import type { MemoryEvent } from '../../types'
import { semanticLevel, type SemanticGroup } from './semanticZoom'

export function SemanticScale({ zoom, group, onChange }: {
  zoom: number; group?: SemanticGroup; onChange: (scale: number) => void
}) {
  const level = semanticLevel(zoom)
  return <div className="cc-semantic-scale" role="group" aria-label="星图语义缩放">
    {([{ level: 'overview', label: '总览', scale: .72 }, { level: 'events', label: '事件', scale: 1 },
      { level: 'detail', label: '细节', scale: 1.65 }] as const).map(option =>
      <button type="button" key={option.level} aria-pressed={level === option.level} onClick={() => onChange(option.scale)}>
        {option.label}
      </button>)}
    {level !== 'overview' && group && <span>{group.label} · {group.ids.length}</span>}
  </div>
}

export type StarCategory = MemoryEvent['category']
