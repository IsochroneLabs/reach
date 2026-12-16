import { useState } from 'react'

import { useI18n } from '../i18n/i18n'
import { useListings } from '../remote/listings'
import { MAX_PLACES } from '../settings'
import { listingRent } from '../state/listingPlace'
import { useStore } from '../state/store'
import { CompareToggle } from './CompareToggle'
import { FitBadge } from './FitBadge'
import { KIND_KEY } from './listingKind'

/** WGs shown before "show all" */
const PICK_VISIBLE = 6

/**
 * Check starts here: the current WGs (after the student's filter, best fit first) with a
 * toggle each; the ones ticked form the comparison below.
 */
export function ListingPicker() {
  const { t } = useI18n()
  const { state } = useStore()
  const { shown, error, retry } = useListings()
  const [all, setAll] = useState(false)
  return (
    <section className="listing-picker" aria-labelledby="pick-title" data-testid="listing-picker">
      <h3 id="pick-title">{t('compare.pick.title')}</h3>
      <p className="muted small">
        {t('compare.pick.hint', { n: MAX_PLACES })} · {t('compare.pick.count', { n: state.places.length, max: MAX_PLACES })}
      </p>
      {error && (
        <p className="note" role="alert">
          {t('listings.error')}{' '}
          <button type="button" className="btn-link small" onClick={retry}>
            {t('error.retry')}
          </button>
        </p>
      )}
      {!error && !shown && <p className="muted small">{t('listings.loading')}</p>}
      {shown && !shown.length && <p className="note">{t('compare.pick.none')}</p>}
      {shown && shown.length > 0 && (
        <>
          <ul className="plain pick-list">
            {(all ? shown : shown.slice(0, PICK_VISIBLE)).map((l) => {
              const eur = listingRent(l)
              return (
                <li key={l.listing_id} className="pick-row">
                  <span className="pick-main">
                    <span className="pick-title">{l.title ?? t('listings.untitled')}</span>
                    <span className="muted small">
                      {t(KIND_KEY[l.kind])}
                      {l.district ? ` · ${l.district}` : ''}
                      {' · '}
                      {eur != null ? t('listings.eur', { eur }) : t('listings.noRent')}
                      {l.size_m2 != null ? ` · ${t('listings.sizeValue', { size: l.size_m2 })}` : ''}
                    </span>
                  </span>
                  <FitBadge fit={l.fit ?? null} size="s" />
                  <CompareToggle listing={l} />
                </li>
              )
            })}
          </ul>
          {shown.length > PICK_VISIBLE && (
            <button type="button" className="btn-link small" onClick={() => setAll(!all)}>
              {all ? t('compare.pick.less') : t('compare.pick.more', { n: shown.length })}
            </button>
          )}
        </>
      )}
    </section>
  )
}
