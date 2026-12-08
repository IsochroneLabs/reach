import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Listing } from '../api/types.ts'
import { activeCount, applyFilter, choices, NO_FILTER, parseFilter } from './listingFilter.ts'

function ad(id: string, over: Partial<Listing>): Listing {
  return {
    listing_id: id, source_url: '', kind: 'wg_room', title: id, rent_total_eur: 500, rent_cold_eur: null,
    deposit_eur: null, size_m2: 15, flat_size_m2: null, rooms: 3, household_size: 3, available_from: '2026-12-01',
    available_to: null, furnished: null, features: [], district: 'Altstadt', postcode: null, address_text: null,
    geocode_precision: null, cell_id: null, image_urls: null, description_excerpt: null,
    first_seen: '2026-11-27T08:00:00Z', last_seen: '2026-11-27T08:00:00Z', point: null, approximate: false,
    ...over,
  }
}

const ads = [
  ad('a', { fit: 90, rent_total_eur: 600, features: ['balcony', 'internet'] }),
  ad('b', { fit: 80, kind: 'flat', rent_total_eur: null, rent_cold_eur: 700, size_m2: 40, household_size: null }),
  ad('c', { fit: 70, rent_total_eur: 400, available_to: '2027-03-31', furnished: 'full', district: 'Südstadt' }),
  ad('d', { fit: 60, size_m2: null, household_size: 6, available_from: '2027-02-01', first_seen: '2026-11-29T08:00:00Z' }),
]
const ids = (ls: Listing[]) => ls.map((l) => l.listing_id)

test('no filter keeps everything in fit order', () => {
  assert.deepEqual(ids(applyFilter(ads, NO_FILTER)), ['a', 'b', 'c', 'd'])
  assert.equal(activeCount(NO_FILTER), 0)
})

test('rent uses the cold rent when there is no warm rent; unknown values fail', () => {
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, maxRent: 650 })), ['a', 'c', 'd'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, minSize: 15 })), ['a', 'b', 'c'])
})

test('kind, household, date, term, furnished, features and district', () => {
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, kinds: ['flat'] })), ['b'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, maxHousehold: 4 })), ['a', 'b', 'c'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, availableBy: '2027-01-01' })), ['a', 'b', 'c'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, unlimitedOnly: true })), ['a', 'b', 'd'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, furnished: 'yes' })), ['c'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, features: ['balcony', 'internet'] })), ['a'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, districts: ['Südstadt'] })), ['c'])
  assert.equal(activeCount({ ...NO_FILTER, features: ['balcony', 'internet'], maxRent: 500 }), 3)
})

test('sorting by rent, size and newest', () => {
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, sort: 'rent' })), ['c', 'd', 'a', 'b'])
  assert.deepEqual(ids(applyFilter(ads, { ...NO_FILTER, sort: 'size' })), ['b', 'a', 'c', 'd'])
  assert.equal(ids(applyFilter(ads, { ...NO_FILTER, sort: 'newest' }))[0], 'd')
})

test('choices by frequency; broken storage falls back', () => {
  assert.deepEqual(choices(ads).districts, ['Altstadt', 'Südstadt'])
  assert.deepEqual(parseFilter({ maxRent: -3, kinds: ['wg_room', 'castle'], sort: 'x', availableBy: 'soon' }), {
    ...NO_FILTER,
    kinds: ['wg_room'],
  })
  assert.deepEqual(parseFilter(null), NO_FILTER)
})
