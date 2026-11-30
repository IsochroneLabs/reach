import { localStore } from './localStore'

/** A place the student does not want to count, e.g. a badly rated supermarket (N34). */
export interface AvoidedPlace {
  destination_id: string
  /** profile key it was avoided for, e.g. `grocery` */
  key: string
  name: string | null
}

function parse(raw: unknown): AvoidedPlace[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (p): p is AvoidedPlace =>
      !!p && typeof p === 'object' && typeof p.destination_id === 'string' && typeof p.key === 'string',
  )
}

const store = localStore('reach.v1.avoid', parse)

/** Avoided places, newest last; kept in this browser only, never in the link or on the server. */
export const useAvoided = store.use

export function avoidPlace(place: AvoidedPlace) {
  store.set((list) => [...list.filter((p) => p.destination_id !== place.destination_id), place])
}

export function restorePlace(destinationId: string) {
  store.set((list) => list.filter((p) => p.destination_id !== destinationId))
}
