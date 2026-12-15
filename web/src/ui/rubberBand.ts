import { useEffect } from 'react'

import { reducedMotion, tokenMs } from './motion'

/**
 * Scroll areas that bounce at their edges: pulling past the top or bottom moves the content a
 * little, with growing resistance, and it springs back on release. It tells the student "this is
 * the end" and feels like a phone on desktop too. The big areas (columns, drawer, sheet) bounce
 * even when everything fits; every other scroll area (lists in a card, the map settings, the
 * search suggestions) bounces once it really scrolls.
 */
const COLUMNS = '.col-profile, .col-results, .drawer, .sheet-body'
const MAX_PX = 72
const SOFTNESS = 140
const WHEEL_IDLE_MS = 110

const damp = (d: number) => Math.sign(d) * MAX_PX * (1 - Math.exp(-Math.abs(d) / SOFTNESS))

/** The nearest scroll area around the target that can bounce. */
function column(target: EventTarget | null): HTMLElement | null {
  let el = target instanceof Element ? target : null
  while (el && el !== document.body) {
    if (el.matches(COLUMNS)) return el as HTMLElement
    if (el.matches('textarea, select, input')) return null
    const oy = getComputedStyle(el).overflowY
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) return el as HTMLElement
    el = el.parentElement
  }
  return null
}

function atTop(el: HTMLElement): boolean {
  return el.scrollTop <= 0
}
function atBottom(el: HTMLElement): boolean {
  return el.scrollTop + el.clientHeight >= el.scrollHeight - 1
}

function move(el: HTMLElement, px: number, spring: boolean): void {
  const ms = tokenMs('--motion-rubber', 420)
  for (const child of Array.from(el.children) as HTMLElement[]) {
    child.style.transition = spring ? `transform ${ms}ms var(--ease-spring)` : 'none'
    child.style.transform = px ? `translateY(${px}px)` : ''
  }
}

export function useRubberBand(): void {
  useEffect(() => {
    if (reducedMotion()) return
    let active: HTMLElement | null = null
    let startY = 0
    let raw = 0
    let idle: ReturnType<typeof setTimeout> | undefined

    const release = () => {
      if (active) move(active, 0, true)
      active = null
      raw = 0
    }
    const pull = (el: HTMLElement, d: number) => {
      if (active && active !== el) release()
      active = el
      raw = d
      move(el, damp(d), false)
    }

    const onStart = (e: TouchEvent) => {
      release()
      startY = e.touches[0].clientY
      raw = 0
    }
    const onMove = (e: TouchEvent) => {
      const el = column(e.target)
      if (!el) return
      const y = e.touches[0].clientY
      const dy = y - startY
      if ((atTop(el) && dy > 0) || (atBottom(el) && dy < 0)) {
        pull(el, dy)
        if (e.cancelable) e.preventDefault()
      } else {
        // not at an edge (yet): the pull starts counting from the edge
        startY = y
        if (active) release()
      }
    }
    const onWheel = (e: WheelEvent) => {
      const el = column(e.target)
      if (!el || e.ctrlKey) return
      const up = e.deltaY < 0 && atTop(el)
      const down = e.deltaY > 0 && atBottom(el)
      if (!up && !down) {
        if (active) release()
        return
      }
      pull(el, (active === el ? raw : 0) - e.deltaY)
      clearTimeout(idle)
      idle = setTimeout(release, WHEEL_IDLE_MS)
    }

    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchmove', onMove, { passive: false })
    document.addEventListener('touchend', release, { passive: true })
    document.addEventListener('touchcancel', release, { passive: true })
    document.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      clearTimeout(idle)
      release()
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', release)
      document.removeEventListener('touchcancel', release)
      document.removeEventListener('wheel', onWheel)
    }
  }, [])
}
