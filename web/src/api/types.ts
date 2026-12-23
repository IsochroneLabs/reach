/**
 * API shapes. Source: "API responses — proposal of S1.4" in docs/data_contract.md (Juju docs
 * stack, not yet in `dev`). Everything marked PROPOSED is not in that proposal; it is listed for
 * Juju as notes N17 and used only by the fixtures until the API decides.
 */

export type LonLat = [number, number]
export type Mode = 'walk' | 'bike' | 'transit' | 'bike_transit'
export type Importance = 0 | 1 | 2 | 3
export type Lang = 'en' | 'de'
export type Label = Record<Lang, string>

export interface DestinationType {
  destination_type: string
  label: Label
  trip_window: string
  fine_time_min: number
  /**
   * PROPOSED (F2.4, methodology §3.1): the offered labels of this type. Grocery: brands and groups
   * (narrow the grocery term, QF3). Sport and hobby: categories, each a term of its own (QF4), sent
   * as `destinations["sport:tennis"]`; such container types are never a term themselves.
   */
  labels?: DestinationLabel[]
}

/** PROPOSED (F2.4): one label of a destination type with the number of destinations. */
export interface DestinationLabel {
  label: string
  kind: 'brand' | 'group' | 'category'
  name: Label
  destinations: number
}

/**
 * GET /api/places (N42): every place of every type except the campus, one entry per place, with
 * its labels (brands, groups, sport and hobby categories) and the same details as a trip.
 */
export interface Place
  extends Pick<
    Trip,
    | 'destination_id'
    | 'destination_type'
    | 'name'
    | 'opening_hours'
    | 'website'
    | 'wheelchair'
    | 'open_in_window'
    | 'rating'
    | 'review_count'
    | 'rating_counts'
    | 'photos'
    | 'place_url'
    | 'address'
    | 'category'
    | 'business_status'
    | 'source_name'
    | 'opening_hours_source'
  > {
  labels: string[]
  point: LonLat
}

/** A teaching building (N31); `area` groups buildings (tal, morgenstelle, …). */
export interface CampusSite {
  site_id: string
  name: string
  address?: string
  area?: string
  programmes: string[]
  point: LonLat
  /** PROPOSED (N17): share of this site in the default campus mix (campus.default_mix). */
  default_share?: number
}

/** PROPOSED (N17): GET /api/programmes. */
/** An Alma programme (degree + subject); label "Informatik (Bachelor)" (N31). */
export interface Programme {
  programme: string
  label: Label
  /** as Alma writes it: Bachelor, Master, Staatsexamen, … */
  degree?: string
  /** what the shares are based on: compulsory courses, all courses, or set by hand */
  basis?: 'compulsory' | 'all' | 'override'
  sites: string[]
  shares?: number[]
}

/** The student profile as the body of POST /api/fit and POST /api/cell/{id}. */
export interface FitRequest {
  /** PROPOSED (N16/N17): optional; null or absent = default campus mix. */
  programme?: string | null
  campus_days?: Record<string, number>
  modes: Mode[]
  /**
   * Keys: a destination type, or `<type>:<category>` for a sport or hobby category (PROPOSED,
   * F2.4). Each key takes an importance and an optional fine time.
   */
  destinations: Record<string, { importance: Importance; fine_time_min?: number }>
  /** PROPOSED (F2.4): favourite supermarkets, brands and groups; empty or absent = any. */
  labels?: { grocery?: string[] }
  area_level?: 'district' | 'teilort'
}

export interface Reason {
  kind: 'strength' | 'weakness' | 'reliability'
  destination_type: string
  name: string | null
  minutes: number | null
  mode: Mode | null
  trip_window: string
  /** reliability: e.g. the last departure home ("00:47"). */
  value?: string | number
}

export interface Area {
  area_id: string
  name: string
  fit: number
  best_cell_id: string
  best_cell_fit: number
  reasons: Reason[]
}

/** cell_id → [fit, populated]; 1 = populated (N17). */
export type CellFits = Record<string, [number | null, 0 | 1]>

export interface FitResponse {
  run_id: string
  areas: Area[]
  cells: CellFits
}

export interface TransitLegs {
  access_min: number
  wait_min: number
  in_vehicle_min: number
  egress_min: number
  transfers: number
  first_stop: string | null
  first_route: string | null
  walk_only: boolean
  /** night window: last departure home (PROPOSED presentation of stop_departures). */
  last_departure?: string | null
}

