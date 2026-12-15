/** A WG-Gesucht ad as a place of the comparison in Check (WGs come first, own addresses second). */
import type { Listing } from '../api/types'
import { cellIdAt } from '../geo/laea'
import type { Place } from './profile'

/** The rent as the student pays it: all-in if the ad has it, else the base rent. */
export function listingRent(l: Listing): number | null {
  return l.rent_total_eur ?? l.rent_cold_eur
}

/** The place for `addPlace`; null if the ad has no point on the map. */
export function listingPlace(l: Listing, fallbackLabel: string): Omit<Place, 'id'> | null {
  if (!l.point) return null
  return {
    point: l.point,
    cellId: l.cell_id ?? cellIdAt(l.point),
    label: l.title ?? l.district ?? fallbackLabel,
    rentEur: listingRent(l),
    listingId: l.listing_id,
  }
}
