import type { Listing } from '../api/types'
import { useI18n } from '../i18n/i18n'
import { useFeatureName } from '../i18n/features'
import { activeCount, choices, NO_FILTER, type ListingFilter, type ListingSort } from '../logic/listingFilter'
import { setWgFilter, useWgFilter } from '../state/wgFilter'

const KINDS: Listing['kind'][] = ['wg_room', 'studio', 'flat']
const SORTS: ListingSort[] = ['fit', 'rent', 'size', 'newest']

function NumberField({
  label,
  value,
  onChange,
  step = 1,
}: {
  label: string
  value: number | null
  onChange: (v: number | null) => void
  step?: number
}) {
  return (
    <label className="filter-field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        step={step}
        value={value ?? ''}
        onChange={(e) => {
          const v = e.target.value === '' ? null : Number(e.target.value)
          onChange(v != null && Number.isFinite(v) && v >= 0 ? v : null)
        }}
      />
    </label>
  )
}

/**
 * Filter and sort the WG-Gesucht ads like on WG-Gesucht (N34): kind, rent, size, rooms, flat-share
 * size, move-in date, term, furniture, features and district. The same filter thins out the map.
 */
export function ListingFilters({ data }: { data: Listing[] }) {
  const { t } = useI18n()
  const f = useWgFilter()
  const featureName = useFeatureName()
  const { features, districts } = choices(data)
  const set = (patch: Partial<ListingFilter>) => setWgFilter((x) => ({ ...x, ...patch }))
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const n = activeCount(f)
  const kindKey = { wg_room: 'listings.kind.wg_room', studio: 'listings.kind.studio', flat: 'listings.kind.flat' } as const

  return (
    <div className="listing-filters">
      <label className="filter-sort">
        <span className="visually-hidden">{t('listings.sort')}</span>
        <select value={f.sort} onChange={(e) => set({ sort: e.target.value as ListingSort })} aria-label={t('listings.sort')}>
          {SORTS.map((s) => (
            <option key={s} value={s}>
              {t(`listings.sort.${s}`)}
            </option>
          ))}
        </select>
      </label>
      <details className="filter-box" data-testid="listing-filters">
        <summary>{n ? t('listings.filterActive', { n }) : t('listings.filter')}</summary>
        <fieldset className="filter-chips">
          <legend>{t('listings.kinds')}</legend>
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              className="chip"
              aria-pressed={f.kinds.includes(k)}
              onClick={() => set({ kinds: toggle(f.kinds, k) })}
            >
              {t(kindKey[k])}
            </button>
          ))}
        </fieldset>
        <div className="filter-grid">
          <NumberField label={t('listings.maxRent')} value={f.maxRent} step={10} onChange={(v) => set({ maxRent: v })} />
          <NumberField label={t('listings.minSize')} value={f.minSize} onChange={(v) => set({ minSize: v })} />
          <NumberField label={t('listings.minRooms')} value={f.minRooms} onChange={(v) => set({ minRooms: v })} />
          <NumberField
            label={t('listings.maxHousehold')}
            value={f.maxHousehold}
            onChange={(v) => set({ maxHousehold: v })}
          />
          <label className="filter-field">
            <span>{t('listings.availableBy')}</span>
            <input
              type="date"
              value={f.availableBy ?? ''}
              onChange={(e) => set({ availableBy: e.target.value || null })}
            />
          </label>
          <label className="filter-field">
            <span>{t('listings.furnished')}</span>
            <select
              value={f.furnished}
              onChange={(e) => set({ furnished: e.target.value as ListingFilter['furnished'] })}
            >
              <option value="any">{t('listings.furnished.any')}</option>
              <option value="yes">{t('listings.furnished.yes')}</option>
              <option value="no">{t('listings.furnished.no')}</option>
            </select>
          </label>
        </div>
        <label className="filter-check">
          <input type="checkbox" checked={f.unlimitedOnly} onChange={(e) => set({ unlimitedOnly: e.target.checked })} />
          {t('listings.unlimitedOnly')}
        </label>
        {features.length > 0 && (
          <fieldset className="filter-chips">
            <legend>{t('listings.features')}</legend>
            {features.map((k) => (
              <button
                key={k}
                type="button"
                className="chip"
                aria-pressed={f.features.includes(k)}
                onClick={() => set({ features: toggle(f.features, k) })}
              >
                {featureName(k)}
              </button>
            ))}
          </fieldset>
        )}
        {districts.length > 1 && (
          <fieldset className="filter-chips">
            <legend>{t('listings.districts')}</legend>
            {districts.map((d) => (
              <button
                key={d}
                type="button"
                className="chip"
                aria-pressed={f.districts.includes(d)}
                onClick={() => set({ districts: toggle(f.districts, d) })}
              >
                {d}
              </button>
            ))}
          </fieldset>
        )}
        {n > 0 && (
          <button type="button" className="btn-link small" onClick={() => setWgFilter({ ...NO_FILTER, sort: f.sort })}>
            {t('listings.reset')}
          </button>
        )}
      </details>
    </div>
  )
}
