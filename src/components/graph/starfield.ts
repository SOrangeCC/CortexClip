// A fixed sky texture for the interactive chart. Decorative stars never enter the memory graph.
const SIZE = 800
let cachedSky: string | undefined

export function skyTexture(): string {
  if (cachedSky) return cachedSky

  const sky = document.createElement('canvas')
  sky.width = sky.height = SIZE
  const ctx = sky.getContext('2d')!
  let seed = 42791
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const grid = Float32Array.from({ length: 128 * 128 }, random)
  function noise(x: number, y: number) {
    const ix = Math.floor(x), iy = Math.floor(y)
    const dx = x - ix, dy = y - iy
    const u = dx * dx * (3 - 2 * dx), v = dy * dy * (3 - 2 * dy)
    const a = grid[((iy & 127) << 7) + (ix & 127)]
    const b = grid[((iy & 127) << 7) + ((ix + 1) & 127)]
    const c = grid[(((iy + 1) & 127) << 7) + (ix & 127)]
    const d = grid[(((iy + 1) & 127) << 7) + ((ix + 1) & 127)]
    return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v
  }
  function cloud(x: number, y: number) {
    return noise(x, y) * .48 + noise(x * 2.1 + 19, y * 2.1) * .27 +
      noise(x * 4.3, y * 4.3 + 41) * .15 + noise(x * 9.1 + 7, y * 9.1) * .10
  }

  // Warp a diagonal band of dust into wisps and dark lanes before adding the stars.
  const pixels = ctx.createImageData(SIZE, SIZE)
  for (let y = 0; y < SIZE; y++) {
    const v = y / SIZE
    const path = .64 + .21 * Math.sin(v * 3.2) + .03 * v
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE
      const bend = noise(u * 6 + 11, v * 6) - .5
      const dist = (u - path + bend * .15) / .15
      const diagonal = (u - .84 + .52 * v + bend * .2) / .24
      const band = Math.exp(-dist * dist) + .32 * Math.exp(-diagonal * diagonal)
      const gas = cloud(u * 24 + bend * 3, v * 24 + noise(u * 5, v * 5 + 8) * 3)
      const filament = Math.max(0, gas - .34)
      const light = band * filament * filament * (3.2 + 2.5 * v)
      const haze = cloud(u * 4.5, v * 4.5 + 45)
      const dust = noise(u * 230, v * 230) * 3
      const i = (y * SIZE + x) * 4
      pixels.data[i] = 5 + haze * 7 + light * 84 + dust
      pixels.data[i + 1] = 10 + haze * 8 + light * 137 + dust
      pixels.data[i + 2] = 18 + haze * 13 + light * 192 + dust
      pixels.data[i + 3] = 255
    }
  }
  ctx.putImageData(pixels, 0, 0)
  const colors = ['#d1def4', '#f2e8cf', '#a6c8f4', '#f7f2ed']
  for (let i = 0; i < 5400; i++) {
    const x = random() * SIZE, y = random() * SIZE, magnitude = random() ** 5
    const r = .38 + magnitude * 1.24
    ctx.fillStyle = colors[Math.floor(random() * colors.length)]
    ctx.globalAlpha = .31 + random() * .54 + magnitude * .14
    if (magnitude > .88) {
      ctx.globalAlpha *= .14
      ctx.beginPath(); ctx.arc(x, y, r * 2.5, 0, 2 * Math.PI); ctx.fill()
      ctx.globalAlpha = .88
    }
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.fill()
  }
  cachedSky = sky.toDataURL('image/png')
  return cachedSky
}
