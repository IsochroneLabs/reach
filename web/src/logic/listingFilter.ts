import type { Listing } from '../api/types'

export type ListingSort = 'fit' | 'rent' | 'size' | 'newest'

/** What a student filters the WG-Gesucht ads by (N34); empty values filter nothing. */
export interface ListingFilter {
  kinds: Listing['kind'][]
  /** warm rent, or cold rent when the ad gives no warm rent */
  maxRent: number | null
  /** room size; the whole flat for studios and flats */
  minSize: number | null
  minRooms: number | null
  /** people in the flat share, the student included */
  maxHousehold: number | null
  /** free on this date or earlier (ISO date) */
  availableBy: string | null
  /** no end date */
  unlimitedOnly: boolean
  furnished: 'any' | 'yes' | 'no'
  /** every one of these feature keys */
  features: string[]
  /** any of these districts */
  districts: string[]
  sort: ListingSort
}

export const NO_FILTER: ListingFilter = {
  kinds: [],
  maxRent: null,
  minSize: null,
  minRooms: null,
  maxHousehold: null,
  availableBy: null,
  unlimitedOnly: false,
  furnished: 'any',
  features: [],
  districts: [],
  sort: 'fit',
}

export function rentOf(l: Listing): number | null {
  return l.rent_total_eur ?? l.rent_cold_eur
}

/** Number of filters that are set (the sort is not a filter). */
export function activeCount(f: ListingFilter): number {
  return (
    (f.kinds.length ? 1 : 0) +
    (f.maxRent != null ? 1 : 0) +
    (f.minSize != null ? 1 : 0) +
    (f.minRooms != null ? 1 : 0) +
    (f.maxHousehold != null ? 1 : 0) +
    (f.availableBy ? 1 : 0) +
    (f.unlimitedOnly ? 1 : 0) +
    (f.furnished !== 'any' ? 1 : 0) +
    f.features.length +
    (f.districts.length ? 1 : 0)
  )
}

/**
 * Keep the listings that pass every set filter, in the chosen order. A value the ad does not state
 * (no size, no rent) fails a filter on that value: the student asked for it to be known.
 */
export function applyFilter(listings: Listing[], f: ListingFilter): Listing[] {
  const kept = listings.filter((l) => {
    if (f.kinds.length && !f.kinds.includes(l.kind)) return false
    const rent = rentOf(l)
    if (f.maxRent != null && (rent == null || rent > f.maxRent)) return false
    if (f.minSize != null && (l.size_m2 == null || l.size_m2 < f.minSize)) return false
    if (f.minRooms != null && (l.rooms == null || l.rooms < f.minRooms)) return false
    if (f.maxHousehold != null && l.kind === 'wg_room' && (l.household_size == null || l.household_size > f.maxHousehold)) return false
    if (f.availableBy && l.available_from && l.available_from > f.availableBy) return false
    if (f.unlimitedOnly && l.available_to) return false
    if (f.furnished === 'yes' && l.furnished !== 'full' && l.furnished !== 'partly') return false
    if (f.furnished === 'no' && (l.furnished === 'full' || l.furnished === 'partly')) return false
    if (f.features.length && !f.features.every((k) => l.features?.includes(k))) return false
    if (f.districts.length && (!l.district || !f.districts.includes(l.district))) return false
    return true
  })
  const last = Number.POSITIVE_INFINITY
  const by: Record<ListingSort, (a: Listing, b: Listing) => number> = {
    fit: (a, b) => (b.fit ?? -1) - (a.fit ?? -1),
    rent: (a, b) => (rentOf(a) ?? last) - (rentOf(b) ?? last),
    size: (a, b) => (b.size_m2 ?? -1) - (a.size_m2 ?? -1),
    newest: (a, b) => b.first_seen.localeCompare(a.first_seen),
  }
  // stable: ties keep the API's order (best fit first)
  return kept.map((l, i) => [l, i] as const).sort((a, b) => by[f.sort](a[0], b[0]) || a[1] - b[1]).map(([l]) => l)
}

/** Feature keys and districts that occur, most frequent first, for the filter choices. */
export function choices(listings: Listing[]): { features: string[]; districts: string[] } {
  const count = (values: (string | null | undefined)[]) => {
    const m = new Map<string, number>()
    for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k)
  }
  return {
    features: count(listings.flatMap((l) => l.features ?? [])),
    districts: count(listings.map((l) => l.district)),
  }
}

/** A filter read back from storage: unknown or broken parts fall back to "no filter". */
export function parseFilter(raw: unknown): ListingFilter {
  if (!raw || typeof raw !== 'object') return NO_FILTER
  const v = raw as Partial<Record<keyof ListingFilter, unknown>>
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null)
  const strs = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
  const kinds = strs(v.kinds).filter((k): k is Listing['kind'] => ['wg_room', 'studio', 'flat'].includes(k))
  return {
    kinds,
    maxRent: num(v.maxRent),
    minSize: num(v.minSize),
    minRooms: num(v.minRooms),
    maxHousehold: num(v.maxHousehold),
    availableBy: typeof v.availableBy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.availableBy) ? v.availableBy : null,
    unlimitedOnly: v.unlimitedOnly === true,
    furnished: v.furnished === 'yes' || v.furnished === 'no' ? v.furnished : 'any',
    features: strs(v.features),
    districts: strs(v.districts),
    sort: v.sort === 'rent' || v.sort === 'size' || v.sort === 'newest' ? v.sort : 'fit',
  }
}
