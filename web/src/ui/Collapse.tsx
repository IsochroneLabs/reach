import type { ReactNode } from 'react'

/**
 * Expands and collapses in place: the height runs from 0 to its natural size (a grid row going
 * 0fr → 1fr), so content never jumps. A closed region is `inert` and `visibility: hidden` (no
 * focus, no screen reader, no hit tests). `appear` also expands a region that is rendered open for
 * the first time. A transition, not a keyframe, so a change of mind reverses it from where it is.
 */
export function Collapse({
  open,
  id,
  className,
  appear,
  children,
}: {
  open: boolean
  id?: string
  className?: string
  appear?: boolean
  children: ReactNode
}) {
  return (
    <div
      id={id}
      className={`collapse${className ? ` ${className}` : ''}`}
      data-open={open}
      data-appear={appear || undefined}
      inert={!open}
    >
      <div className="collapse-inner">{children}</div>
    </div>
  )
}
