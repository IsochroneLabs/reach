import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'

import type { Importance, Mode } from '../api/types'
import { useDestName, useRefs, type Refs } from '../remote/refs'
import { en, type TextKey } from '../i18n/en'
import { useI18n } from '../i18n/i18n'
import { clusterChoices, type Cluster } from '../logic/clusters'
import { choosableKeys, groceryLabels, resolveKey, type DestinationKey } from '../state/labels'
import { defaultProfile, normalise, type StudentProfile } from '../state/profile'
import { restorePlace, useAvoided } from '../state/avoid'
import { DESTINATION_CLUSTERS, UNDO_MS } from '../settings'
import { useStore } from '../state/store'
import { Collapse } from '../ui/Collapse'
import { pulse, tokenMs } from '../ui/motion'
import { useFlip } from '../ui/useFlip'
import { TripWindowText } from './Minutes'
import { ProgrammePicker } from './ProgrammePicker'
import { useToast } from './Toast'
import { OwnPlacesEditor } from './OwnPlaces'

const IMPORTANCE: Importance[] = [0, 1, 2, 3]
const FINE_MIN = 5
const FINE_MAX = 60

/** Names of the campus areas of the default mix, e.g. "Tal and Morgenstelle" (N31). */
function useCampusMix(refs: Refs | null): string {
  const { lang, t } = useI18n()
  if (!refs) return ''
  const areas = [...new Set(refs.sites.filter((s) => (s.default_share ?? 0) > 0).map((s) => s.area ?? s.site_id))]
  const names = areas.map((a) => {
    const key = `area.${a}`
    return key in en ? t(key as TextKey) : a.charAt(0).toUpperCase() + a.slice(1).replace(/_/g, ' ')
  })
  const and = lang === 'de' ? ' und ' : ' and '
  return names.length > 1 ? `${names.slice(0, -1).join(', ')}${and}${names[names.length - 1]}` : (names[0] ?? '')
}

/** The highlighted programme hint (panel top on desktop, above the sheet tabs on phones). */
export function ProgrammeHint({ compact, onOpen }: { compact?: boolean; onOpen?: () => void }) {
  const { t } = useI18n()
  const { state } = useStore()
  if (state.profile.programme) return null
  if (compact) {
    return (
      <button type="button" className="hint hint-compact" onClick={onOpen} data-testid="programme-hint">
        <span aria-hidden="true">!</span> {t('profile.programme.hint')}
      </button>
    )
  }
  return null
}

function ProgrammeField({ refs }: { refs: Refs }) {
  const { t } = useI18n()
  const { state, dispatch } = useStore()
  const id = useId()
  const mix = useCampusMix(refs)
  const empty = !state.profile.programme
  return (
    <div className={`field programme${empty ? ' programme-empty' : ''}`}>
      <label htmlFor={`${id}-picker`} className="field-label" id={`${id}-label`}>
        {t('profile.programme')}
      </label>
      {empty && (
        <p className="hint-text" id={`${id}-hint`} data-testid="programme-hint-panel">
          {t('profile.programme.hint')}
        </p>
      )}
      <ProgrammePicker
        inputId={`${id}-picker`}
        programmes={refs.programmes}
        sites={refs.sites}
        value={state.profile.programme}
        describedBy={empty ? `${id}-hint` : undefined}
        onChange={(programme) => dispatch({ type: 'profile', profile: { ...state.profile, programme } })}
      />
      {empty && mix && <p className="muted small">{t('profile.campusMix', { sites: mix })}</p>}
    </div>
  )
}

function ModeToggles({ modes }: { modes: Mode[] }) {
  const { t } = useI18n()
  const { state, dispatch } = useStore()
  const chosen = state.profile.modes
  return (
    <fieldset className="field">
      <legend className="field-label">{t('profile.modes')}</legend>
      <div className="chips">
        {modes.map((m) => {
          const on = chosen.includes(m)
          const last = on && chosen.length === 1
          return (
            <button
              key={m}
              type="button"
              className="chip"
              aria-pressed={on}
              aria-disabled={last}
              title={last ? t('profile.modes.min') : undefined}
              onClick={(e) => {
                if (last) return
                pulse(e.currentTarget)
                const next = on ? chosen.filter((x) => x !== m) : [...chosen, m]
                dispatch({ type: 'profile', profile: { ...state.profile, modes: next } })
              }}
            >
              {t(`mode.${m}`)}
            </button>
          )
        })}
      </div>
      {chosen.length === 1 && <p className="muted small">{t('profile.modes.min')}</p>}
    </fieldset>
  )
}

