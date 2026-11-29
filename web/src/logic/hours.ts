/** Words of the opening-hours lines in the current language. */
export interface HoursWords {
  /** Mo, Tu, We, Th, Fr, Sa, Su, PH → the day as the language writes it */
  days: Record<string, string>
  closed: string
  allDay: string
}

const DAY = /\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g

/**
 * An OSM `opening_hours` value as short lines for the POI card, one per rule:
 * "Mo-Sa 07:00-22:00; Su off" → ["Mo–Sa 07:00–22:00", "Su closed"]. Values the rules do not cover
 * stay as they are; nothing is evaluated here (the API says whether the place is open at the trip).
 */
export function hoursLines(value: string, words: HoursWords): string[] {
  return value
    .split(';')
    .map((rule) => rule.trim())
    .filter(Boolean)
    .map((rule) =>
      rule === '24/7'
        ? words.allDay
        : rule
            .replace(DAY, (d) => words.days[d] ?? d)
            .replace(/\boff\b|\bclosed\b/g, words.closed)
            .replace(/,(?=\S)/g, ', ')
            .replace(/(\d)-(\d)/g, '$1–$2')
            .replace(/([A-Za-zÄÖÜäöü.]+)-([A-Za-zÄÖÜäöü.]+)/g, '$1–$2'),
    )
}

/** "4.3" in the language's way of writing decimals, with one decimal. */
export function ratingText(rating: number, locale: string): string {
  return rating.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}
