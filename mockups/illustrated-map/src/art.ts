/**
 * Hand-drawn look, generated on canvas at runtime (no image files): tree sprites, hatch and
 * watercolour fill patterns, and the fit wash.
 */
import type { LonLat } from '../../../web/src/geo/laea.ts'

export const INK = {
  paper: '#F3F0E8',
  petrolLight: '#2F7F8A',
  petrolDark: '#26476B',
  climb: '#9A5B3F',
  bus: '#5D6B7C',
  campus: '#B4523A',
}

type Img = { width: number; height: number; data: Uint8Array }

function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return [c, c.getContext('2d')!] as const
}

function img(g: CanvasRenderingContext2D, w: number, h: number): Img {
  const d = g.getImageData(0, 0, w, h)
  return { width: w, height: h, data: new Uint8Array(d.data.buffer) }
}

/** Seeded random (mulberry32), so sprites look the same on every load. */
export function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** "Lollipop" tree: soft ground shadow, thin trunk, round shaded crown. Drawn at 2× pixel ratio. */
export function tree(variant: number): Img {
  const crowns = [
    ['#A9B98A', '#7E9566', '#5F7650'],
    ['#B4BF8E', '#8A9B68', '#687A51'],
    ['#9FB08B', '#73886A', '#56694F'],
  ][variant % 3]
  const W = 44
  const H = 60
  const [, g] = canvas(W, H)
  // ground shadow
  g.fillStyle = 'rgba(92, 80, 60, 0.20)'
  g.beginPath()
  g.ellipse(W / 2 + 5, H - 5, 13, 4, 0, 0, Math.PI * 2)
  g.fill()
  // trunk
  g.strokeStyle = '#7B6450'
  g.lineWidth = 2.4
  g.lineCap = 'round'
  g.beginPath()
  g.moveTo(W / 2, H - 5)
  g.lineTo(W / 2, H - 22)
  g.stroke()
  // crown: gradient lit from the upper left, darker rim, two highlight dabs
  const r = 15
  const cy = H - 22 - r + 4
  const grad = g.createRadialGradient(W / 2 - 5, cy - 6, 2, W / 2, cy, r)
  grad.addColorStop(0, crowns[0])
  grad.addColorStop(0.65, crowns[1])
  grad.addColorStop(1, crowns[2])
  g.fillStyle = grad
  g.beginPath()
  g.arc(W / 2, cy, r, 0, Math.PI * 2)
  g.fill()
  g.strokeStyle = 'rgba(60, 72, 48, 0.55)'
  g.lineWidth = 1.2
  g.stroke()
  g.fillStyle = 'rgba(255, 252, 235, 0.28)'
  g.beginPath()
  g.arc(W / 2 - 6, cy - 6, 4, 0, Math.PI * 2)
  g.fill()
  return img(g, W, H)
}

/** Diagonal hatch for fill-pattern. */
export function hatch(color: string, spacing: number, width: number, alpha: number, dotted = false): Img {
  const n = spacing
  const [, g] = canvas(n, n)
  g.globalAlpha = alpha
  g.strokeStyle = color
  g.fillStyle = color
  g.lineWidth = width
  if (dotted) {
    g.beginPath()
    g.arc(n / 4, n / 4, width, 0, Math.PI * 2)
    g.arc((3 * n) / 4, (3 * n) / 4, width, 0, Math.PI * 2)
    g.fill()
  } else {
    for (const o of [-n, 0, n]) {
      g.beginPath()
      g.moveTo(o, n)
      g.lineTo(o + n, 0)
      g.stroke()
    }
  }
  return img(g, n, n)
}