function ImportancePicker({ name, value, onChange }: { name: string; value: Importance; onChange: (v: Importance) => void }) {
  const { t } = useI18n()
  const id = useId()
  return (
    <div className="importance" role="radiogroup" aria-label={t('importance.label', { name })}>
      {IMPORTANCE.map((v) => (
        <label key={v} className="importance-step" title={t(`importance.${v}`)}>
          <input
            type="radio"
            name={id}
            value={v}
            checked={value === v}
            onChange={(e) => {
              onChange(v)
              pulse(e.currentTarget.nextElementSibling, 1.35)
            }}
            className="visually-hidden"
          />
          <span className={`importance-dot${v > 0 && v <= value ? ' on' : ''}${v === 0 ? ' zero' : ''}`} aria-hidden="true" />
          <span className="visually-hidden">{t(`importance.${v}`)}</span>
        </label>
      ))}
      <span className="importance-text">{t(`importance.${value}`)}</span>
    </div>
  )
}

/** Favourite supermarkets (QF3): brands and groups as text toggles; none chosen = any. */
function FavouriteSupermarkets({ refs, profile }: { refs: Refs; profile: StudentProfile }) {
  const { t, label } = useI18n()
  const { dispatch } = useStore()
  const all = groceryLabels(refs.types)
  const chosen = profile.labels?.grocery ?? []
  if (!all.length) return null
  const toggle = (key: string) => {
    const next = chosen.includes(key) ? chosen.filter((x) => x !== key) : [...chosen, key]
    const rest: StudentProfile = { ...profile }
    if (next.length) rest.labels = { ...profile.labels, grocery: next }
    else delete rest.labels
    dispatch({ type: 'profile', profile: rest })
  }
  const group = (kind: 'brand' | 'group') => (
    <div className="chips" role="group" aria-label={t(`profile.supermarkets.${kind}`)}>
      {all
        .filter((l) => l.kind === kind)
        .map((l) => (
          <button
            key={l.label}
            type="button"
            className="chip chip-text"
            aria-pressed={chosen.includes(l.label)}
            title={t('profile.supermarkets.count', { n: l.destinations })}
            onClick={(e) => {
              pulse(e.currentTarget)
              toggle(l.label)
            }}
          >
            {label(l.name)}
          </button>
        ))}
    </div>
  )
  return (
    <fieldset className="favourites" data-testid="favourite-supermarkets">
      <legend className="small">{t('profile.supermarkets')}</legend>
      <p className="muted small">{t('profile.supermarkets.hint')}</p>
      <p className="small field-sub">{t('profile.supermarkets.brand')}</p>
      {group('brand')}
      <p className="small field-sub">{t('profile.supermarkets.group')}</p>
      {group('group')}
    </fieldset>
  )
}

/** Chosen supermarkets in one line ("Lidl, Organic"), or "any supermarket". */
function useFavouritesText(refs: Refs, profile: StudentProfile): string {
  const { t, label } = useI18n()
  const chosen = profile.labels?.grocery ?? []
  if (!chosen.length) return t('profile.supermarkets.any')
  const names = new Map(groceryLabels(refs.types).map((l) => [l.label, label(l.name)]))
  return chosen.map((k) => names.get(k) ?? k).join(', ')
}

type Setting = StudentProfile['destinations'][string]
/** Importance groups of the destination list, most important first. */
const GROUPS: Importance[] = [3, 2, 1, 0]

/** A destination the student just removed: its row stays for UNDO_MS so it can come back. */
interface Ghost {
  key: string
  setting: Setting
  /** the favourite supermarkets that went with it (grocery only) */
  labels?: string[]
}

interface DragInfo {
  key: string
  li: HTMLElement
  from: Importance
  target: Importance
  height: number
  /** top of each group header in list coordinates, as if the dragged row were not in the list */
  tops: number[]
  /** where inside the row the pointer took hold */
  grab: number
  y: number
}

