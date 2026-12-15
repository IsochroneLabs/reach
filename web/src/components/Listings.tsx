import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

import { getApi } from '../api/client'
import type { CellDetail, Listing, Trip } from '../api/types'
import { cellIdAt } from '../geo/laea'
import { useFeatureName } from '../i18n/features'
import { useI18n } from '../i18n/i18n'
import { useDestName, useRefs } from '../remote/refs'
import { useListings, type RouteLine } from '../remote/listings'
import { ratingText } from '../logic/hours'
import { routeProfile, type Profile } from '../map/elevation'
import { alternatives, chooseTrips } from '../logic/trips'
import { normalise } from '../state/profile'
import { avoidPlace, restorePlace, useAvoided } from '../state/avoid'
import { useStore } from '../state/store'
import { FitBadge } from './FitBadge'
import { ListingFilters } from './ListingFilters'
import { Collapse } from '../ui/Collapse'
import { pulse } from '../ui/motion'
import { useFlip } from '../ui/useFlip'
import { useToast } from './Toast'
import { OwnTrips } from './OwnPlaces'
import { useOwnTrips } from '../remote/ownTrips'
import { usePoiFacts } from './poiFacts'

const KIND_KEY = {
  wg_room: 'listings.kind.wg_room',
  studio: 'listings.kind.studio',
  flat: 'listings.kind.flat',
} as const

function Kind({ kind }: { kind: Listing['kind'] }) {
  const { t } = useI18n()
  return <>{t(KIND_KEY[kind])}</>
}

/** Photo from its original URL (data contract: linked, never copied); grey ground if it fails. */
function Photo({ listing, big }: { listing: Listing; big?: boolean }) {
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const src = listing.image_urls?.[0]
  if (!src || failed) return <span className={`listing-photo${big ? ' big' : ''} empty`} aria-hidden="true" />
  return (
    <img
      className={`listing-photo${big ? ' big' : ''}${loaded ? '' : ' is-loading'}`}
      onLoad={() => setLoaded(true)}
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  )
}

/** Rows in the trips table and labelled places on the map (N29). */
const MAX_TRIPS = 6
/** campus buildings shown on a WG (largest shares first): the other destinations keep their rows */
const MAX_CAMPUS_TRIPS = 3

/** "Supermarket: Rewe", "Campus: Morgenstelle"; the type alone when the place has no name. */
function tripLabel(typeName: string, tr: Trip): string {
  const name = tr.name ?? tr.source_name
  return name ? `${typeName}: ${name}` : typeName
}

/** Open or closed at the trip window from the OSM opening hours; nothing when unknown. */
function OpenNote({ trip }: { trip: Trip }) {
  const { t } = useI18n()
  if (trip.open_in_window == null) return null
  return (
    <span className={`open-note ${trip.open_in_window ? 'is-open' : 'is-closed'}`} title={trip.opening_hours}>
      {' '}
      · {t(trip.open_in_window ? 'trips.openThen' : 'trips.closedThen')}
    </span>
  )
}

function rent(listing: Listing): number | null {
  return listing.rent_total_eur ?? listing.rent_cold_eur
}

function Card({ listing }: { listing: Listing }) {
  const { t } = useI18n()
  const { select, selected } = useListings()
  const eur = rent(listing)
  const open = selected?.listing_id === listing.listing_id
  return (
    <button
      type="button"
      className="listing-card"
      aria-expanded={open}
      onClick={() => select(open ? null : listing.listing_id)}
    >
      <Photo listing={listing} />
      <span className="listing-body">
        <span className="listing-kind">
          <Kind kind={listing.kind} />
          {listing.district ? <> · {listing.district}</> : null}
        </span>
        <span className="listing-title">{listing.title ?? t('listings.untitled')}</span>
        <span className="listing-meta">
          <span className="num">{eur != null ? t('listings.eur', { eur }) : t('listings.noRent')}</span>
          {listing.size_m2 != null && <> · <span className="num">{t('listings.sizeValue', { size: listing.size_m2 })}</span></>}
          {listing.rooms != null && <> · {t('listings.roomsValue', { n: listing.rooms })}</>}
        </span>
        <span className="listing-foot">
          <FitBadge fit={listing.fit ?? null} size="s" />
        </span>
      </span>
    </button>
  )
}

