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

// Sample a cloud band on the six faces of a cube map using one continuous 3D
// noise field. Turning through a pole or crossing a face keeps the same sky.
const TILE = 160
const FACE_AREA = TILE * TILE
let nebula: Uint32Array | undefined
function generator(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function nebulaTiles() {
  if (nebula) return nebula
  const random = generator(182167)
  const grid = Uint8Array.from({ length: 64 ** 3 }, () => random() * 256)
  const at = (x: number, y: number, z: number) => grid[((z & 63) << 12) + ((y & 63) << 6) + (x & 63)] / 255
  const smooth = (t: number) => t * t * (3 - 2 * t)
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  function noise(x: number, y: number, z: number) {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z)
    const a = smooth(x - i), b = smooth(y - j), c = smooth(z - k)
    const lo = mix(mix(at(i,j,k), at(i+1,j,k), a), mix(at(i,j+1,k), at(i+1,j+1,k), a), b)
    const hi = mix(mix(at(i,j,k+1), at(i+1,j,k+1), a), mix(at(i,j+1,k+1), at(i+1,j+1,k+1), a), b)
    return mix(lo, hi, c)
  }
  const tiles = new Uint32Array(6 * FACE_AREA)
  for (let face = 0; face < 6; face++) {
    for (let iy = 0; iy < TILE; iy++) {
      for (let ix = 0; ix < TILE; ix++) {
        const u = (ix + .5) * 2 / TILE - 1, v = (iy + .5) * 2 / TILE - 1
        const side = face % 2 ? -1 : 1, length = Math.hypot(1, u, v)
        const x = (face < 2 ? side : u) / length
        const y = (face < 2 || face >= 4 ? v : side) / length
        const z = (face < 2 ? u : face < 4 ? v : side) / length
        const warp = noise(5*x+3, 5*y+53, 5*z) - .5
        const latitude = .84*x - .33*y + .43*z + .18*warp
        const band = Math.exp(-24*latitude*latitude)
        const channel = latitude + .046 + warp * .11
        const dustLane = 1 - .62 * Math.exp(-840 * channel * channel)
        const broad = noise(3*x+4,3*y-2,3*z+11)
        const wisps = .44*noise(13*x+warp,13*y+11,13*z) + .28*noise(28*x,28*y,28*z+21)
          + .18*noise(59*x+39,59*y,59*z) + .10*noise(119*x,119*y+5,119*z)
        const filaments = 1 - Math.abs(2 * noise(27*x + 5*warp, 24*y, 24*z + 7) - 1)
        const gas = Math.max(0, wisps - .30) ** 1.65 * band * dustLane *
          (.46 + 1.86*broad*broad) * (.8 + .8 * filaments ** 5)
        const r = Math.min(255, 5 + 7*broad + gas*112) | 0
        const g = Math.min(255, 9 + 8*broad + gas*198) | 0
        const b = Math.min(255, 17 + 12*broad + gas*288) | 0
        tiles[face * FACE_AREA + iy * TILE + ix] = (255 << 24) | (b << 16) | (g << 8) | r
      }
    }
  }
  return nebula = tiles
}

interface SkyPlate { surface: HTMLCanvasElement; ctx: CanvasRenderingContext2D; pixels: ImageData; packed: Uint32Array }
const skyPlates = new WeakMap<HTMLCanvasElement, SkyPlate>()
const STAR_COUNT = 30000
const inks = ['#5a657f', '#7b889d', '#9ba9b9', '#ada7be', '#cac6b4', '#ded5be', '#d8ecfb']
interface Star extends Vec3 { size: number }
let skyStars: Star[][] | undefined
function stars() {
  if (skyStars) return skyStars
  const rng = generator(42791)
  const groups: Star[][] = inks.map(() => [])
  for (let i = 0; i < STAR_COUNT; i++) {
    const z = 2 * rng() - 1, angle = 2 * Math.PI * rng()
    const ring = Math.sqrt(1-z*z), magnitude = rng() ** 2.6
    const bucket = Math.min(inks.length - 1, Math.floor(magnitude * inks.length))
    groups[bucket].push({ x: ring*Math.cos(angle), y: ring*Math.sin(angle), z, size: .52 + 1.54*magnitude })
  }
  return skyStars = groups
}

