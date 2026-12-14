/**
 * Camera of the 3D map (Rico, 8 Dec 2026: look in other directions, come closer, handle the
 * tilt): buttons to turn and tilt next to MapLibre's zoom and compass, the limits of each view,
 * and a sky at the horizon when the camera is tilted far.
 */
import type { IControl, Map as MlMap } from 'maplibre-gl'

import { LGL3D } from '../config'
import type { MapViewMode } from './illustrated'

/** Steepest tilt in 3D (MapLibre allows up to 85°; near it you look along the streets). */
export const MAX_PITCH_3D = 85
/** Closest zoom: with LGL data down to single houses and the 20 cm aerial image. */
export const MAX_ZOOM = LGL3D ? 19.5 : 18
const TURN = 45
const TILT = 15
const MIN_PITCH_3D = 0

export interface CameraText {
  left: string
  right: string
  up: string
  down: string
  north: string
}

const ICONS: Record<keyof CameraText, string> = {
  left: 'M12 5a7 7 0 1 1-6.6 4.7M5 4v5h5',
  right: 'M12 5a7 7 0 1 0 6.6 4.7M19 4v5h-5',
  up: 'M4 17l8-10 8 10M8 19h8',
  down: 'M4 7l8 10 8-10M8 5h8',
  north: 'M12 3l5 16-5-4-5 4z',
}

/** Turn, tilt and reset buttons, one MapLibre control group; shown only in 3D. */
export class CameraControl implements IControl {
  private box: HTMLDivElement | null = null
  private map: MlMap | null = null

  constructor(
    private text: CameraText,
    private home: { pitch: number; bearing: number },
  ) {}

  onAdd(map: MlMap): HTMLElement {
    this.map = map
    const box = document.createElement('div')
    box.className = 'maplibregl-ctrl maplibregl-ctrl-group map-camera'
    // hidden until the map knows its view: 2D must never show the turn and tilt buttons
    box.style.display = 'none'
    box.dataset.testid = 'camera-control'
    const add = (key: keyof CameraText, act: (m: MlMap) => void) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.title = this.text[key]
      b.setAttribute('aria-label', this.text[key])
      b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="${ICONS[key]}" fill="${key === 'north' ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`
      b.addEventListener('click', () => this.map && act(this.map))
      box.append(b)
    }
    add('left', (m) => m.easeTo({ bearing: m.getBearing() - TURN, duration: 450 }))
    add('right', (m) => m.easeTo({ bearing: m.getBearing() + TURN, duration: 450 }))
    add('up', (m) => m.easeTo({ pitch: Math.min(MAX_PITCH_3D, m.getPitch() + TILT), duration: 450 }))
    add('down', (m) => m.easeTo({ pitch: Math.max(MIN_PITCH_3D, m.getPitch() - TILT), duration: 450 }))
    add('north', (m) => m.easeTo({ bearing: this.home.bearing, pitch: this.home.pitch, duration: 700 }))
    this.box = box
    return box
  }

  onRemove() {
    this.box?.remove()
    this.map = null
  }

  show(on: boolean) {
    if (this.box) this.box.style.display = on ? '' : 'none'
  }
}

/**
 * Limits of a view: in 2D the map stays flat and north up (no turning, no tilting); in 3D it
 * turns freely and tilts up to MAX_PITCH_3D, with a sky above the horizon.
 */
export function applyCameraLimits(m: MlMap, view: MapViewMode) {
  const three = view === '3d'
  m.setMaxPitch(three ? MAX_PITCH_3D : 0)
  for (const h of [m.dragRotate, m.keyboard, m.touchZoomRotate] as const) {
    const handler = h as unknown as { enable?: () => void; disable?: () => void; enableRotation?: () => void; disableRotation?: () => void }
    if (h === m.dragRotate) (three ? handler.enable : handler.disable)?.call(h)
    else (three ? handler.enableRotation : handler.disableRotation)?.call(h)
  }
  m.touchPitch[three ? 'enable' : 'disable']()
  if (three) {
    m.setSky({
      'sky-color': '#C9DCE6',
      'horizon-color': '#F1ECE1',
      'fog-color': '#F1ECE1',
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.7,
      'fog-ground-blend': 0.88,
      'atmosphere-blend': 0,
    })
  }
}
