export interface Vec3 { x: number; y: number; z: number }
export interface Orbit extends Vec3 { w: number }
export const HOME_ORBIT: Orbit = { x: 0, y: 0, z: 0, w: 1 }
const CAMERA_DISTANCE = 3.6

// Apply pointer motion around the current screen axes. Quaternions allow a full
// turn through either pole, including when several drags start in different poses.
export function rotateOrbit(q: Orbit, dx: number, dy: number, sensitivity: number): Orbit {
  const distance = Math.hypot(dx, dy)
  if (!distance) return q
  const halfAngle = distance * sensitivity / 2
  const factor = Math.sin(halfAngle) / distance
  const ax = -dy * factor, ay = dx * factor, aw = Math.cos(halfAngle)
  const x = aw * q.x + ax * q.w + ay * q.z
  const y = aw * q.y + ay * q.w - ax * q.z
  const z = aw * q.z + ax * q.y - ay * q.x
  const w = aw * q.w - ax * q.x - ay * q.y
  const norm = Math.hypot(x, y, z, w)
  return { x: x / norm, y: y / norm, z: z / norm, w: w / norm }
}

export function rotate(v: Vec3, q: Orbit): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y)
  const ty = 2 * (q.z * v.x - q.x * v.z)
  const tz = 2 * (q.x * v.y - q.y * v.x)
  return {
    x: v.x + q.w * tx + q.y * tz - q.z * ty,
    y: v.y + q.w * ty + q.z * tx - q.x * tz,
    z: v.z + q.w * tz + q.x * ty - q.y * tx,
  }
}

export function memoryPosition(id: number, x: number, y: number, chartSize: number): Vec3 {
  const layer = (id * .618033988749895 + .21) % 1
  return { x: 2 * x / chartSize - 1, y: 2 * y / chartSize - 1, z: (layer - .5) * 1.37 }
}

export function projectPoint(world: Vec3, orbit: Orbit, cx: number, cy: number, radius: number, zoom = 1) {
  const p = rotate(world, orbit)
  const scale = zoom * CAMERA_DISTANCE / Math.max(.15, CAMERA_DISTANCE - p.z)
  return { x: cx + p.x * radius * scale, y: cy + p.y * radius * scale, z: p.z, scale }
}

export function dragPosition(x: number, y: number, cameraZ: number, orbit: Orbit, cx: number, cy: number, radius: number, zoom = 1): Vec3 {
  const scale = radius * zoom * CAMERA_DISTANCE / Math.max(.15, CAMERA_DISTANCE - cameraZ)
  return rotate({ x: (x - cx) / scale, y: (y - cy) / scale, z: cameraZ }, { ...orbit, w: -orbit.w })
}
