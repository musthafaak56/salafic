// Loads every committed khutba edition at build time and keeps the archive,
// reader, and live screens on the same ordering and date formatting.
const editions = Object.values(
  import.meta.glob('../data/khutbas/*.json', { eager: true, import: 'default' }),
).sort((a, b) => b.date.localeCompare(a.date))

export { editions }

export const latestThree = editions.slice(0, 3)

export const months = [
  ...new Set(['2026-11', '2026-12', '2027-01', ...editions.map(k => k.date.slice(0, 7))]),
].sort()

export function label(date, options) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(new Date(date + 'T12:00:00Z'))
}

export const fullDate = date => label(date, { dateStyle: 'full' })
export const cardDate = date => label(date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
export const compactDate = date => label(date, { day: 'numeric', month: 'short' })

// Flattens every passage into the sentence pairs used by the live screen.
export function flattenSentences(khutba) {
  return khutba.passages.flatMap((passage, passageIndex) =>
    passage.sentences.map((sentence, sentenceIndex) => ({
      ar: sentence.ar,
      en: sentence.en,
      part: passage.part,
      passageIndex,
      sentenceIndex,
    })),
  )
}
