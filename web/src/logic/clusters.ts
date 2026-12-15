/**
 * Clusters for the "Add destination" menu (Hick's law): fewer choices at a time. Plain types are
 * grouped by purpose (settings.ts); every container type (sport, hobby) is a cluster of its own,
 * with its categories inside. Standalone, so node --test can load it.
 */
import type { DestinationType } from '../api/types'
import { isContainer, type DestinationKey } from '../state/labels.ts'

export interface Cluster {
  /** `study`, `daily`, `free`, `more`, or the container type (`sport`) */
  id: string
  /** a container type: its own label names the cluster */
  type: DestinationType | null
  items: DestinationKey[]
}

export function clusterChoices(
  missing: DestinationKey[],
  types: DestinationType[],
  groups: { id: string; types: string[] }[],
): Cluster[] {
  const out: Cluster[] = []
  const placed = new Set<string>()
  for (const g of groups) {
    const items = g.types.flatMap((tn) => missing.filter((m) => !m.category && m.type.destination_type === tn))
    items.forEach((i) => placed.add(i.key))
    if (items.length) out.push({ id: g.id, type: null, items })
  }
  for (const c of types.filter(isContainer)) {
    const items = missing.filter((m) => m.category && m.type.destination_type === c.destination_type)
    if (items.length) out.push({ id: c.destination_type, type: c, items })
  }
  const rest = missing.filter((m) => !m.category && !placed.has(m.key))
  if (rest.length) out.push({ id: 'more', type: null, items: rest })
  return out
}