function DestinationRow({
  dest,
  profile,
  refs,
  importance,
  dragging,
  fresh,
  onRemove,
  onGrip,
}: {
  dest: DestinationKey
  profile: StudentProfile
  refs: Refs
  importance: Importance
  dragging: boolean
  fresh: boolean
  onRemove: () => void
  onGrip: ReturnType<typeof useDestinationDrag>['gripProps']
}) {
  const { t, label } = useI18n()
  const { dispatch } = useStore()
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLLIElement>(null)
  const { key, type, category } = dest
  const v = profile.destinations[key]
  const name = label(dest.name)
  const fine = v.fine_time_min ?? type.fine_time_min
  const detailsId = useId()
  const isGrocery = key === 'grocery'
  const favourites = useFavouritesText(refs, profile)
  useEffect(() => {
    if (fresh) pulse(row.current?.querySelector('.dest-name'), 1.05)
  }, [fresh])
  const set = (patch: Partial<typeof v>) =>
    dispatch({
      type: 'profile',
      profile: { ...profile, destinations: { ...profile.destinations, [key]: { ...v, ...patch } } },
    })
  return (
    <li ref={row} className={`dest${dragging ? ' is-dragging' : ''}`} data-flip={key} data-dragging={dragging || undefined} data-testid={`dest-${key}`}>
      <div className="dest-main">
        <button
          type="button"
          className="dest-grip"
          aria-label={t('profile.destinations.drag', { name })}
          title={t('profile.destinations.drag', { name })}
          {...onGrip(key, importance)}
        >
          <span aria-hidden="true" />
        </button>
        <button
          type="button"
          className="dest-name"
          aria-expanded={open}
          aria-controls={detailsId}
          aria-label={t('profile.destinations.details', { name })}
          onClick={() => setOpen((o) => !o)}
        >
          <span className={`chev${open ? ' open' : ''}`} aria-hidden="true">›</span>
          {name}
        </button>
        <ImportancePicker name={name} value={v.importance} onChange={(importance) => set({ importance })} />
      </div>
      {isGrocery && <p className="muted small dest-sub">{favourites}</p>}
      {category && <p className="muted small dest-sub">{label(type.label)}</p>}
      <Collapse open={open} id={detailsId}>
        <div className="dest-details">
          <label className="slider">
            <span>
              {t('profile.fineTime')} <strong>{t('profile.fineTime.value', { min: fine })}</strong>
            </span>
            <input
              type="range"
              min={FINE_MIN}
              max={FINE_MAX}
              step={5}
              value={fine}
              onChange={(e) => set({ fine_time_min: Number(e.target.value) })}
            />
          </label>
          {isGrocery && <FavouriteSupermarkets refs={refs} profile={profile} />}
          <p className="muted small">
            {t('profile.when')}: <TripWindowText window={type.trip_window} />
          </p>
          <button type="button" className="btn-link small" onClick={onRemove}>
            {t('profile.destinations.remove', { name })}
          </button>
        </div>
      </Collapse>
    </li>
  )
}

/**
 * The line that stays where a removed destination was: a bar runs down for UNDO_MS, and "Undo"
 * brings the destination back with its settings. After that the line folds away.
 */
function GhostRow({ id, name, onUndo, onDone }: { id: string; name: string; onUndo: () => void; onDone: () => void }) {
  const { t } = useI18n()
  const [leaving, setLeaving] = useState(false)
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })
  useEffect(() => {
    const h = setTimeout(() => setLeaving(true), UNDO_MS)
    return () => clearTimeout(h)
  }, [])
  useEffect(() => {
    if (!leaving) return
    const h = setTimeout(() => done.current(), tokenMs('--motion-expand', 240))
    return () => clearTimeout(h)
  }, [leaving])
  return (
    <li className="dest-ghost" data-flip={id} data-testid={`removed-${id}`}>
      <Collapse open={!leaving}>
        <div className="ghost-row" style={{ '--undo-ms': `${UNDO_MS}ms` } as CSSProperties}>
          <span role="status">{t('profile.destinations.removed', { name })}</span>
          <button type="button" className="undo-button" onClick={onUndo}>
            {t('profile.undo')}
          </button>
          <span className="undo-bar" aria-hidden="true" />
        </div>
      </Collapse>
    </li>
  )
}

/** Puts the held row under the pointer and reports the group it hovers over (changes only). */
function placeRow(d: DragInfo, ul: HTMLElement, onTarget: (target: Importance) => void): void {
  const desired = d.y - ul.getBoundingClientRect().top - d.grab
  d.li.style.transform = `translateY(${desired - d.li.offsetTop}px)`
  const centre = desired + d.height / 2
  let target = GROUPS[0]
  GROUPS.forEach((g, i) => {
    if (d.tops[i] <= centre) target = g
  })
  if (target !== d.target) {
    d.target = target
    onTarget(target)
  }
}

/**
 * Drag a destination into another importance group (pointer, touch) or step it with ArrowUp and
 * ArrowDown on its handle. While it is held, the list already shows the new order, so the other
 * rows slide out of the way (useFlip); on release the row settles into its place.
 */