export interface Trip {
  destination_type: string
  destination_id: string
  name: string | null
  mode: Mode
  trip_window: string
  /** null = not reachable; never 0 for "unknown". */
  minutes: number | null
  legs?: TransitLegs
  /** where the destination is (N29); missing for older runs */
  point?: LonLat
  /** campus sites only: share of the student's campus time, 0–1 (N29) */
  share?: number
  /** OSM tags of the destination, as tagged (N29) */
  opening_hours?: string
  website?: string
  wheelchair?: string
  /** open at the time of the trip window; missing = unknown (N29) */
  open_in_window?: boolean
  /**
   * Place details crawled from Google Maps (N40), only where the run has a crawl snapshot: the
   * POI card shows them, else they are missing.
   */
  /** rating of the place at the source, 0–5 */
  rating?: number
  /** number of reviews behind the rating */
  review_count?: number
  /** reviews with 1, 2, 3, 4 and 5 stars (N52); missing where the source did not say */
  rating_counts?: number[]
  /** photo URLs of the place, absolute or below the API base */
  photos?: string[]
  /** the page of the place at the source (credit link for photo and rating) */
  place_url?: string
  /** address of the place at the source */
  address?: string
  /** the source's name of a place OpenStreetMap has no name for (N42) */
  source_name?: string
  /** the source's main category, in German as the source writes it (N40) */
  category?: string
  /** the source's business status if it says one, e.g. "Dauerhaft geschlossen" (N40) */
  business_status?: string
  /** set when the opening hours come from the source, not from OpenStreetMap */
  opening_hours_source?: 'google_maps'
}

/** PROPOSED (N17): per destination type, what it adds to the fit. */
export interface FitPart {
  destination_type: string
  minutes: number | null
  mode: Mode | null
  score: number
  weight: number
  /** share of the fit points this type contributes, 0–1 */
  share: number
}

export interface CellDetail {
  cell_id: string
  district: string | null
  point: LonLat
  trips: Trip[]
  fit?: number | null
  reasons?: Reason[]
  /** PROPOSED (N17) */
  fit_parts?: FitPart[]
  /** PROPOSED (N17): false = address cell (no residents) */
  populated?: boolean
}

/** PROPOSED (F4.6): one current WG-Gesucht listing with the fit of its Zensus cell. */
export interface Listing {
  listing_id: string
  source_url: string
  kind: 'wg_room' | 'studio' | 'flat'
  title: string | null
  rent_total_eur: number | null
  rent_cold_eur: number | null
  deposit_eur: number | null
  size_m2: number | null
  flat_size_m2: number | null
  rooms: number | null
  household_size: number | null
  available_from: string | null
  available_to: string | null
  furnished: string | null
  features: string[] | null
  district: string | null
  postcode: string | null
  address_text: string | null
  geocode_precision: 'house' | 'street' | 'marker' | null
  cell_id: string | null
  image_urls: string[] | null
  description_excerpt: string | null
  first_seen: string
  last_seen: string
  point: LonLat | null
  /** F4.5 point routing is not built yet; the address is the cell or the ad's own marker. */
  approximate: boolean
  /** from POST /api/listings/fit */
  fit?: number | null
}

export interface AddressHit {
  label: string
  cell_id: string
  point: LonLat
}

export interface TripWindow {
  trip_window: string
  weekday: string
  time: string
  kind: 'arrive_by' | 'depart_at'
  direction: 'to' | 'back'
  reference_date: string
}

/** PROPOSED (N17): GET /api/meta. */
export interface Meta {
  run_id: string
  sources: { source: 'osm' | 'gtfs' | 'zensus'; date: string; valid_to?: string }[]
  trip_windows: TripWindow[]
  /** bounds of the routing area: [[west, south], [east, north]] */
  bounds: [LonLat, LonLat]
  modes: Mode[]
}

/** PROPOSED (N17): GET /api/personas (config/personas.yaml). */
export interface Persona {
  persona: string
  label: Label
  profile: FitRequest
}

export interface Health {
  status: string
  version: string
  build_sha: string
}

export class ApiError extends Error {
  status: number
  retryAfterS: number | null
  constructor(status: number, message: string, retryAfterS: number | null = null) {
    super(message)
    this.status = status
    this.retryAfterS = retryAfterS
  }
}

/** F4.5: one live walk or bike route from a point to a published destination. */
export interface RouteFeature {
  type: 'Feature'
  properties: { time_s: number; length_m: number; mode: 'walk' | 'bike' }
  geometry: { type: 'LineString'; coordinates: LonLat[] }
}
