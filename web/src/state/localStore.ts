import { useSyncExternalStore } from 'react'

import { storage } from './storage'

/**
 * A value kept in localStorage and shared by every component that reads it, without a provider.
 * Only for browser-side choices that never leave the device (AGENTS.md rule 9).
 */
export function localStore<T>(key: string, parse: (raw: unknown) => T) {
  let value: T = (() => {
    try {
      return parse(JSON.parse(storage.get(key) ?? 'null'))
    } catch {
      return parse(null)
    }
  })()
  const listeners = new Set<() => void>()
  const set = (next: T | ((v: T) => T)) => {
    value = typeof next === 'function' ? (next as (v: T) => T)(value) : next
    storage.set(key, JSON.stringify(value))
    listeners.forEach((l) => l())
  }
  const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }
  const use = () => useSyncExternalStore(subscribe, () => value, () => value)
  return { use, set, get: () => value }
}