function useDestinationDrag(
  list: RefObject<HTMLUListElement | null>,
  setImportance: (key: string, importance: Importance) => void,
) {
  const info = useRef<DragInfo | null>(null)
  const [drag, setDrag] = useState<{ key: string; target: Importance } | null>(null)

  const place = () => {
    if (info.current && list.current) placeRow(info.current, list.current, (target) => setDrag({ key: info.current!.key, target }))
  }

  // the layout changed under the held row (the others moved): put it back under the pointer
  useLayoutEffect(() => {
    if (info.current && list.current) placeRow(info.current, list.current, () => {})
  }, [drag?.target, list])

  const finish = (commit: boolean) => {
    const d = info.current
    if (!d) return
    info.current = null
    const li = d.li
    li.style.transition = `transform ${tokenMs('--motion-flip', 260)}ms var(--ease-out)`
    li.style.transform = ''
    setTimeout(() => {
      li.style.transition = ''
    }, tokenMs('--motion-flip', 260) + 50)
    if (commit && d.target !== d.from) setImportance(d.key, d.target)
    setDrag(null)
  }

  const gripProps = (key: string, from: Importance) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      const ul = list.current
      const li = e.currentTarget.closest('li')
      if (!ul || !li || (e.pointerType === 'mouse' && e.button !== 0)) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      const height = li.offsetHeight
      const tops = GROUPS.map((g) => {
        const head = ul.querySelector<HTMLElement>(`[data-group="${g}"]`)
        const top = head?.offsetTop ?? 0
        return top > li.offsetTop ? top - height : top
      })
      info.current = { key, li, from, target: from, height, tops, grab: e.clientY - li.getBoundingClientRect().top, y: e.clientY }
      li.style.transition = 'none'
      setDrag({ key, target: from })
    },
    onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (!info.current) return
      info.current.y = e.clientY
      place()
    },
    onPointerUp: () => finish(true),
    onPointerCancel: () => finish(false),
    onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => {
      const step = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
      if (!step) return
      e.preventDefault()
      const next = Math.max(0, Math.min(3, from + step)) as Importance
      if (next !== from) setImportance(key, next)
    },
  })
  return { drag, gripProps }
}

/** The student's destinations in four importance groups; rows move between groups with a glide. */
function DestinationList({ refs, fresh }: { refs: Refs; fresh: string | null }) {
  const { t, label } = useI18n()
  const { state, dispatch } = useStore()
  const profile = state.profile
  const list = useRef<HTMLUListElement>(null)
  const [ghosts, setGhosts] = useState<Ghost[]>([])
  const [back, setBack] = useState<string | null>(null)

  const setImportance = (key: string, importance: Importance) =>
    dispatch({
      type: 'profile',
      profile: { ...profile, destinations: { ...profile.destinations, [key]: { ...profile.destinations[key], importance } } },
    })
  const { drag, gripProps } = useDestinationDrag(list, setImportance)

  interface Item {
    dest: DestinationKey
    importance: Importance
    ghost?: Ghost
  }
  const live: Item[] = Object.keys(profile.destinations).flatMap((k) => {
    const dest = resolveKey(k, refs.types)
    if (!dest) return []
    return [{ dest, importance: drag?.key === k ? drag.target : profile.destinations[k].importance }]
  })
  const removed: Item[] = ghosts
    .filter((g) => !(g.key in profile.destinations))
    .flatMap((ghost) => {
      const dest = resolveKey(ghost.key, refs.types)
      return dest ? [{ dest, importance: ghost.setting.importance, ghost }] : []
    })
  const rank = (x: DestinationKey) => (x.key === 'campus_site' ? -1 : Number(!!x.category))
  const items = [...live, ...removed].sort(
    (a, b) =>
      b.importance - a.importance ||
      rank(a.dest) - rank(b.dest) ||
      label(a.dest.name).localeCompare(label(b.dest.name)),
  )
  useFlip(list, items.map((i) => `${i.importance}:${i.dest.key}${i.ghost ? '!' : ''}`).join('|'))

  const remove = (dest: DestinationKey) => {
    const setting = profile.destinations[dest.key]
    const rest = { ...profile.destinations }
    delete rest[dest.key]
    const next: StudentProfile = { ...profile, destinations: rest }
    const labels = dest.key === 'grocery' ? profile.labels?.grocery : undefined
    if (dest.key === 'grocery') delete next.labels
    dispatch({ type: 'profile', profile: next })
    setGhosts((g) => [...g.filter((x) => x.key !== dest.key), { key: dest.key, setting, labels }])
  }
  // only this destination comes back: edits made to the profile in the meantime stay
  const restore = (g: Ghost) => {
    const next: StudentProfile = {
      ...profile,
      destinations: { ...profile.destinations, [g.key]: g.setting },
    }
    if (g.labels?.length) next.labels = { ...profile.labels, grocery: g.labels }
    dispatch({ type: 'profile', profile: next })
    setGhosts((x) => x.filter((y) => y.key !== g.key))
    setBack(g.key)
  }

  return (
    <>
      <p className="muted small">{t('profile.destinations.dragHint')}</p>
      <ul ref={list} className="plain dests">
        {/* one flat list of keyed children: a row that changes group moves instead of remounting */}
        {GROUPS.flatMap((g) => {
          const inGroup = items.filter((i) => i.importance === g)
          return [
            <li
              key={`group-${g}`}
              className={`dest-group${drag?.target === g ? ' is-target' : ''}`}
              data-flip={`group-${g}`}
              data-group={g}
              role="presentation"
            >
              <span>{t(`importance.${g}`)}</span>
              {!inGroup.length && <span className="dest-group-empty">{t('profile.destinations.groupEmpty')}</span>}
            </li>,
            ...inGroup.map(({ dest, ghost }) =>
              ghost ? (
                <GhostRow
                  key={`ghost:${dest.key}`}
                  id={dest.key}
                  name={label(dest.name)}
                  onUndo={() => restore(ghost)}
                  onDone={() => setGhosts((x) => x.filter((y) => y !== ghost))}
                />
              ) : (
                <DestinationRow
                  key={dest.key}
                  dest={dest}
                  profile={profile}
                  refs={refs}
                  importance={g}
                  dragging={drag?.key === dest.key}
                  fresh={fresh === dest.key || back === dest.key}
                  onRemove={() => remove(dest)}
                  onGrip={gripProps}
                />
              ),
            ),
          ]
        })}
      </ul>
    </>
  )
}