export function drawAtlasSky(canvas: HTMLCanvasElement, orbit: Orbit, zoom: number, width: number, height: number, radius: number) {
  if (width <= 0 || height <= 0 || radius <= 0) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const cw = Math.round(width*dpr), ch = Math.round(height*dpr)
  if (canvas.width !== cw) canvas.width = cw
  if (canvas.height !== ch) canvas.height = ch
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) return
  const baseFocal = Math.max(radius*1.38, Math.min(width,height)*.65)
  const focal = baseFocal * zoom**.34
  const pixelSize = Math.max(3, width/460, height/350)
  const sw = Math.ceil(width / pixelSize)
  const sh = Math.max(1, Math.ceil(height / pixelSize))
  let plate = skyPlates.get(canvas)
  if (!plate || plate.surface.width !== sw || plate.surface.height !== sh) {
    const surface = document.createElement('canvas')
    surface.width = sw; surface.height = sh
    const surfaceCtx = surface.getContext('2d', { alpha: false })
    if (!surfaceCtx) return
    const pixels = surfaceCtx.createImageData(sw, sh)
    plate = { surface, ctx: surfaceCtx, pixels, packed: new Uint32Array(pixels.data.buffer) }
    skyPlates.set(canvas, plate)
  }
  const tiles = nebulaTiles()
  const inverse = { ...orbit, w: -orbit.w }
  const right = rotate({ x: 1, y: 0, z: 0 }, inverse)
  const down = rotate({ x: 0, y: 1, z: 0 }, inverse)
  const ahead = rotate({ x: 0, y: 0, z: -1 }, inverse)
  const stride = width / (sw * focal)
  const dx = right.x*stride, dy = right.y*stride, dz = right.z*stride
  const left = (.5/sw-.5) * width/focal
  for (let row = 0, i = 0; row < sh; row++) {
    const v = ((row+.5)/sh-.5)*height/focal
    let x = ahead.x + right.x*left + down.x*v
    let y = ahead.y + right.y*left + down.y*v
    let z = ahead.z + right.z*left + down.z*v
    for (let col = 0; col < sw; col++, i++, x += dx, y += dy, z += dz) {
      const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z)
      let face: number, u: number, t: number
      if (ax > ay && ax > az) { face = x > 0 ? 0 : 1; u = z/ax; t = y/ax }
      else if (ay > az) { face = y > 0 ? 2 : 3; u = x/ay; t = z/ay }
      else { face = z > 0 ? 4 : 5; u = x/az; t = y/az }
      const tx = Math.max(0, Math.min(TILE-1, (u+1)*TILE*.5-.5))
      const ty = Math.max(0, Math.min(TILE-1, (t+1)*TILE*.5-.5))
      const ix = Math.floor(tx), iy = Math.floor(ty)
      const fx = tx-ix, fy = ty-iy
      const top = face*FACE_AREA + iy*TILE + ix
      const bottom = iy < TILE-1 ? top+TILE : top
      const step = ix < TILE-1 ? 1 : 0
      const a = tiles[top], b = tiles[top+step], c = tiles[bottom], d = tiles[bottom+step]
      const wa = (1-fx)*(1-fy), wb = fx*(1-fy), wc = (1-fx)*fy, wd = fx*fy
      const red = (a&255)*wa + (b&255)*wb + (c&255)*wc + (d&255)*wd
      const green = ((a>>8)&255)*wa + ((b>>8)&255)*wb + ((c>>8)&255)*wc + ((d>>8)&255)*wd
      const blue = ((a>>16)&255)*wa + ((b>>16)&255)*wb + ((c>>16)&255)*wc + ((d>>16)&255)*wd
      plate.packed[i] = (255 << 24) | (blue << 16) | (green << 8) | red
    }
  }
  plate.ctx.putImageData(plate.pixels, 0, 0)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.drawImage(plate.surface, 0, 0, width, height)

  // Choose a fixed catalog for this viewport, so zooming and orbiting do not
  // change individual stars. Only memory stars in the SVG receive input.
  const a = width/(2*baseFocal), b = height/(2*baseFocal)
  const fraction = Math.atan(a*b/Math.sqrt(1+a*a+b*b)) / Math.PI
  const quantity = Math.min(1, Math.max(280, width*height*.0035) / (STAR_COUNT*fraction))
  const groups = stars()
  for (let k = 0; k < groups.length; k++) {
    const group = groups[k], limit = Math.round(group.length * quantity)
    ctx.fillStyle = inks[k]
    ctx.beginPath()
    for (let i = 0; i < limit; i++) {
      const p = group[i]
      const distance = p.x*ahead.x + p.y*ahead.y + p.z*ahead.z
      if (distance <= 0) continue
      const x = (p.x*right.x + p.y*right.y + p.z*right.z)*focal/distance + width/2
      const y = (p.x*down.x + p.y*down.y + p.z*down.z)*focal/distance + height/2
      if (x < -2 || x > width+2 || y < -2 || y > height+2) continue
      const size = p.size * (.86 + .14*zoom)
      if (k < 4) ctx.rect(x-size/2, y-size/2, size, size)
      else { ctx.moveTo(x + size*.5, y); ctx.arc(x, y, size*.5, 0, Math.PI*2) }
    }
    ctx.fill()
  }
}
