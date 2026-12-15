import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'

import { useI18n } from '../i18n/i18n'
import { storage } from '../state/storage'

const KEY = 'reach.v1.panels'
/** narrowest results column, and the map never gets narrower than this */
const RIGHT_MIN = 300
const MAP_MIN = 320
const LEFT_W = 360
const STEP = 40

interface PanelState {
  left: boolean
  right: boolean
  /** null = the default width of the current view */
  width: number | null
}

/**
 * The app opens with the results column (the best areas are the answer of Find) and, until a
 * programme is chosen, with the profile (N51). Only the width is remembered.
 */
function load(profileOpen: boolean): PanelState {
  try {
    const v = JSON.parse(storage.get(KEY) ?? '{}') as { width?: unknown }
    return {
      left: profileOpen,
      right: true,
      width: typeof v.width === 'number' && v.width >= RIGHT_MIN ? v.width : null,
    }
  } catch {
    return { left: profileOpen, right: true, width: null }
  }
}

/**
 * Both side columns can be folded away; the results column can be dragged wider, e.g. to see three
 * places side by side in the comparison (N30). The app starts with both folded (N33); the width is
 * kept in localStorage, never in the link.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useSidePanels(defaultWidth: number, hasLeft: boolean, profileOpen: boolean) {
  const [s, setS] = useState(() => load(profileOpen))
  useEffect(() => storage.set(KEY, JSON.stringify({ width: s.width })), [s.width])
  const width = s.width ?? defaultWidth
  const showRight = useCallback(() => setS((x) => (x.right ? x : { ...x, right: true })), [])
  const showLeft = useCallback(() => setS((x) => (x.left ? x : { ...x, left: true })), [])
  const style = {
    '--left-w': hasLeft && s.left ? `${LEFT_W}px` : '0px',
    '--right-w': s.right ? `${width}px` : '0px',
  } as CSSProperties
  return {
    ...s,
    width,
    style,
    toggleLeft: () => setS((x) => ({ ...x, left: !x.left })),
    toggleRight: () => setS((x) => ({ ...x, right: !x.right })),
    showRight,
    showLeft,
    setWidth: (w: number | null) => setS((x) => ({ ...x, width: w, right: true })),
  }
}

/**
 * Fold buttons at the inner edges of both columns and the drag handle of the results column.
 * `left` is the profile: the left column on wide screens, the drawer on medium ones.
 */
export function PanelEdges({
  panels,
  hasLeft,
  left,
}: {
  panels: ReturnType<typeof useSidePanels>
  hasLeft: boolean
  left: { open: boolean; toggle: () => void }
}) {
  const { t } = useI18n()
  const handle = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const { setWidth, width } = panels

  const clamp = useCallback(
    (w: number) => {
      const layout = handle.current?.parentElement
      const total = layout?.clientWidth ?? window.innerWidth
      const left = hasLeft && panels.left ? LEFT_W : 0
      return Math.round(Math.max(RIGHT_MIN, Math.min(w, total - left - MAP_MIN)))
    },
    [hasLeft, panels.left],
  )

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    const rect = handle.current?.parentElement?.getBoundingClientRect()
    if (rect) setWidth(clamp(rect.right - e.clientX))
  }
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture(e.pointerId)
    setDragging(false)
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') setWidth(clamp(width + STEP))
    else if (e.key === 'ArrowRight') setWidth(clamp(width - STEP))
    else if (e.key === 'Home') setWidth(null)
    else return
    e.preventDefault()
  }

  return (
    <>
      <button
        type="button"
        className="panel-fold panel-fold-left"
        aria-expanded={left.open}
        aria-label={t(left.open ? 'panels.hideProfile' : 'panels.showProfile')}
        title={t(left.open ? 'panels.hideProfile' : 'panels.showProfile')}
        onClick={left.toggle}
      >
        <span aria-hidden="true">{left.open ? '‹' : '›'}</span>
      </button>
      <button
        type="button"
        className="panel-fold panel-fold-right"
        aria-expanded={panels.right}
        aria-label={t(panels.right ? 'panels.hideResults' : 'panels.showResults')}
        title={t(panels.right ? 'panels.hideResults' : 'panels.showResults')}
        onClick={panels.toggleRight}
      >
        <span aria-hidden="true">{panels.right ? '›' : '‹'}</span>
      </button>
      {panels.right && (
        <div
          ref={handle}
          className={`panel-resize${dragging ? ' is-dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label={t('panels.resize')}
          aria-valuenow={width}
          aria-valuemin={RIGHT_MIN}
          tabIndex={0}
          title={t('panels.resize')}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onDoubleClick={() => setWidth(null)}
          onKeyDown={onKey}
        />
      )}
    </>
  )
}