/**
 * "Add destination" without a long list (Hick's law): one wide button opens a few clusters, a
 * cluster opens its choices, and a search finds any destination directly. Someone who does not care
 * about sport never sees the sports.
 */
function AddDestination({ refs, onAdded }: { refs: Refs; onAdded: (key: string) => void }) {
  const { t, label } = useI18n()
  const { state, dispatch } = useStore()
  const toggleId = useId()
  const [open, setOpen] = useState(false)
  const [cluster, setCluster] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const missing = choosableKeys(refs.types).filter((x) => !(x.key in state.profile.destinations))
  if (!missing.length) return <p className="muted small">{t('profile.destinations.addNone')}</p>
  const clusters = clusterChoices(missing, refs.types, DESTINATION_CLUSTERS)
  const clusterName = (c: Cluster) => (c.type ? label(c.type.label) : t(`cluster.${c.id}` as TextKey))
  const query = q.trim().toLowerCase()
  const found = query
    ? missing.filter((x) => `${label(x.name)} ${x.category ? label(x.type.label) : ''}`.toLowerCase().includes(query))
    : []
  const add = (k: string) => {
    dispatch({
      type: 'profile',
      profile: { ...state.profile, destinations: { ...state.profile.destinations, [k]: { importance: 2 } } },
    })
    onAdded(k)
  }
  const pick = (x: DestinationKey, withType: boolean) => (
    <button key={x.key} type="button" className="add-pick" onClick={() => add(x.key)}>
      {label(x.name)}
      {withType && x.category ? ` · ${label(x.type.label)}` : ''}
    </button>
  )
  return (
    <div className="add-dest">
      <button
        type="button"
        className="add-toggle"
        aria-expanded={open}
        aria-controls={toggleId}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{t('profile.destinations.add')}</span>
        <span aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      <Collapse open={open} id={toggleId} className="add-panel">
        <input
          type="search"
          className="add-search"
          aria-label={t('add.search')}
          placeholder={t('add.search')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {query ? (
          <div className="cluster-picks">
            {found.length ? found.map((x) => pick(x, true)) : <p className="muted small">{t('add.noMatch', { q: q.trim() })}</p>}
          </div>
        ) : (
          clusters.map((c) => (
            <div key={c.id} className="cluster">
              <button
                type="button"
                className="cluster-head"
                aria-expanded={cluster === c.id}
                aria-controls={`${toggleId}-${c.id}`}
                onClick={() => setCluster(cluster === c.id ? null : c.id)}
              >
                <span>{clusterName(c)}</span>
                <span className="cluster-count" aria-hidden="true">{c.items.length}</span>
              </button>
              <Collapse open={cluster === c.id} id={`${toggleId}-${c.id}`}>
                <div className="cluster-picks">{c.items.map((x) => pick(x, false))}</div>
              </Collapse>
            </div>
          ))
        )}
      </Collapse>
    </div>
  )
}

function ExampleProfiles({ refs }: { refs: Refs }) {
  const { t, label } = useI18n()
  const { state, dispatch } = useStore()
  const toast = useToast()
  const current = JSON.stringify(normalise(state.profile, refs.types))
  const apply = (profile: StudentProfile, text: string, button: HTMLElement) => {
    const previous = state.profile
    pulse(button, 1.03)
    dispatch({ type: 'profile', profile })
    toast(text, { label: t('profile.undo'), run: () => dispatch({ type: 'profile', profile: previous }) })
  }
  return (
    <details className="examples">
      <summary>{t('profile.examples')}</summary>
      <ul className="plain">
        {refs.personas.map((p) => {
          const profile = { ...p.profile, programme: p.profile.programme ?? null } as StudentProfile
          const active = JSON.stringify(normalise(profile, refs.types)) === current
          return (
            <li key={p.persona}>
              <button
                type="button"
                className="example"
                aria-pressed={active}
                onClick={(e) => apply(profile, t('profile.examples.applied', { name: label(p.label) }), e.currentTarget)}
              >
                {label(p.label)}
              </button>
            </li>
          )
        })}
      </ul>
      <button
        type="button"
        className="btn-link small"
        onClick={(e) => apply(defaultProfile(refs.meta.modes.filter((m) => m !== 'bike_transit')), t('profile.reset.done'), e.currentTarget)}
      >
        {t('profile.reset')}
      </button>
    </details>
  )
}

/** The student profile, edited live next to the map (docs/app_screens.md §2.2). */
/** Places the student avoids (N34): shown so they can be counted again. */
function AvoidedPlaces() {
  const { t } = useI18n()
  const avoided = useAvoided()
  const name = useDestName()
  if (!avoided.length) return null
  return (
    <div className="field" data-testid="avoided-places">
      <h3 className="field-label">{t('avoid.title')}</h3>
      <p className="muted small">{t('avoid.hint')}</p>
      <ul className="plain avoided">
        {avoided.map((p) => (
          <li key={p.destination_id}>
            <span>{p.name ? `${name(p.key)}: ${p.name}` : name(p.key)}</span>
            <button type="button" className="btn-link small" onClick={() => restorePlace(p.destination_id)}>
              {t('avoid.restore')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ProfilePanel({ onClose, onShowResults }: { onClose?: () => void; onShowResults?: () => void }) {
  const { t } = useI18n()
  const refsState = useRefs()
  const { state } = useStore()
  const refs = refsState.kind === 'ok' ? refsState.refs : null
  // the destination that was just added, so its row can confirm with a pulse
  const [fresh, setFresh] = useState<string | null>(null)

  return (
    <section className="panel" aria-labelledby="profile-title" data-testid="profile-panel">
      <div className="panel-head">
        <h2 id="profile-title">{t('profile.title')}</h2>
        {onClose && (
          <button type="button" className="btn-icon" aria-label={t('profile.close')} onClick={onClose}>
            ×
          </button>
        )}
      </div>
      {!refs && <p className="muted">{t('status.loading')}</p>}
      {refs && (
        <>
          {!state.profile.programme && (
            <div className="profile-lede" data-testid="profile-lede">
              <p className="profile-lede-title">{t('profile.lede.title')}</p>
              <p>{t('profile.lede.body')}</p>
            </div>
          )}
          <ProgrammeField refs={refs} />
          {onShowResults && state.profile.programme && (
            <button type="button" className="btn show-areas" onClick={onShowResults} data-testid="show-areas">
              {t('profile.showAreas')}
            </button>
          )}
          <ModeToggles modes={refs.meta.modes} />
          <div className="field">
            <h3 className="field-label">{t('profile.destinations')}</h3>
            <DestinationList refs={refs} fresh={fresh} />
            <AddDestination refs={refs} onAdded={setFresh} />
          </div>
          <OwnPlacesEditor />
          <AvoidedPlaces />
          <ExampleProfiles refs={refs} />
        </>
      )}
    </section>
  )
}