/** One profile key's trip and the other places of that type the student can pick (N34). */
interface TripRow {
  key: string
  trip: Trip
  /** other places of the same type, fastest first, without avoided ones; empty for the campus */
  options: Trip[]
}

/** The fastest trip per destination type in the student's modes, or the student's pick (N34). */
function useListingPlace(
  listing: Listing,
  prefer: Record<string, string>,
): { rows: TripRow[]; detail: CellDetail | null; failed: boolean } {
  const refs = useRefs()
  const { state } = useStore()
  const avoided = useAvoided()
  const [answer, setAnswer] = useState<{ key: string; detail: CellDetail | null; failed?: boolean } | null>(null)
  const profileKey = JSON.stringify(state.profile)
  const key = `${listing.listing_id}|${profileKey}`

  useEffect(() => {
    if (refs.kind !== 'ok' || (!listing.point && !listing.cell_id)) return
    const ctrl = new AbortController()
    const body = normalise(state.profile, refs.refs.types)
    ;(async () => {
      const api = await getApi()
      try {
        const detail = listing.point
          ? await api.place(listing.point, body, ctrl.signal)
          : await api.cell(listing.cell_id!, body, ctrl.signal)
        if (!ctrl.signal.aborted) setAnswer({ key, detail })
      } catch {
        // the point route may fail (engine down, outside the area): fall back to the cell times
        if (listing.point && listing.cell_id && !ctrl.signal.aborted) {
          try {
            const detail = await api.cell(listing.cell_id, body, ctrl.signal)
            if (!ctrl.signal.aborted) setAnswer({ key, detail })
            return
          } catch {
            /* fall through */
          }
        }
        if (!ctrl.signal.aborted) setAnswer({ key, detail: null, failed: true })
      }
    })()
    return () => ctrl.abort()
    // the profile is re-read when it changes; the listing and profile form the key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refs.kind])

  const detail = answer?.key === key ? answer.detail : null
  const failed = answer?.key === key && !!answer.failed
  const avoid = useMemo(() => new Set(avoided.map((a) => a.destination_id)), [avoided])

  const keys = Object.entries(state.profile.destinations)
    .filter(([, v]) => v.importance > 0)
    .sort((a, b) => b[1].importance - a[1].importance)
    .map(([k]) => k)
  const trips = detail?.trips ?? []
  const chosen = chooseTrips(trips, state.profile.modes, keys, { avoid, prefer })
  // since the campus is a mix of single buildings (N31) it would fill every row on its own
  const campus = chosen.filter((c) => c.key === 'campus_site').slice(0, MAX_CAMPUS_TRIPS)
  const rest = chosen.filter((c) => c.key !== 'campus_site').slice(0, MAX_TRIPS)
  const rows = chosen
    .filter((c) => campus.includes(c) || rest.includes(c))
    .map((c) => ({ key: c.key, trip: c.trip, options: alternatives(trips, state.profile.modes, c.key, avoid) }))
  return { rows, detail, failed }
}

/** "Rewe · 4 min by bike · ★ 4,2" for a place to choose from. */
function useOptionText(): (tr: Trip) => string {
  const { t, duration, lang } = useI18n()
  return (tr) =>
    [
      tr.name ?? tr.source_name ?? '–',
      tr.minutes != null ? `${duration(tr.minutes)} ${t(`mode.${tr.mode}.by`)}` : null,
      tr.rating != null ? `★ ${ratingText(tr.rating, lang)}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
}

function Trips({
  listing,
  rows,
  detail,
  failed,
  onChoose,
  onAvoid,
}: {
  listing: Listing
  rows: TripRow[]
  detail: CellDetail | null
  failed: boolean
  onChoose: (key: string, destinationId: string) => void
  onAvoid: (key: string, trip: Trip) => void
}) {
  const { t, duration } = useI18n()
  const name = useDestName()
  const optionText = useOptionText()
  const [open, setOpen] = useState<string | null>(null)
  const { routes } = useListings()
  if (failed) return <p className="muted small">{t('listings.noTrips')}</p>
  if (!listing.point && !listing.cell_id) return <p className="muted small">{t('listings.noTrips')}</p>
  if (!detail) return <p className="muted small">{t('listings.tripsLoading')}</p>
  if (!rows.length) return <p className="muted small">{t('listings.noTrips')}</p>
  return (
    <div className="trips">
      <h4 className="trips-title">{t('trips.title')}</h4>
      <table className="listing-trips">
        <tbody>
          {rows.map(({ key, trip: tr, options }) => {
            const rowKey = `${key}|${tr.destination_id}`
            const choosable = options.length > 1
            return (
              <Fragment key={rowKey}>
                <tr>
                  <th scope="row">
                    {tripLabel(name(key), tr)}
                    {tr.share != null && <span className="muted small"> · {Math.round(tr.share * 100)} %</span>}
                    <OpenNote trip={tr} />
                    {key !== 'campus_site' && (
                      <button
                        type="button"
                        className="btn-link small trip-change"
                        aria-expanded={open === rowKey}
                        aria-label={t('trips.changeLabel', { name: name(key) })}
                        onClick={() => setOpen(open === rowKey ? null : rowKey)}
                      >
                        {t('trips.change')}
                      </button>
                    )}
                  </th>
                  <td className="num">{tr.minutes != null ? duration(tr.minutes) : '–'}</td>
                  <td className="muted small">{tr.mode ? t(`mode.${tr.mode}.by`) : ''}</td>
                </tr>
                {routes
                  .filter((r) => r.key === `${tr.destination_type}:${tr.destination_id}`)
                  .map((r) => (
                    <tr key={r.key} className="trip-profile">
                      <td colSpan={3}>
                        <RouteProfile line={r} />
                      </td>
                    </tr>
                  ))}
                {open === rowKey && (
                  <tr className="trip-options">
                    <td colSpan={3}>
                      {choosable && (
                        <ul className="plain" aria-label={t('trips.changeLabel', { name: name(key) })}>
                          {options.map((o) => (
                            <li key={o.destination_id}>
                              <button
                                type="button"
                                className="trip-option"
                                aria-pressed={o.destination_id === tr.destination_id}
                                onClick={() => onChoose(key, o.destination_id)}
                              >
                                {optionText(o)}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      <button type="button" className="btn-link small" onClick={() => onAvoid(key, tr)}>
                        {t('poi.avoid')}
                      </button>
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Elevation profile of a live walk or bike route (N47): a small line of the heights along the
 * way, the climb, the descent and the steepest stretch, from our own terrain tiles.
 */
function RouteProfile({ line }: { line: RouteLine }) {
  const { t } = useI18n()
  const [profile, setProfile] = useState<Profile | null>(null)
  useEffect(() => {
    let live = true
    const start = line.coordinates[0]?.join(',') ?? ''
    routeProfile(`${line.key}@${start}@${line.coordinates.length}`, line.coordinates).then((p) => {
      if (live) setProfile(p)
    })
    return () => {
      live = false
    }
  }, [line])
  if (!profile || profile.length < 50) return null
  const { d, h, length } = profile
  const lo = Math.min(...h)
  const span = Math.max(Math.max(...h) - lo, 20)
  const W = 300
  const H = 36
  const pts = d.map((x, i) => `${((x / length) * W).toFixed(1)},${(H - 2 - ((h[i] - lo) / span) * (H - 6)).toFixed(1)}`)
  const values = {
    up: Math.round(profile.up),
    down: Math.round(profile.down),
    grade: Math.round(profile.maxGrade),
    km: (length / 1000).toFixed(1),
  }
  return (
    <figure className="plain" data-testid="route-profile" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('trips.profile.label', values)}>
        <polygon points={`0,${H} ${pts.join(' ')} ${W},${H}`} fill="var(--wash)" />
        <polyline points={pts.join(' ')} fill="none" stroke="var(--ink)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      </svg>
      <p aria-hidden="true">{t('trips.profile', values)}</p>
    </figure>
  )
}

/** Every photo of the ad, one at a time with previous/next (linked from WG-Gesucht, never copied). */
function Gallery({ listing }: { listing: Listing }) {
  const { t } = useI18n()
  const urls = listing.image_urls ?? []
  const [i, setI] = useState(0)
  const [failed, setFailed] = useState<Set<number>>(new Set())
  if (!urls.length) return <Photo listing={listing} big />
  const n = urls.length
  return (
    <figure className="listing-gallery">
      {failed.has(i) ? (
        <span className="listing-photo big empty" aria-hidden="true" />
      ) : (
        <img
          className="listing-photo big"
          src={urls[i]}
          alt={t('listings.photo', { i: i + 1, n })}
          referrerPolicy="no-referrer"
          onError={() => setFailed((f) => new Set(f).add(i))}
        />
      )}
      {n > 1 && (
        <figcaption className="gallery-nav">
          <button type="button" className="btn-link" aria-label="‹" onClick={() => setI((i - 1 + n) % n)}>
            ‹
          </button>
          <span className="num small">
            {i + 1} / {n}
          </span>
          <button type="button" className="btn-link" aria-label="›" onClick={() => setI((i + 1) % n)}>
            ›
          </button>
        </figcaption>
      )}
    </figure>
  )
}

function Detail({ listing }: { listing: Listing }) {
  const { t, duration, date } = useI18n()
  const { select, setRoutes, setPois } = useListings()
  const destName = useDestName()
  const featureName = useFeatureName()
  const toast = useToast()
  const optionText = useOptionText()
  const [prefer, setPrefer] = useState<Record<string, string>>({})
  const poiFacts = usePoiFacts()
  const { dispatch } = useStore()
  const { rows, detail, failed } = useListingPlace(listing, prefer)
  const fit = detail?.fit ?? listing.fit ?? null
  const choose = (key: string, id: string) => setPrefer((p) => ({ ...p, [key]: id }))
  const avoid = (key: string, tr: Trip) => {
    avoidPlace({ destination_id: tr.destination_id, key, name: tr.name ?? null })
    const label = tripLabel(destName(key), tr)
    toast(t('avoid.done', { name: label }), { label: t('profile.undo'), run: () => restorePlace(tr.destination_id) })
  }
  // own destinations (N49): live times and routes from the WG; their lines join the trips' lines
  const own = useOwnTrips(listing.point)
  const [tripLines, setTripLines] = useState<RouteLine[]>([])
  useEffect(() => {
    setRoutes([...tripLines, ...own.lines])
  }, [tripLines, own.lines, setRoutes])
  useEffect(() => () => setRoutes([]), [setRoutes])
  // the chosen places, in order: a new pick or an avoided place redraws the labels and routes
  const shownKey = rows.map((r) => `${r.key}:${r.trip.destination_id}:${r.trip.mode}`).join('|')

  // label the destinations of the shown trips and draw the walk/bike routes to them (F4.5, N29):
  // the student's own campus sites, never the nearest site of another programme
  useEffect(() => {
    if (!detail || !listing.point) return
    setPois(
      rows
        .filter(({ trip: tr }) => tr.point)
        .map(({ key, trip: tr, options }) => {
          const f = poiFacts(tr)
          return {
          ...f,
          // one marker per profile key (several for the campus): a new pick keeps the card open
          key: key === 'campus_site' ? `${key}|${tr.destination_id}` : key,
          point: tr.point!,
          name: tripLabel(destName(key), tr),
          detail: `${tr.minutes != null ? duration(tr.minutes) : '–'} ${t(`mode.${tr.mode}.by`)}`,
          campus: key === 'campus_site',
          icon: tr.destination_type,
          destinationId: tr.destination_id,
          lines: tr.share != null ? [t('poi.share', { pct: Math.round(tr.share * 100) }), ...f.lines] : f.lines,
          choices:
            key === 'campus_site'
              ? undefined
              : options.map((o) => ({
                  id: o.destination_id,
                  label: optionText(o),
                  current: o.destination_id === tr.destination_id,
                })),
          onChoose: key === 'campus_site' ? undefined : (id: string) => choose(key, id),
          onAvoid: key === 'campus_site' ? undefined : () => avoid(key, tr),
          }
        }),
    )
    const wanted = rows.map(({ trip }) => trip).filter((tr) => tr.mode === 'walk' || tr.mode === 'bike')
    let cancelled = false
    ;(async () => {
      const api = await getApi()
      const lines = (
        await Promise.all(
          wanted.map(async (tr) => {
            try {
              const feature = await api.route(listing.point!, tr.destination_id, tr.mode as 'walk' | 'bike')
              return {
                key: `${tr.destination_type}:${tr.destination_id}`,
                coordinates: feature.geometry.coordinates,
                mode: tr.mode as RouteLine['mode'],
              }
            } catch {
              return null
            }
          }),
        )
      ).filter((x): x is RouteLine => x !== null)
      if (!cancelled) setTripLines(lines)
    })()
    return () => {
      cancelled = true
      setTripLines([])
      setPois([])
    }
    // detail changes with the profile; shownKey with a pick or an avoided place
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, listing.point, setRoutes, shownKey])
  const check = () => {
    if (!listing.point) return
    dispatch({
      type: 'addPlace',
      place: {
        point: listing.point,
        cellId: listing.cell_id ?? cellIdAt(listing.point),
        label: listing.title ?? listing.district ?? t(KIND_KEY[listing.kind]),
      },
    })
  }
  const warm = listing.rent_total_eur
  const cold = listing.rent_cold_eur
  const facts: [string, ReactNode][] = [
    [t('listings.rentWarm'), warm != null ? t('listings.eur', { eur: warm }) : null],
    [t('listings.rentCold'), cold != null ? t('listings.eur', { eur: cold }) : null],
    [t('listings.deposit'), listing.deposit_eur != null ? t('listings.eur', { eur: listing.deposit_eur }) : null],
    [t('listings.size'), listing.size_m2 != null ? t('listings.sizeValue', { size: listing.size_m2 }) : null],
    [
      t('listings.flatSize'),
      listing.flat_size_m2 != null && listing.flat_size_m2 !== listing.size_m2
        ? t('listings.sizeValue', { size: listing.flat_size_m2 })
        : null,
    ],
    [t('listings.rooms'), listing.rooms ?? null],
    [
      t('listings.household'),
      listing.household_size != null ? t('listings.householdValue', { n: listing.household_size }) : null,
    ],
    [t('listings.available'), listing.available_from ? date(listing.available_from) : t('listings.availableNow')],
    [t('listings.availableTo'), listing.available_to ? date(listing.available_to) : t('listings.unlimited')],
    [
      t('listings.furnished'),
      listing.furnished && ['full', 'partly', 'none'].includes(listing.furnished)
        ? t(`listings.furnished.${listing.furnished}` as 'listings.furnished.full')
        : null,
    ],
    [
      t('listings.address'),
      listing.address_text || listing.postcode
        ? [listing.address_text, listing.postcode].filter(Boolean).join(', ')
        : null,
    ],
  ]
  return (
    <article className="listing-detail" data-testid="listing-detail" aria-labelledby={`wg-${listing.listing_id}`}>
      <button type="button" className="btn-link small" onClick={() => select(null)}>
        ← {t('listings.back')}
      </button>
      <h3 className="listing-detail-title" id={`wg-${listing.listing_id}`}>
        {listing.title ?? t('listings.untitled')}
      </h3>
      <p className="listing-kind">
        <Kind kind={listing.kind} />
        {listing.district ? <> · {listing.district}</> : null}
        {listing.geocode_precision && listing.geocode_precision !== 'house' ? <> · {t('listings.approx')}</> : null}
      </p>
      <Gallery listing={listing} />
      <div className="listing-figure">
        <FitBadge fit={fit} />
      </div>
      <dl className="listing-params">
        {facts
          .filter(([, v]) => v != null && v !== '')
          .map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd className="num">{v}</dd>
            </Fragment>
          ))}
      </dl>
      {listing.features?.length ? (
        <ul className="plain listing-features" aria-label={t('listings.features')}>
          {listing.features.map((f) => (
            <li key={f}>{featureName(f)}</li>
          ))}
        </ul>
      ) : null}
      <Trips
        listing={listing}
        rows={rows}
        detail={detail}
        failed={failed}
        onChoose={choose}
        onAvoid={avoid}
      />
      <OwnTrips trips={own.trips}>
        {(tr) => {
          const line = own.lines.find((l) => l.key === `own:${tr.place.id}:bike`)
          return line ? (
            <tr className="trip-profile">
              <td colSpan={3}>
                <RouteProfile line={line} />
              </td>
            </tr>
          ) : null
        }}
      </OwnTrips>
      {listing.description_excerpt ? (
        <>
          <h4 className="trips-title">{t('listings.description')}</h4>
          <p className="small listing-description">{listing.description_excerpt}</p>
        </>
      ) : null}
      <div className="listing-actions">
        <a className="btn btn-small" href={listing.source_url} target="_blank" rel="noopener noreferrer">
          {t('listings.open')} ↗
        </a>
        <button type="button" className="btn-link small" onClick={check} disabled={!listing.point}>
          {t('listings.check')}
        </button>
      </div>
      <p className="muted small">
        {t('listings.firstSeen', { date: date(listing.first_seen.slice(0, 10)) })} ·{' '}
        {t('listings.source', { date: date(listing.last_seen.slice(0, 10)) })}
      </p>
    </article>
  )
}

/**
 * Find: the WG-Gesucht ads, filtered and sorted by the student (N34). An opened WG shows all its
 * details on top, the other ads follow below. The first one opens once the list is on screen: the
 * app starts on the map alone (N33), so a folded results column opens nothing by itself.
 */
export function Listings() {
  const box = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el) return
    // a folded column is display: none, so the list has no size until it is unfolded
    const obs = new ResizeObserver(([e]) => setVisible(e.contentRect.width > 0))
    obs.observe(el)
    return () => obs.disconnect()
  }, [])
  return (
    <div ref={box} className="listings-box">
      <ListingList visible={visible} top={box} />
    </div>
  )
}

function ListingList({ visible, top }: { visible: boolean; top: RefObject<HTMLDivElement | null> }) {
  const { t } = useI18n()
  const { data, shown, updating, error, selected, select, retry } = useListings()
  const [all, setAll] = useState(false)
  // a click on a placeholder: that slot opens as soon as the data is there (instead of the first)
  const [wish, setWish] = useState<number | null>(null)
  const auto = useRef(false)
  const grid = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (auto.current || !shown?.length || !visible) return
    auto.current = true
    if (!selected) select((shown[wish ?? 0] ?? shown[0]).listing_id)
  }, [shown, select, selected, visible, wish])

  // an opened WG (from the list or the map) shows its details at the top of the column
  const selectedId = selected?.listing_id ?? null
  useEffect(() => {
    const el = top.current?.querySelector<HTMLElement>('.listing.open')
    if (!selectedId || !el) return
    // scroll only the column (or sheet) itself: scrollIntoView would move the whole page too
    let box = el.parentElement
    while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    if (!box) return
    const offset = el.getBoundingClientRect().top - box.getBoundingClientRect().top
    box.scrollTo({ top: box.scrollTop + offset - 8, behavior: 'smooth' })
  }, [selectedId, top])

  // the open WG stays in the list even when the filter no longer lets it pass, and in the short
  // list; it opens where its card is (the card folds away while the details unfold)
  const base = shown ?? []
  const withOpen = selected && !base.some((l) => l.listing_id === selectedId) ? [selected, ...base] : base
  const list = all ? withOpen : withOpen.filter((l, i) => i < 6 || l.listing_id === selectedId)
  useFlip(grid, `${selectedId}|${list.map((l) => l.listing_id).join(',')}`)

  if (error) {
    return (
      <p className="note" role="alert">
        {t('listings.error')}{' '}
        <button type="button" className="btn-link small" onClick={retry}>
          {t('error.retry')}
        </button>
      </p>
    )
  }
  if (!data || !shown) {
    return (
      <ol className="plain listings-skeleton" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <li key={i} className="skeleton-item">
            <button
              type="button"
              className="skeleton-card"
              aria-pressed={wish === i}
              aria-label={t('listings.wish')}
              onClick={(e) => {
                pulse(e.currentTarget, 1.03)
                setWish(wish === i ? null : i)
              }}
            >
              <span className="skeleton-block skeleton-photo" />
              <span className="skeleton-block skeleton-line" />
              <span className="skeleton-block skeleton-line is-short" />
            </button>
          </li>
        ))}
        <li className="visually-hidden">{t('listings.loading')}</li>
      </ol>
    )
  }
  if (!data.length) return <p className="note">{t('listings.none')}</p>
  return (
    <>
      <ListingFilters data={data} />
      <p className="muted small listing-count" aria-live="polite">
        {t('listings.count', { n: shown.length, total: data.length })}
      </p>
      {!shown.length && <p className="note">{t('listings.noMatch')}</p>}
      <ul ref={grid} className={`plain listings${updating ? ' dim' : ''}`}>
        {list.map((l) => {
          const open = l.listing_id === selectedId
          return (
            <li key={l.listing_id} data-flip={l.listing_id} className={`listing${open ? ' open' : ''}`}>
              <Collapse open={!open}>
                <Card listing={l} />
              </Collapse>
              {open && selected && (
                <Collapse open appear>
                  <Detail key={selected.listing_id} listing={selected} />
                </Collapse>
              )}
            </li>
          )
        })}
      </ul>
      {withOpen.length > 6 && (
        <button type="button" className="btn-link small listings-more" onClick={() => setAll(!all)}>
          {all ? t('listings.showLess') : t('listings.showAll', { n: withOpen.length })}
        </button>
      )}
    </>
  )
}
