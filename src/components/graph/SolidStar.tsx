import { memo, useMemo } from 'react'
import mesh from './memoryStarMesh.json'
import { HOME_ORBIT, rotate, rotateOrbit, type Orbit, type Vec3 } from './atlasSpace'

interface Props {
  size: number
  eventId: number
  orbit?: Orbit
  active?: boolean
  starred?: boolean
}

// Blender uses Y up and exports a counterclockwise triangle mesh. The atlas
// uses Y down, so reflect Y for both positions and outward normals before orbiting.
const vertices = mesh.vertices.map(([x, y, z]) => ({ x, y: -y, z }))
const faces = mesh.faces.map(([a, b, c]) => {
  const p = vertices[a], q = vertices[b], r = vertices[c]
  const ab = { x: q.x - p.x, y: q.y - p.y, z: q.z - p.z }
  const ac = { x: r.x - p.x, y: r.y - p.y, z: r.z - p.z }
  const nx = ac.y * ab.z - ac.z * ab.y
  const ny = ac.z * ab.x - ac.x * ab.z
  const nz = ac.x * ab.y - ac.y * ab.x
  const length = Math.hypot(nx, ny, nz)
  return { a, b, c, normal: { x: nx / length, y: ny / length, z: nz / length } }
})

const amber = [[91, 57, 39], [185, 116, 56], [249, 201, 121], [255, 245, 206], [255, 255, 245]]
const amethyst = [[58, 47, 88], [121, 92, 174], [183, 147, 229], [232, 213, 255], [252, 246, 255]]

function facetColor(n: Vec3, starred: boolean, active: boolean) {
  const diffuse = Math.max(0, -.49 * n.x - .68 * n.y + .54 * n.z)
  const highlight = Math.max(0, -.28 * n.x - .39 * n.y + .88 * n.z) ** 11
  const rim = Math.max(0, .82 * n.x + .31 * n.y + .16 * n.z)
  const value = Math.min(3.999, .42 + 2.55 * diffuse + 1.45 * highlight + .58 * rim + (active ? .28 : 0))
  const index = Math.floor(value), t = value - index
  const palette = starred ? amethyst : amber
  const rgb = palette[index].map((channel, i) => Math.round(channel + (palette[index + 1][i] - channel) * t))
  return `rgb(${rgb.join(',')})`
}

export const SolidStar = memo(function SolidStar({ size, eventId, orbit = HOME_ORBIT, active = false, starred = false }: Props) {
  const local = useMemo(() => {
    const angle = eventId * Math.PI * (3 - Math.sqrt(5))
    const pose = rotateOrbit(HOME_ORBIT, Math.cos(angle) * .83, Math.sin(angle) * .77, 1)
    return { vertices: vertices.map(p => rotate(p, pose)), normals: faces.map(f => rotate(f.normal, pose)) }
  }, [eventId])
  const facets = useMemo(() => {
    const points = local.vertices.map(p => rotate(p, orbit))
    return faces.flatMap(({ a, b, c }, i) => {
      const n = rotate(local.normals[i], orbit)
      if (n.z <= 0) return []
      const triangle = [points[a], points[b], points[c]]
      const d = triangle.map(p => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(' ')
      return [{ i, d, depth: (points[a].z + points[b].z + points[c].z) / 3, color: facetColor(n, starred, active) }]
    }).sort((a, b) => a.depth - b.depth)
  }, [local, orbit, starred, active])
  return <g className="cc-solid-star" aria-hidden="true" pointerEvents="none" transform={`scale(${size})`}>
    {facets.map(face => <polygon key={face.i} points={face.d} fill={face.color} stroke={face.color}
      strokeWidth=".012" strokeLinejoin="round" />)}
  </g>
})
