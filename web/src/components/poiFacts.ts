import { useMemo } from 'react'

import type { Place, Trip } from '../api/types'
import { useI18n } from '../i18n/i18n'
import { hoursLines, ratingText, type HoursWords } from '../logic/hours'
import type { Poi } from '../remote/listings'

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', 'PH'] as const

type Facts = Pick<
  Poi,
  | 'open'
  | 'openLabel'
  | 'lines'
  | 'website'
  | 'hours'
  | 'rating'
  | 'ratingLabel'
  | 'ratingCounts'
  | 'photos'
  | 'source'
  | 'address'
  | 'hoursFromSource'
  | 'category'
  | 'businessStatus'
>

/**
 * The facts of a place for its card, worded (N29, N40): opening hours and whether it is open at
 * the trip time, access, rating with reviews, photos, address and the source's category. Trips and
 * the place pins of the map (N42) share them.
 */
export function usePoiFacts(): (x: Trip | Place) => Facts {
  const { t, lang } = useI18n()
  return useMemo(() => facts(t, lang), [t, lang])
}

function facts(t: ReturnType<typeof useI18n>['t'], lang: ReturnType<typeof useI18n>['lang']): (x: Trip | Place) => Facts {
  const words: HoursWords = {
    days: Object.fromEntries(DAYS.map((d) => [d, t(`poi.day.${d}`)])),
    closed: t('poi.closed'),
    allDay: t('poi.allDay'),
  }
  const ratingLabel = (rating: number, count?: number) =>
    count != null
      ? t('poi.rating', { rating: ratingText(rating, lang), count })
      : t('poi.ratingOnly', { rating: ratingText(rating, lang) })
  return (x) => {
    const lines: string[] = []
    if (x.wheelchair && ['yes', 'limited', 'no'].includes(x.wheelchair)) {
      lines.push(t(`poi.wheelchair.${x.wheelchair}` as 'poi.wheelchair.yes'))
    }
    return {
      open: x.open_in_window,
      openLabel: x.open_in_window != null ? t(x.open_in_window ? 'poi.openThen' : 'poi.closedThen') : undefined,
      lines,
      website: x.website,
      hours: x.opening_hours ? hoursLines(x.opening_hours, words) : undefined,
      rating: x.rating,
      ratingLabel: x.rating != null ? ratingLabel(x.rating, x.review_count) : undefined,
      ratingCounts: x.rating_counts?.length === 5 ? x.rating_counts : undefined,
      photos: x.photos,
      source: x.place_url,
      address: x.address,
      hoursFromSource: x.opening_hours_source === 'google_maps',
      category: x.category,
      businessStatus: x.business_status,
    }
  }
}
