import { useEffect, useRef } from 'react'

import { useI18n } from '../i18n/i18n'
import { storage } from '../state/storage'
import { SEEN_KEY } from './show'
import drawing from './neue-aula.png'

const clamp = (x: number) => Math.min(1, Math.max(0, x))
const ease = (t: number) => t * t * (3 - 2 * t)
/** Eased progress of `p` between a and b. */
const seg = (p: number, a: number, b: number) => ease(clamp((p - a) / (b - a)))

/**
 * Front of the Neue Aula as a line drawing, then a short scroll or swipe zooms towards the
 * entrance and hands over to the app. One-way: when it is done it is removed from the DOM, so
 * there is no banner to scroll back up to (docs/design.md §10, "Intro").
 */
export function Intro({ onDone }: { onDone: () => void }) {
  const { t } = useI18n()
  const root = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const art = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const cue = useRef<HTMLDivElement>(null)
  const finished = useRef(false)

  useEffect(() => {
    const el = root.current
    const tr = track.current
    if (!el || !tr) return
    el.focus({ preventScroll: true })
    const finish = () => {
      if (finished.current) return
      finished.current = true
      storage.setSession(SEEN_KEY, '1')
      onDone()
    }
    let raf = 0
    let idle = 0
    const frame = () => {
      raf = 0
      const max = tr.offsetHeight - el.clientHeight
      const p = max > 0 ? clamp(el.scrollTop / max) : 1
      if (art.current) {
        art.current.style.transform = `scale(${1 + seg(p, 0, 0.8) * 0.7})`
        art.current.style.opacity = String(1 - seg(p, 0.4, 0.8))
      }
      if (words.current) {
        words.current.style.opacity = String(1 - seg(p, 0, 0.3))
        words.current.style.transform = `translateY(${-seg(p, 0, 0.3) * 24}px)`
      }
      if (cue.current) cue.current.style.opacity = String(1 - seg(p, 0, 0.12))
      el.style.setProperty('--intro-paper', String(1 - seg(p, 0.6, 0.95)))
      if (p >= 0.97) {
        finish()
        return
      }
      // a thumb that stops half way must not leave a see-through layer over the app: once the scroll
      // has rested past the middle, the rest plays by itself (phones: momentum ends anywhere)
      window.clearTimeout(idle)
      if (p > 0.45) idle = window.setTimeout(() => el.scrollTo({ top: max, behavior: 'smooth' }), 160)
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(frame)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish()
    }
    frame()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    window.addEventListener('keydown', onKey)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      window.clearTimeout(idle)
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('keydown', onKey)
    }
  }, [onDone])

  const skip = () => {
    storage.setSession(SEEN_KEY, '1')
    onDone()
  }

  return (
    <div className="intro" ref={root} tabIndex={-1} role="dialog" aria-label={t('intro.label')} data-testid="intro">
      <button type="button" className="intro-skip" onClick={skip}>
        {t('intro.skip')}
      </button>
      <div className="intro-track" ref={track}>
        <div className="intro-stage">
          <div className="intro-art" ref={art}>
            <img src={drawing} alt={t('intro.alt')} width={3300} height={1044} fetchPriority="high" />
          </div>
          <div className="intro-words" ref={words}>
            <p className="intro-brand">{t('app.name')}</p>
            <h2 className="intro-title">{t('intro.title')}</h2>
          </div>
          <div className="intro-cue" ref={cue} aria-hidden="true">
            <span>{t('intro.cue')}</span>
            <i />
          </div>
        </div>
      </div>
    </div>
  )
}
