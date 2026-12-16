import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { BottomSheet, type SheetTab, type Snap } from './components/BottomSheet'
import { CheckResults } from './components/CheckResults'
import { FindResults } from './components/FindResults'
import { Header } from './components/Header'
import { MapArea } from './components/MapArea'
import { ProfileChip } from './components/ProfileChip'
import { ProfilePanel, ProgrammeHint } from './components/ProfilePanel'
import { PanelEdges, useSidePanels } from './components/SidePanels'
import { PanelsContext } from './state/panels'
import { StatusBanner } from './components/StatusBanner'
import { ToastProvider, useToast } from './components/Toast'
import { FitProvider } from './remote/fit'
import { ListingsProvider, useListings } from './remote/listings'
import { RefsProvider, useRefs } from './remote/refs'
import { useBreakpoint } from './hooks'
import { useRubberBand } from './ui/rubberBand'
import { I18nProvider, useI18n } from './i18n/i18n'
import { Intro } from './intro/Intro'
import { shouldShowIntro } from './intro/show'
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
  // the profile is where a new student starts: open until a programme is chosen (N51)
  const noProgramme = !state.profile.programme
  const [drawer, setDrawer] = useState(noProgramme)
  const [tab, setTab] = useState<SheetTab>(noProgramme ? 'profile' : 'results')
  const [snap, setSnap] = useState<Snap>(noProgramme ? 'half' : 'peek')
  useLoadChecks()
  useRubberBand()

  const results = state.mode === 'find' ? <FindResults /> : <CheckResults />
  const wide = state.mode === 'check' && state.places.length > 1
  const hasLeft = bp === 'L'
  const panels = useSidePanels(bp === 'M' ? 340 : wide ? 680 : state.mode === 'check' ? 440 : 360, hasLeft, noProgramme)
  // a click on a WG marker opens its detail: the results column, on phones the sheet at half height
  const { showRight, showLeft } = panels
  const panelControl = useMemo(
    () => ({
      showResults: () => {
        if (bp !== 'S') return showRight()
        setTab('results')
        setSnap((s) => (s === 'peek' ? 'half' : s))
      },
      showProfile: () => {
        if (bp === 'L') showLeft()
        else if (bp === 'M') setDrawer(true)
        else {
          setTab('profile')
          setSnap((s) => (s === 'full' ? s : 'half'))
        }
        // an empty programme field takes the focus: one click from the chip to typing
        window.setTimeout(() => document.querySelector<HTMLInputElement>('[data-testid="profile-panel"] input[role="combobox"]')?.focus(), 80)
      },
    }),
    [bp, showRight, showLeft],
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

  // phones: opening a WG (the best one on load) shows the results sheet with its detail
  const selectedId = listings.selected?.listing_id ?? null
  const [seenSelected, setSeenSelected] = useState<string | null>(selectedId)
  if (seenSelected !== selectedId) {
    setSeenSelected(selectedId)
    if (bp === 'S' && selectedId) {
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
          <ProfileChip />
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
          profile={<ProfilePanel onShowResults={() => { setTab('results'); setSnap('half') }} />}
        />
      )}
    </div>
    </PanelsContext.Provider>
  )
}

export default function App() {
  const [intro, setIntro] = useState(shouldShowIntro)
  const endIntro = useCallback(() => setIntro(false), [])
  return (
    <I18nProvider>
      <ToastProvider>
        <RefsProvider>
          <StoreProvider>
            <FitProvider>
              <ListingsProvider>
                {/* the app loads underneath; inert until the intro is done */}
                <div className="app-root" inert={intro}>
                  <Shell />
                </div>
                {intro && <Intro onDone={endIntro} />}
              </ListingsProvider>
            </FitProvider>
          </StoreProvider>
        </RefsProvider>
      </ToastProvider>
    </I18nProvider>
  )
}
