import { useLayoutEffect, type RefObject } from 'react'

/**
 * A tab indicator that slides: it measures the active tab (`aria-pressed` or `aria-selected`) and
 * sets `--ind-x` and `--ind-w` on the group; CSS draws and moves the indicator with a transition,
 * so a quick second click redirects it mid-way. `data-ready` turns the transition on after the
 * first placement, so the indicator does not fly in on load.
 */
export function useSlideIndicator(ref: RefObject<HTMLElement | null>, active: string): void {
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const place = () => {
      const tab = root.querySelector<HTMLElement>('[aria-pressed="true"], [aria-selected="true"]')
      root.style.setProperty('--ind-x', `${tab?.offsetLeft ?? 0}px`)
      root.style.setProperty('--ind-w', `${tab?.offsetWidth ?? 0}px`)
    }
    place()
    const raf = requestAnimationFrame(() => {
      root.dataset.ready = '1'
    })
    if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(raf)
    const ro = new ResizeObserver(place)
    ro.observe(root)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [ref, active])
}
