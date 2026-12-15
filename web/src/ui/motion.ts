/**
 * Motion helpers (docs/design.md §10). Durations and easings live in `index.css` as `--motion-*`
 * tokens; JavaScript reads them from there, so CSS and script never disagree. Everything is off
 * under `prefers-reduced-motion` (the tokens turn 0 ms, the helpers return early).
 */

export function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** A duration token such as `--motion-flip` in milliseconds. */
export function tokenMs(name: string, fallback: number): number {
  if (typeof document === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const n = parseFloat(v)
  if (!Number.isFinite(n)) return fallback
  return v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : n
}

export const EASE_SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)'
export const EASE_INOUT = 'cubic-bezier(0.45, 0, 0.2, 1)'
export const EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

/**
 * "Pulse to confirm": one short grow-and-settle on the element that just did something (a copied
 * link, a chosen importance, an added destination). A second call restarts it.
 */
export function pulse(el: Element | null | undefined, scale = 1.1): void {
  if (!el || reducedMotion() || typeof el.animate !== 'function') return
  for (const a of el.getAnimations()) if (a.id === 'pulse') a.cancel()
  const a = el.animate(
    [{ transform: 'scale(1)' }, { transform: `scale(${scale})`, offset: 0.35 }, { transform: 'scale(1)' }],
    { duration: tokenMs('--motion-pulse', 380), easing: EASE_SPRING },
  )
  a.id = 'pulse'
}

/** Current translation of an element caused by a running animation (0, 0 when there is none). */
export function animatedOffset(el: HTMLElement): { x: number; y: number } {
  const t = getComputedStyle(el).transform
  if (!t || t === 'none') return { x: 0, y: 0 }
  const m = new DOMMatrixReadOnly(t)
  return { x: m.m41, y: m.m42 }
}
