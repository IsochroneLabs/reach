import type { Listing } from '../api/types'
import { useI18n } from '../i18n/i18n'
import { MAX_PLACES } from '../settings'
import { listingPlace } from '../state/listingPlace'
import { useStore } from '../state/store'
import { KIND_KEY } from './listingKind'
import { useToast } from './Toast'

/** Adds a WG to the Check comparison or takes it out again; at most MAX_PLACES at a time. */
export function CompareToggle({ listing, className = 'btn btn-small' }: { listing: Listing; className?: string }) {
  const { t } = useI18n()
  const { state, dispatch } = useStore()
  const toast = useToast()
  const inList = state.places.some((p) => p.listingId === listing.listing_id)
  const name = listing.title ?? t('listings.untitled')
  const toggle = () => {
    if (inList) {
      dispatch({ type: 'removeListing', listingId: listing.listing_id })
      return
    }
    if (state.places.length >= MAX_PLACES) {
      toast(t('check.max', { n: MAX_PLACES }))
      return
    }
    const place = listingPlace(listing, t(KIND_KEY[listing.kind]))
    if (place) dispatch({ type: 'addPlace', place, openCheck: false })
  }
  return (
    <button
      type="button"
      className={className}
      aria-pressed={inList}
      disabled={!listing.point && !inList}
      aria-label={t(inList ? 'compare.listing.removeLabel' : 'compare.listing.addLabel', { name })}
      onClick={toggle}
    >
      {inList ? `✓ ${t('compare.listing.in')}` : `+ ${t('compare.listing.add')}`}
    </button>
  )
}
