export interface Pt {
  x: number
  y: number
}

// 相邻点之间用水平切线的三次贝塞尔连接：曲线平滑且不会越过数据点（不过冲），形似脑电波
export function smoothPath(pts: Pt[]): string {
  if (pts.length === 0) return ''
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const mx = (a.x + b.x) / 2
    d += ` C${mx.toFixed(1)} ${a.y.toFixed(1)} ${mx.toFixed(1)} ${b.y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`
  }
  return d
}

export function areaPath(pts: Pt[], baseY: number): string {
  if (pts.length === 0) return ''
  const first = pts[0]
  const last = pts[pts.length - 1]
  return `${smoothPath(pts)} L${last.x.toFixed(1)} ${baseY} L${first.x.toFixed(1)} ${baseY} Z`
}
