import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DestinationType } from '../api/types.ts'
import { choosableKeys } from '../state/labels.ts'
import { clusterChoices } from './clusters.ts'

const label = { en: 'x', de: 'x' }
const types = [
  { destination_type: 'grocery', label },
  { destination_type: 'mensa', label },
  { destination_type: 'zoo', label },
  {
    destination_type: 'sport',
    label,
    labels: [
      { kind: 'category', label: 'tennis', name: label, destinations: 2 },
      { kind: 'category', label: 'yoga', name: label, destinations: 1 },
    ],
  },
] as unknown as DestinationType[]
const groups = [
  { id: 'study', types: ['mensa'] },
  { id: 'daily', types: ['grocery'] },
]

test('plain types go to their purpose cluster, containers to their own, the rest to more', () => {
  const clusters = clusterChoices(choosableKeys(types), types, groups)
  assert.deepEqual(
    clusters.map((c) => [c.id, c.items.map((i) => i.key)]),
    [
      ['study', ['mensa']],
      ['daily', ['grocery']],
      ['sport', ['sport:tennis', 'sport:yoga']],
      ['more', ['zoo']],
    ],
  )
})

test('a cluster without choices left is not offered', () => {
  const missing = choosableKeys(types).filter((k) => k.key !== 'mensa')
  assert.ok(!clusterChoices(missing, types, groups).some((c) => c.id === 'study'))
})
