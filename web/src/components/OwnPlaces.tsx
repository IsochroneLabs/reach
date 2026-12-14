import { useI18n } from '../i18n/i18n'
import type { OwnTrip } from '../remote/ownTrips'
import { addOwnPlace, MAX_OWN, removeOwnPlace, useOwnPlaces } from '../state/ownPlaces'
import { AddressSearch } from './AddressSearch'
import { useToast } from './Toast'

/**
 * Profile: the student's own destinations (notes N49), any address found by the address search.
 * Times to them are shown for each WG and place; they do not enter the fit.
 */
export function OwnPlacesEditor() {
  const { t } = useI18n()
  const toast = useToast()
  const own = useOwnPlaces()
  return (
    <section className="own-places" aria-labelledby="own-places-title" data-testid="own-places">
      <h3 id="own-places-title" className="own-title">
        {t('own.title')}
      </h3>
      <p className="muted small">{t('own.hint')}</p>
      {own.length < MAX_OWN ? (
        <AddressSearch
          label={t('own.search')}
          placeholder={t('own.placeholder')}
          onPick={(hit) => {
            // the street and number name the place; the full label stays the address
            const name = hit.label.split(',')[0]
            if (addOwnPlace(name, hit.point)) toast(t('own.added', { name }))
          }}
        />
      ) : (
        <p className="muted small">{t('own.max', { n: MAX_OWN })}</p>
      )}
      {own.length > 0 && (
        <ul className="plain own-list">
          {own.map((p) => (
            <li key={p.id}>
              <span>{p.name}</span>
              <button
                type="button"
                className="btn-link small"
                aria-label={t('own.remove', { name: p.name })}
                onClick={() => removeOwnPlace(p.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Rows "to <own destination>: x min on foot · y min by bike" (time only, not in the fit). */
export function OwnTrips({ trips, children }: { trips: OwnTrip[]; children?: (t: OwnTrip) => React.ReactNode }) {
  const { t, duration } = useI18n()
  if (!trips.length) return null
  return (
    <div className="trips own-trips" data-testid="own-trips">
      <h4 className="trips-title">{t('own.trips')}</h4>
      <table className="listing-trips">
        <tbody>
          {trips.map((tr) => (
            <OwnRow key={tr.place.id} trip={tr} walk={tr.walk} bike={tr.bike} duration={duration} t={t}>
              {children?.(tr)}
            </OwnRow>
          ))}
        </tbody>
      </table>
      <p className="muted small">{t('own.notInFit')}</p>
    </div>
  )
}

function OwnRow({
  trip,
  walk,
  bike,
  duration,
  t,
  children,
}: {
  trip: OwnTrip
  walk: number | null
  bike: number | null
  duration: (m: number) => string
  t: ReturnType<typeof useI18n>['t']
  children?: React.ReactNode
}) {
  return (
    <>
      <tr>
        <th scope="row">{trip.place.name}</th>
        <td className="num">{walk != null ? duration(walk) : '–'}</td>
        <td className="muted small">{t('mode.walk.by')}</td>
      </tr>
      <tr>
        <th scope="row" className="muted small" aria-label={trip.place.name} />
        <td className="num">{bike != null ? duration(bike) : '–'}</td>
        <td className="muted small">{t('mode.bike.by')}</td>
      </tr>
      {children}
    </>
  )
}
