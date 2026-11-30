import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hoursLines, ratingText } from './hours.ts'

const de = {
  days: { Mo: 'Mo', Tu: 'Di', We: 'Mi', Th: 'Do', Fr: 'Fr', Sa: 'Sa', Su: 'So', PH: 'Feiertag' },
  closed: 'geschlossen',
  allDay: 'rund um die Uhr',
}

test('one line per rule, days and "off" in the language', () => {
  assert.deepEqual(hoursLines('Mo-Sa 07:00-22:00; Su,PH off', de), [
    'Mo–Sa 07:00–22:00',
    'So, Feiertag geschlossen',
  ])
})

test('24/7 and empty rules', () => {
  assert.deepEqual(hoursLines('24/7', de), ['rund um die Uhr'])
  assert.deepEqual(hoursLines('Tu-Fr 10:00-12:00,14:00-18:00;', de), ['Di–Fr 10:00–12:00, 14:00–18:00'])
})

test('rating with one decimal in the locale', () => {
  assert.equal(ratingText(4.25, 'de'), '4,3')
  assert.equal(ratingText(4, 'en'), '4.0')
})
