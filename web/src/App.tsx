import { useEffect, useMemo, useRef, useState } from 'react'

import { BottomSheet, type SheetTab, type Snap } from './components/BottomSheet'
import { CheckResults } from './components/CheckResults'
import { FindResults } from './components/FindResults'
import { Header } from './components/Header'
import { MapArea } from './components/MapArea'
import { ProfilePanel, ProgrammeHint } from './components/ProfilePanel'
import { PanelEdges, useSidePanels } from './components/SidePanels'
import { PanelsContext } from './state/panels'
import { StatusBanner } from './components/StatusBanner'
import { ToastProvider, useToast } from './components/Toast'
import { FitProvider } from './remote/fit'
import { ListingsProvider, useListings } from './remote/listings'
import { RefsProvider, useRefs } from './remote/refs'
import { useBreakpoint } from './hooks'
import { I18nProvider, useI18n } from './i18n/i18n'
import { sanitize } from './state/profile'
import { StoreProvider, useStore } from './state/store'

/** Once the reference lists are in: drop unknown values from the loaded profile, tell the user. */
function useLoadChecks() {
  const refs = useRefs()
  const { state, dispatch } = useStore()
  const toast = useToast()
  const { t } = useI18n()
  const done = useRef(false)

  useEffect(() => {
    if (done.current || refs.kind !== 'ok') return
    done.current = true
    const { profile, dropped } = sanitize(state.profile, {
      types: refs.refs.types,
      programmes: refs.refs.programmes,
      modes: refs.refs.meta.modes,
    })
    if (dropped) dispatch({ type: 'profile', profile })
    if (dropped || state.badLink) toast(t('error.badLink'))
    else if (state.replacedProfile) {
      const previous = state.replacedProfile
      toast(t('profile.fromLink'), {
        label: t('profile.undo'),
        run: () => dispatch({ type: 'profile', profile: previous }),
      })
    }
    dispatch({ type: 'ackLoad' })
  }, [refs, state, dispatch, toast, t])
}

function Shell() {
  const bp = useBreakpoint()
  const { t } = useI18n()
  const { state } = useStore()
  const listings = useListings()
  const [drawer, setDrawer] = useState(false)
  const [tab, setTab] = useState<SheetTab>('results')
  const [snap, setSnap] = useState<Snap>('peek')
  useLoadChecks()

  const results = state.mode === 'find' ? <FindResults /> : <CheckResults />
  const wide = state.mode === 'check' && state.places.length > 1
  const hasLeft = bp === 'L'
  const panels = useSidePanels(bp === 'M' ? 340 : wide ? 680 : state.mode === 'check' ? 440 : 360, hasLeft)
  // a click on a WG marker opens its detail: the results column, on phones the sheet at half height
  const { showRight } = panels
  const panelControl = useMemo(
    () => ({
      showResults: () => {
        if (bp !== 'S') return showRight()
        setTab('results')
        setSnap((s) => (s === 'peek' ? 'half' : s))
      },
    }),
    [bp, showRight],
  )

  // Check on mobile: show the place card at half height when a place is added (state adjusted
  // during render, https://react.dev/learn/you-might-not-need-an-effect).
  const [seenPlaces, setSeenPlaces] = useState(state.places.length)
  if (seenPlaces !== state.places.length) {
    setSeenPlaces(state.places.length)
    if (bp === 'S' && state.places.length > seenPlaces) {
      setTab('results')
      if (snap === 'peek') setSnap('half')
    }
  }

  // phones: opening a WG (the best one on load) shows the results sheet with its detail. A profile
  // change empties the list until the new answer is there and then brings the same WG back: that
  // is no new WG and keeps the student in the Profile tab
  const selectedId = listings.selected?.listing_id ?? null
  const [seenSelected, setSeenSelected] = useState<string | null>(selectedId)
  if (selectedId && seenSelected !== selectedId) {
    setSeenSelected(selectedId)
    if (bp === 'S') {
      setTab('results')
      if (snap === 'peek') setSnap('half')
    }
  }

  return (
    <PanelsContext.Provider value={panelControl}>
    <div className={`app bp-${bp} mode-${state.mode}`}>
      <a className="skip-link" href="#results">
        {t(state.mode === 'find' ? 'skip.results' : 'skip.places')}
      </a>
      <Header onProfile={bp === 'M' ? () => setDrawer((d) => !d) : undefined} />
      <StatusBanner />
      <div className="layout" style={bp === 'S' ? undefined : panels.style}>
        {bp === 'L' && (
          <aside className="col-profile" aria-label="profile" hidden={!panels.left}>
            <ProfilePanel />
          </aside>
        )}
        {bp === 'M' && drawer && (
          <aside className="drawer" aria-label="profile">
            <ProfilePanel onClose={() => setDrawer(false)} />
          </aside>
        )}
        <main className="col-map">
          <MapArea />
        </main>
        {bp !== 'S' && (
          <section id="results" className={`col-results${wide ? ' wide' : ''}`} hidden={!panels.right}>
            {results}
          </section>
        )}
        {bp !== 'S' && (
          <PanelEdges
            panels={panels}
            hasLeft={hasLeft}
            left={
              hasLeft
                ? { open: panels.left, toggle: panels.toggleLeft }
                : { open: drawer, toggle: () => setDrawer((d) => !d) }
            }
          />
        )}
      </div>
      {bp === 'S' && (
        <BottomSheet
          tab={tab}
          onTab={setTab}
          snap={snap}
          onSnap={setSnap}
          hint={tab === 'results' ? <ProgrammeHint compact onOpen={() => { setTab('profile'); setSnap('full') }} /> : null}
          profileDot={!state.profile.programme}
          results={<div id="results">{results}</div>}
          profile={<ProfilePanel />}
        />
      )}
    </div>
    </PanelsContext.Provider>
  )
}

export default function App() {
  return (
    <I18nProvider>
      <ToastProvider>
        <RefsProvider>
          <StoreProvider>
            <FitProvider>
              <ListingsProvider>
                <Shell />
              </ListingsProvider>
            </FitProvider>
          </StoreProvider>
        </RefsProvider>
      </ToastProvider>
    </I18nProvider>
  )
}
