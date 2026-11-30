import type { Mode, Trip } from '../api/types'

export interface ChosenTrip {
  /** the profile key the trip belongs to (`grocery`, `sport:tennis`, `campus_site`) */
  key: string
  trip: Trip
}

const CAMPUS = 'campus_site'

/** The student's choices among the places of one type (N34). */
export interface TripChoice {
  /** destination ids the student does not want (kept in the browser) */
  avoid?: ReadonlySet<string>
  /** profile key → destination id the student picked for this place */
  prefer?: Readonly<Record<string, string>>
}

/** The trips that belong to a profile key: its own type or label, else the plain type. */
function tripsOfKey(trips: Trip[], key: string): Trip[] {
  const own = trips.filter((t) => t.destination_type === key)
  return own.length ? own : trips.filter((t) => t.destination_type === key.split(':')[0])
}

/** Fastest trip among the student's modes, per destination, fastest destination first. */
function bestPerDestination(trips: Trip[], modes: Mode[]): Trip[] {
  const best = new Map<string, Trip>()
  for (const tr of trips) {
    if (tr.minutes == null || !modes.includes(tr.mode)) continue
    const cur = best.get(tr.destination_id)
    if (!cur || (cur.minutes ?? Infinity) > tr.minutes) best.set(tr.destination_id, tr)
  }
  return [...best.values()].sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0))
}

/**
 * The places of one profile key the student can choose from (the API sends the nearest k per
 * type), fastest first, without the avoided ones. Empty for the campus: the programme sets it.
 */
export function alternatives(trips: Trip[], modes: Mode[], key: string, avoid?: ReadonlySet<string>): Trip[] {
  if (key === CAMPUS) return []
  return bestPerDestination(tripsOfKey(trips, key), modes).filter((t) => !avoid?.has(t.destination_id))
}

/**
 * The trips a place card shows, routes and labels on the map (N29): per profile key the fastest
 * trip among the student's modes, or the place the student picked, never an avoided one (N34);
 * for the campus every campus site of the student (the API sends only those), largest share
 * first, so the route goes to the student's own campus and never to the nearest site of another
 * programme. `keys` are in display order.
 */
export function chooseTrips(trips: Trip[], modes: Mode[], keys: string[], choice: TripChoice = {}): ChosenTrip[] {
  const out: ChosenTrip[] = []
  for (const key of keys) {
    if (key === CAMPUS) {
      const sites = bestPerDestination(trips.filter((t) => t.destination_type === CAMPUS), modes)
      sites.sort((a, b) => (b.share ?? 0) - (a.share ?? 0) || (a.minutes ?? 0) - (b.minutes ?? 0))
      for (const trip of sites) out.push({ key, trip })
      continue
    }
    const options = alternatives(trips, modes, key, choice.avoid)
    const picked = choice.prefer?.[key]
    const trip = options.find((t) => t.destination_id === picked) ?? options[0]
    if (trip) out.push({ key, trip })
  }
  return out
}
