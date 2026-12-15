import { useI18n } from '../i18n/i18n'
import type { TextKey } from '../i18n/en'
import { shortName } from '../logic/programmes'
import { useRefs } from '../remote/refs'
import { usePanels } from '../state/panels'
import { useStore } from '../state/store'

/**
 * The student profile in one line on the map of Find, so it never disappears behind a folded
 * column: programme, ways of getting around, number of destinations. A click opens the profile.
 * Without a programme it asks for one (docs/product.md, Entry).
 */
export function ProfileChip() {
  const { t, label } = useI18n()
  const refs = useRefs()
  const { state } = useStore()
  const { showProfile } = usePanels()
  if (state.mode !== 'find') return null
  const programme = refs.kind === 'ok' ? refs.refs.programmes.find((p) => p.programme === state.profile.programme) : null
  const name = programme ? shortName(label(programme.label)) : null
  const modes = state.profile.modes.map((m) => t(`mode.${m}` as TextKey)).join(' / ')
  const n = Object.values(state.profile.destinations).filter((d) => d.importance > 0).length
  const text = name ? `${name} · ${modes} · ${t('profile.chip.dests', { n })}` : t('profile.chip.none')
  return (
    <button
      type="button"
      className={`profile-chip${name ? '' : ' is-empty'}`}
      onClick={showProfile}
      aria-label={`${t('profile.chip.edit')}: ${text}`}
      data-testid="profile-chip"
    >
      {!name && <span className="profile-chip-mark" aria-hidden="true">!</span>}
      <span className="profile-chip-text">{text}</span>
      <span className="profile-chip-edit" aria-hidden="true">{t('profile.chip.editShort')}</span>
    </button>
  )
}