/** Seamless watercolour granulation: base colour with soft lighter and darker blotches. */
export function wash(color: string, seed: number, size = 128): Img {
  const [, g] = canvas(size, size)
  g.fillStyle = color
  g.fillRect(0, 0, size, size)
  const r = rng(seed)
  for (let k = 0; k < 70; k++) {
    const x = r() * size
    const y = r() * size
    const rad = 6 + r() * 26
    const dark = r() < 0.5
    for (const dx of [-size, 0, size])
      for (const dy of [-size, 0, size]) {
        const gr = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, rad)
        gr.addColorStop(0, dark ? 'rgba(90, 80, 55, 0.07)' : 'rgba(255, 253, 240, 0.10)')
        gr.addColorStop(1, 'rgba(0,0,0,0)')
        g.fillStyle = gr
        g.fillRect(x + dx - rad, y + dy - rad, rad * 2, rad * 2)
      }
  }
  // paper fibres
  for (let k = 0; k < 400; k++) {
    g.fillStyle = `rgba(80, 70, 50, ${0.03 + r() * 0.04})`
    g.fillRect(r() * size, r() * size, 1, 1)
  }
  return img(g, size, size)
}

export interface WashCell {
  lon: number
  lat: number
  fit: number
}

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))

/**
 * The fit as a watercolour glaze: Gaussian-smoothed field of the cell fits, coloured from almost
 * transparent to petrol, with granulation and a slightly darker rim where the wash ends.
 * Returns the painted RGBA field over `bbox`; `washTile` cuts map tiles from it.
 */
export interface WashField {
  bbox: [number, number, number, number]
  W: number
  H: number
  rgba: Uint8ClampedArray
}

export function fitWash(cells: WashCell[], bbox: [number, number, number, number], px = 1400): WashField {
  const [w, s, e, n] = bbox
  const mPerDegLon = 111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180)
  const W = px
  const H = Math.round(px * ((n - s) * 111_320) / ((e - w) * mPerDegLon))
  const mPerPx = ((e - w) * mPerDegLon) / W
  const sigma = 75 / mPerPx
  const R = Math.ceil(sigma * 3)
  const sum = new Float32Array(W * H)
  const wsum = new Float32Array(W * H)
  const kernel: number[] = []
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) kernel.push(Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma)))
  for (const c of cells) {
    const cx = Math.round(((c.lon - w) / (e - w)) * W)
    const cy = Math.round(((n - c.lat) / (n - s)) * H)
    let k = 0
    for (let dy = -R; dy <= R; dy++) {
      const y = cy + dy
      for (let dx = -R; dx <= R; dx++, k++) {
        const x = cx + dx
        if (x < 0 || y < 0 || x >= W || y >= H) continue
        const i = y * W + x
        sum[i] += kernel[k] * c.fit
        wsum[i] += kernel[k]
      }
    }
  }
  const out = new ImageData(W, H)
  const lo = hex(INK.petrolLight)
  const hi = hex(INK.petrolDark)
  const r = rng(7)
  // low-frequency noise for uneven pigment
  const NW = 64
  const NH = Math.ceil((NW * H) / W)
  const noise = Float32Array.from({ length: NW * NH }, () => r())
  const smoothNoise = (x: number, y: number) => {
    const fx = (x / W) * (NW - 1)
    const fy = (y / H) * (NH - 1)
    const x0 = Math.floor(fx)
    const y0 = Math.floor(fy)
    const tx = fx - x0
    const ty = fy - y0
    const at = (i: number, j: number) => noise[Math.min(NH - 1, j) * NW + Math.min(NW - 1, i)]
    return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty
  }
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x
      const cover = Math.min(1, wsum[i] / 1.4)
      if (cover < 0.02) continue
      const fit = sum[i] / wsum[i]
      const t = Math.max(0, Math.min(1, (fit - 35) / 55))
      const edge = cover > 0.18 && cover < 0.42 ? 0.08 : 0 // pigment pools at the edge of a wash
      const grain = 0.8 + 0.4 * smoothNoise(x, y)
      // capped well below opaque: the wash tints the land, the relief always shows through
      const a = Math.min(0.42, (Math.pow(t, 1.4) * 0.42 * Math.min(1, cover * 1.6) + edge * t) * grain)
      const o = i * 4
      out.data[o] = lo[0] + (hi[0] - lo[0]) * t
      out.data[o + 1] = lo[1] + (hi[1] - lo[1]) * t
      out.data[o + 2] = lo[2] + (hi[2] - lo[2]) * t
      out.data[o + 3] = Math.round(a * 255)
    }
  return { bbox, W, H, rgba: out.data }
}

