/**
 * Own destinations (notes N49): addresses the student adds (work, friends, a club …). Kept only in
 * this browser (`localStorage`), never sent to the server except as the target point of a live
 * route; they show travel times but are not part of the fit (no times per cell exist for them).
 */
import { useSyncExternalStore } from 'react'

import type { LonLat } from '../api/types'
import { storage } from './storage'

export interface OwnPlace {
  id: string
  name: string
  point: LonLat
}

const KEY = 'reach.v1.own'
/** at most this many own destinations: each costs two live routes per WG or place */
export const MAX_OWN = 5

function read(): OwnPlace[] {
  try {
    const v = JSON.parse(storage.get(KEY) ?? '[]') as unknown
    if (!Array.isArray(v)) return []
    return v
      .filter(
        (p): p is OwnPlace =>
          !!p &&
          typeof p.id === 'string' &&
          typeof p.name === 'string' &&
          Array.isArray(p.point) &&
          p.point.length === 2 &&
          p.point.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)),
      )
      .slice(0, MAX_OWN)
  } catch {
    return []
  }
}

let places = read()
const listeners = new Set<() => void>()

function write(next: OwnPlace[]) {
  places = next
  storage.set(KEY, JSON.stringify(next))
  listeners.forEach((l) => l())
}

export function addOwnPlace(name: string, point: LonLat): boolean {
  if (places.length >= MAX_OWN) return false
  write([...places, { id: `${Date.now().toString(36)}${places.length}`, name: name.slice(0, 80), point }])
  return true
}

export function removeOwnPlace(id: string) {
  write(places.filter((p) => p.id !== id))
}

export function useOwnPlaces(): OwnPlace[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => places,
  )
}
