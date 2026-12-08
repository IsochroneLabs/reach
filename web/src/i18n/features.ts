import { en, type TextKey } from './en'
import { useI18n } from './i18n'

/** "parking" → "Parking"; WG-Gesucht's own words (`other:Kochnische`) stay as they are (N34). */
export function useFeatureName(): (key: string) => string {
  const { t } = useI18n()
  return (key) => {
    if (key.startsWith('other:')) return key.slice(6)
    const k = `listings.feature.${key}`
    return k in en ? t(k as TextKey) : key.replace(/_/g, ' ')
  }
}
