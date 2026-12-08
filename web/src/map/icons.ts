/**
 * Symbols of the place pins (N42): one per destination type, drawn for reach as simple strokes
 * on a 24 × 24 grid (no icon set, no brand logos). The same path draws the round petrol pins of
 * the map layer (canvas) and the labelled trip markers (inline SVG), design.md §6.2.
 */

const GLYPHS: Record<string, string> = {
  // basket
  grocery: 'M4.5 10h15l-1.6 8.2a1.2 1.2 0 0 1-1.2 1H7.3a1.2 1.2 0 0 1-1.2-1zM8.5 10l3.5-5.5 3.5 5.5M9.5 13.5v3M14.5 13.5v3',
  // fork and knife
  mensa: 'M7.5 4v5.5a2 2 0 0 0 4 0V4M9.5 4v16M16.5 20V4c-1.8 1.6-2.6 4.2-2.6 7.6h2.6',
  // open book
  library: 'M4 6.2c2.9-1 5.5-.8 8 1.2 2.5-2 5.1-2.2 8-1.2v12c-2.9-1-5.5-.8-8 1.2-2.5-2-5.1-2.2-8-1.2zM12 7.4v12',
  // cross
  pharmacy: 'M9.5 5h5v4.5H19v5h-4.5V19h-5v-4.5H5v-5h4.5z',
  // doctor's bag
  doctor: 'M4.5 8.5h15v10.5h-15zM9 8.5V6h6v2.5M12 11v5.5M9.25 13.75h5.5',
  // tree
  park: 'M12 3.5l5 6.5h-2.8l3.8 5.5H6l3.8-5.5H7zM12 15.5v5',
  // a house with an arched door, for every faith alike
  place_of_worship: 'M5 20V10.5L12 5l7 5.5V20zM10 20v-4.5a2 2 0 0 1 4 0V20',
  // glass
  nightlife: 'M5.5 5h13L12 12.5zM12 12.5V19M8.5 19h7',
  // film frame
  cinema_theatre: 'M4.5 6h15v12h-15zM8.5 6v12M15.5 6v12M4.5 10h4M4.5 14h4M15.5 10h4M15.5 14h4',
  // train
  main_station: 'M7.5 4h9a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM5.5 10.5h13M9 13.5h.01M15 13.5h.01M8.5 20l1.8-3.5M15.5 20l-1.8-3.5',
  // ball
  sport: 'M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16zM4.7 9c4.6 1.4 10 1.4 14.6 0M4.7 15c4.6-1.4 10-1.4 14.6 0',
  // star
  hobby: 'M12 4.5l2.3 4.8 5.2.7-3.8 3.6.9 5.2L12 16.3l-4.6 2.5.9-5.2L4.5 10l5.2-.7z',
  // mortarboard
  campus_site: 'M2.5 9.5L12 5l9.5 4.5L12 14zM6.5 11.5v4.3c3.3 2.2 7.7 2.2 11 0v-4.3M21.5 9.5v4.5',
}
GLYPHS.university_sports = GLYPHS.sport
const DOT = 'M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6z'

export const PETROL = '#2F7F8A'
export const PETROL_DARK = '#26476B'
export const TERRA = '#B4523A'
const PAPER = '#FBF8F1'

/** The stroke path of a type's symbol (a dot for a type without one). */
export function glyph(type: string): string {
  return GLYPHS[type] ?? DOT
}

/** Every type with a symbol, for registering the pin images once. */
export function glyphTypes(): string[] {
  return [...Object.keys(GLYPHS), 'other']
}

/** Inline SVG of a symbol, white strokes, for a DOM marker. */
export function glyphSvg(type: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', glyph(type))
  svg.append(path)
  return svg
}

/**
 * A round pin with the symbol, as image data for a MapLibre symbol layer: a petrol disc with a
 * paper ring and a soft shadow (design.md §6.2), drawn at twice the size for sharp screens.
 */
export function pinImage(type: string, size = 26, fill = PETROL): { data: ImageData; pixelRatio: number } {
  const ratio = 2
  const pad = 3
  const n = (size + 2 * pad) * ratio
  const c = document.createElement('canvas')
  c.width = c.height = n
  const g = c.getContext('2d')!
  g.scale(ratio, ratio)
  const mid = size / 2 + pad
  g.shadowColor = 'rgba(70, 55, 35, 0.3)'
  g.shadowBlur = 3
  g.shadowOffsetY = 1
  g.beginPath()
  g.arc(mid, mid, size / 2 - 1, 0, 2 * Math.PI)
  g.fillStyle = PAPER
  g.fill()
  g.shadowColor = 'transparent'
  g.beginPath()
  g.arc(mid, mid, size / 2 - 3, 0, 2 * Math.PI)
  g.fillStyle = fill
  g.fill()
  // the 24-unit symbol inside the disc
  const s = (size - 10) / 24
  g.translate(mid - 12 * s, mid - 12 * s)
  g.scale(s, s)
  g.strokeStyle = '#FFFFFF'
  g.lineWidth = 1.6 / s // 1.6 px on screen
  g.lineCap = 'round'
  g.lineJoin = 'round'
  g.stroke(new Path2D(glyph(type)))
  return { data: g.getImageData(0, 0, n, n), pixelRatio: ratio }
}