/**
 * One 256 px web-mercator tile of the wash as PNG bytes (bilinear sampling). Served through a
 * MapLibre protocol: raster tiles drape cleanly on terrain, a single large image source does not
 * (it smeared into vertical streaks at mid zoom).
 */
export async function washTile(f: WashField, z: number, x: number, y: number): Promise<ArrayBuffer> {
  const N = 256
  const [w, s, e, n] = f.bbox
  const out = new ImageData(N, N)
  const n2 = 2 ** z
  for (let py = 0; py < N; py++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (py + 0.5) / N)) / n2))) * 180) / Math.PI
    const fy = ((n - lat) / (n - s)) * f.H - 0.5
    if (fy < 0 || fy >= f.H - 1) continue
    const y0 = Math.floor(fy)
    const ty = fy - y0
    for (let px = 0; px < N; px++) {
      const lon = ((x + (px + 0.5) / N) / n2) * 360 - 180
      const fx = ((lon - w) / (e - w)) * f.W - 0.5
      if (fx < 0 || fx >= f.W - 1) continue
      const x0 = Math.floor(fx)
      const tx = fx - x0
      const o = (py * N + px) * 4
      for (let c = 0; c < 4; c++) {
        const i00 = (y0 * f.W + x0) * 4 + c
        const i01 = i00 + 4
        const i10 = i00 + f.W * 4
        const i11 = i10 + 4
        out.data[o + c] = (f.rgba[i00] * (1 - tx) + f.rgba[i01] * tx) * (1 - ty) + (f.rgba[i10] * (1 - tx) + f.rgba[i11] * tx) * ty
      }
    }
  }
  const cv = new OffscreenCanvas(N, N)
  cv.getContext('2d')!.putImageData(out, 0, 0)
  return (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer()
}

/** Tiny SVG pin, slightly wobbly, for map markers. */
export function pinSvg(color: string, label = ''): string {
  return `<svg viewBox="0 0 34 44" width="34" height="44" aria-hidden="true">
    <ellipse cx="18" cy="41" rx="7" ry="2.2" fill="rgba(70,60,45,.22)"/>
    <path d="M17 40.5c-.6-5.8-11.6-12.4-11.7-21.6C5.2 11.4 10.6 5.3 17.2 5.4c6.5.1 11.6 5.9 11.4 13.2-.3 9.4-10.6 15.6-11.6 21.9z"
      fill="${color}" stroke="#3b3228" stroke-width="1.3" stroke-linejoin="round"/>
    <circle cx="17.1" cy="18.4" r="6.4" fill="#FBF8F1" stroke="#3b3228" stroke-width=".9"/>
    <text x="17.1" y="21.6" text-anchor="middle" font-size="9" font-weight="600" fill="#3b3228" font-family="Host Grotesk, sans-serif">${label}</text>
  </svg>`
}

/** Mini elevation profile as an SVG path (area under the line). */
export function profileSvg(values: number[], w = 260, h = 56): string {
  const min = Math.min(...values)
  const max = Math.max(...values, min + 20)
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 6 - ((v - min) / (max - min)) * (h - 14)] as LonLat)
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('')
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Elevation profile, ${Math.round(min)} to ${Math.round(max)} m">
    <path d="${line}L${w},${h}L0,${h}Z" fill="rgba(154,91,63,.16)"/>
    <path d="${line}" fill="none" stroke="${INK.climb}" stroke-width="1.6" stroke-linejoin="round" stroke-dasharray="1 3" stroke-linecap="round"/>
    <text x="2" y="10" font-size="9" fill="#6d6458">${Math.round(max)} m</text>
    <text x="2" y="${h - 2}" font-size="9" fill="#6d6458">${Math.round(min)} m</text>
  </svg>`
}
