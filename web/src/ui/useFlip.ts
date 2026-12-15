import { useLayoutEffect, useRef, type RefObject } from 'react'

import { animatedOffset, EASE_INOUT, EASE_OUT, reducedMotion, tokenMs } from './motion'

interface Pos {
  x: number
  y: number
}

function measure(el: HTMLElement): Map<string, Pos> {
  const out = new Map<string, Pos>()
  for (const child of Array.from(el.children) as HTMLElement[]) {
    const id = child.dataset.flip
    // offsetTop/Left ignore transforms: they are the layout position, not the animated one
    if (id) out.set(id, { x: child.offsetLeft, y: child.offsetTop })
  }
  return out
}

/**
 * Animated sorting (FLIP): children of `ref` marked `data-flip="<id>"` glide to their new place when
 * `signature` changes (an order, a group, an open card); new children fade in. A change that comes
 * while a move is still running starts from where the child is on screen right now, so the
 * motion can be interrupted at any time. Children that are being dragged (`data-dragging`) are left
 * alone.
 */
export function useFlip(ref: RefObject<HTMLElement | null>, signature: string): void {
  const prev = useRef<Map<string, Pos> | null>(null)

  // keep the snapshot fresh when the layout changes without a new signature (an expanding card,
  // a resized column): the next move then starts from the real previous place
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (prev.current) prev.current = measure(el)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const before = prev.current
    const reduced = reducedMotion()
    const duration = tokenMs('--motion-flip', 260)
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const id = child.dataset.flip
      if (!id || before === null || reduced || child.dataset.dragging) continue
      const was = before.get(id)
      if (!was) {
        child.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], {
          duration,
          easing: EASE_OUT,
        })
        continue
      }
      const now = { x: child.offsetLeft, y: child.offsetTop }
      const running = animatedOffset(child)
      const dx = was.x + running.x - now.x
      const dy = was.y + running.y - now.y
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
      for (const a of child.getAnimations()) if (a.id === 'flip') a.cancel()
      const a = child.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
        duration,
        easing: EASE_INOUT,
      })
      a.id = 'flip'
    }
    prev.current = measure(el)
  }, [ref, signature])
}
