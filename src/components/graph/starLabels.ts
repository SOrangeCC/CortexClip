interface Star {
  id: number
  x: number
  y: number
  radius: number
  text: string
  detail?: string
  priority: number
}

interface Box { left: number; top: number; right: number; bottom: number }
interface Bounds extends Box { disc?: { x: number; y: number; radius: number } }
interface Label { x: number; y: number }

export const STAR_LABEL_FONT = 'Arial, "Microsoft YaHei UI", "Microsoft YaHei", sans-serif'
let measure: CanvasRenderingContext2D | null = null
const widths = new Map<string, number>()

function labelWidth(text: string, size: number) {
  let width = widths.get(text)
  if (width === undefined) {
    measure ??= document.createElement('canvas').getContext('2d')
    if (!measure) return text.length * size
    measure.font = `100px ${STAR_LABEL_FONT}`
    width = measure.measureText(text).width / 100
    widths.set(text, width)
  }
  return width * size
}

function intersects(a: Box, b: Box) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

// Place names in screen pixels after projection, giving selected and hovered
// memories first choice. All nodes reserve space, including the unnamed ones.
export function placeStarLabels(stars: Star[], size: number, bounds: Bounds) {
  const locations = new Map<number, Label>()
  const occupied: Box[] = []
  const marks = stars.map(s => ({
    left: s.x - s.radius, right: s.x + s.radius, top: s.y - s.radius, bottom: s.y + s.radius,
  }))
  const ordered = stars.filter(s => s.priority > 0).sort((a, b) => b.priority - a.priority || a.id - b.id)
  const center = (bounds.right + bounds.left) / 2
  for (const star of ordered) {
    if (star.x < bounds.left || star.x > bounds.right || star.y < bounds.top || star.y > bounds.bottom) continue
    const width = Math.max(labelWidth(star.text, size), star.detail ? labelWidth(star.detail, size - 1) : 0)
    const extraHeight = star.detail ? size + 3 : 0
    const gap = star.radius + 4
    const right = star.x + gap, left = star.x - gap - width
    const near = star.x < center ? right : left, far = near === left ? right : left
    const above = star.y - 5 - extraHeight, below = star.y + size + 4
    const choices = [
      { x: near, y: above }, { x: near, y: below }, { x: far, y: above }, { x: far, y: below },
      { x: star.x - width / 2, y: star.y - gap - extraHeight }, { x: star.x - width / 2, y: star.y + gap + size },
    ]
    let best: { point: Label; box: Box; hits: number } | undefined
    for (const point of choices) {
      const box = { left: point.x - 3, top: point.y - size - 3, right: point.x + width + 3, bottom: point.y + extraHeight + 4 }
      if (box.left < bounds.left || box.right > bounds.right || box.top < bounds.top || box.bottom > bounds.bottom) continue
      if (bounds.disc) {
        const { x, y, radius } = bounds.disc
        const dx = Math.max(Math.abs(box.left - x), Math.abs(box.right - x))
        const dy = Math.max(Math.abs(box.top - y), Math.abs(box.bottom - y))
        if (dx * dx + dy * dy > radius * radius) continue
      }
      if (occupied.some(label => intersects(box, label))) continue
      const hits = marks.reduce((sum, mark) => sum + Number(intersects(box, mark)), 0)
      if ((!hits || star.priority >= 3) && (!best || hits < best.hits)) best = { point, box, hits }
      if (!hits) break
    }
    if (best) {
      locations.set(star.id, best.point)
      occupied.push(best.box)
    }
  }
  return locations
}
