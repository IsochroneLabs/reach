import { storage } from '../state/storage'

export const SEEN_KEY = 'reach.v1.intro'

/**
 * The intro is for a student's first look in this browser session: not for shared links (the
 * profile is in the hash), not for a direct path such as /check, not under reduced motion (R9).
 * Read once, before the store writes the hash.
 */
export function shouldShowIntro(): boolean {
  if (window.location.hash.length > 1 || window.location.pathname !== '/') return false
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  return storage.getSession(SEEN_KEY) === null
}
