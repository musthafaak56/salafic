// Import Idrees Abkar word timings from MP3Quran's v4 API.
// Surah 33 has no accepted alignment in the API against the current CDN
// recording, so it is aligned locally by scripts/align-idrees-33.py and merged
// from scripts/idrees-33-timings.json.
import { readFileSync, writeFileSync } from 'node:fs'
import { fallbackSurahs } from '../src/lib/quran.js'

const BASE = 'https://api.mp3quran.net/v4/recitations/idrees-abkar/r1/surahs'
const LOCAL_33 = new URL('./idrees-33-timings.json', import.meta.url)
const OUT = new URL('../public/data/timings-Idrees.json', import.meta.url)
const WAQF_RE = /[\u06d6-\u06de\u06e9]+/g
// Combining marks, Quranic pause/small letters (ۥ ۦ ۧ ۨ), tatweel, and the
// standalone hamza are orthographic only and differ between the app's Uthmani
// text and MP3Quran's rasm text.
const MARKS_RE = /[\p{M}\u0640\u06e5-\u06e8]/gu

const normalizeToken = (word) =>
  word
    .replace(MARKS_RE, '')
    .replace(/[ٱأإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '')

const textTokens = (text, surah, ayahIndex) => {
  let tokens = text.replace(/^\ufeff/, '').replace(WAQF_RE, '').trim().split(/\s+/).filter(Boolean)
  if (
    ayahIndex === 0 &&
    surah !== 1 &&
    tokens.slice(0, 4).map(normalizeToken).join(' ') === 'بسم الله الرحمن الرحيم'
  ) {
    tokens = tokens.slice(4)
  }
  return tokens
}

async function fetchJson(url) {
  let lastError
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${url}`)
      return await res.json()
    } catch (error) {
      lastError = error
      if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    }
  }
  throw lastError
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

function interpolateMissing(segments, windowStart, windowEnd) {
  for (let i = 0; i < segments.length; ) {
    if (segments[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < segments.length && !segments[j + 1]) j++
    const prevEnd = i > 0 ? segments[i - 1][3] : windowStart
    const nextStart = j + 1 < segments.length ? segments[j + 1][2] : windowEnd
    const count = j - i + 1
    let from = prevEnd
    let to = nextStart
    if (to <= from) {
      from = Math.max(windowStart, Math.min(from, windowEnd - count))
      to = Math.max(from + count, Math.min(windowEnd, from + count))
    }
    for (let k = 0; k < count; k++) {
      const start = Math.round(from + ((to - from) * k) / count)
      const end = Math.max(start + 1, Math.round(from + ((to - from) * (k + 1)) / count))
      segments[i + k] = [i + k, i + k + 1, start, end]
    }
    i = j + 1
  }
  return segments
}

function alignAyah({ surah, ayah, appTokens, apiTokens, apiSegments, pieces, windowStart, windowEnd }) {
  const output = new Array(appTokens.length).fill(null)
  const splitPieces = (ayahNumber, pos) =>
    pieces
      .filter((p) => p[0] === ayahNumber && p[1] === pos && p[4] === 1)
      .map(([, p1, start, end]) => ({ pos: p1, start, end }))

  const apiAt = (i) => apiTokens[i]
  const segFor = (token) => {
    const segment = apiSegments.get(token.pos)
    return segment ? { pos: token.pos, start: segment.start, end: segment.end } : null
  }

  let ai = 0
  let wi = 0
  while (ai < apiTokens.length && wi < appTokens.length) {
    const apiNorm = normalizeToken(apiAt(ai).rasm)
    const appNorm = normalizeToken(appTokens[wi])
    if (apiNorm === appNorm) {
      output[wi] = segFor(apiAt(ai))
      ai++
      wi++
      continue
    }
    let matched = false
    for (let k = 2; k <= 4 && ai + k <= apiTokens.length; k++) {
      if (apiTokens.slice(ai, ai + k).map((t) => normalizeToken(t.rasm)).join('') !== appNorm) continue
      const values = apiTokens.slice(ai, ai + k).map(segFor).filter(Boolean)
      output[wi] = values.length
        ? { pos: apiAt(ai).pos, start: values[0].start, end: values.at(-1).end }
        : null
      ai += k
      wi++
      matched = true
      break
    }
    if (matched) continue
    for (let k = 2; k <= 4 && wi + k <= appTokens.length; k++) {
      if (appTokens.slice(wi, wi + k).map(normalizeToken).join('') !== apiNorm) continue
      const segment = segFor(apiAt(ai))
      if (!segment) {
        ai++
        wi += k
        matched = true
        break
      }
      const parts = splitPieces(ayah, apiAt(ai).pos)
      if (parts.length === k) {
        for (let p = 0; p < k; p++) output[wi + p] = { ...parts[p], pos: apiAt(ai).pos }
      } else {
        const span = segment.end - segment.start
        for (let p = 0; p < k; p++) {
          const start = Math.round(segment.start + (span * p) / k)
          const end = Math.max(start + 1, Math.round(segment.start + (span * (p + 1)) / k))
          output[wi + p] = { pos: apiAt(ai).pos, start, end }
        }
      }
      ai++
      wi += k
      matched = true
      break
    }
    if (matched) continue
    if (apiTokens.length - ai === appTokens.length - wi) {
      output[wi] = segFor(apiAt(ai))
      ai++
      wi++
      continue
    }
    throw new Error(`Cannot align ${surah}:${ayah} at api ${ai} (${apiAt(ai)?.rasm}) / text ${wi} (${appTokens[wi]})`)
  }
  if (ai !== apiTokens.length || wi !== appTokens.length) {
    throw new Error(`Token alignment left over at ${surah}:${ayah}`)
  }

  interpolateMissing(output, windowStart, windowEnd)
  const duration = windowEnd - windowStart
  const segments = output.map((item, index) => {
    const startAbs = item?.start ?? windowStart
    const endAbs = item?.end ?? windowStart
    const start = Math.max(0, Math.min(duration - 1, Math.round(startAbs - windowStart)))
    const end = Math.max(start + 1, Math.min(duration, Math.round(endAbs - windowStart)))
    return [index, index + 1, start, end]
  })
  for (let i = 1; i < segments.length; i++) {
    if (segments[i][2] < segments[i - 1][2]) segments[i][2] = segments[i - 1][2]
    if (segments[i][3] <= segments[i][2]) {
      segments[i][3] = Math.min(duration, segments[i][2] + 1)
    }
  }
  for (let i = 0; i < segments.length - 1; i++) {
    const nextStart = segments[i + 1][2]
    if (nextStart > segments[i][2] && segments[i][3] > nextStart) {
      segments[i][3] = nextStart
    }
    if (segments[i][3] <= segments[i][2]) segments[i][3] = segments[i][2] + 1
  }
  // A missing word can interpolate to a 1 ms stub when the next word also
  // starts at the window edge. Split the next word's span so it stays visible.
  for (let i = 0; i < segments.length - 1; i++) {
    const current = segments[i]
    const next = segments[i + 1]
    if (current[3] - current[2] > 5 || next[2] > current[3] || next[3] - next[2] < 40) continue
    current[3] = Math.max(current[2] + 1, Math.round((next[2] + next[3]) / 2))
    next[2] = current[3]
  }
  return segments
}

async function fetchSurah({ number, numberOfAyahs }) {
  const [wordsJson, ayahJson, textJson] = await Promise.all([
    fetchJson(`${BASE}/${number}/word-timings?include=pieces,text`),
    fetchJson(`${BASE}/${number}/ayah-timings`),
    fetchJson(`https://api.alquran.cloud/v1/surah/${number}/editions/quran-uthmani`),
  ])
  const words = wordsJson.data.words
  const apiTextAyahs = new Map(wordsJson.data.text.ayahs.map(([ayah, items]) => [ayah, items]))
  const pieces = wordsJson.data.pieces || []
  const ayahTimings = ayahJson.data.ayahs.filter((row) => row[0] > 0)
  const text = textJson.data[0]
  if (text.ayahs.length !== numberOfAyahs) {
    throw new Error(`Ayah count mismatch for surah ${number}`)
  }
  // The ayah API lists repeated recitations as extra rows (and can repeat an
  // earlier ayah inside a later window). Keep one chronological window per
  // ayah from its first occurrence to the next ayah's first occurrence.
  const firstStart = new Map()
  let lastEnd = 0
  for (const [ayah, start, end] of ayahTimings) {
    if (!(end > start)) throw new Error(`Empty ayah timing at ${number}:${ayah}`)
    if (!firstStart.has(ayah)) firstStart.set(ayah, start)
    if (end > lastEnd) lastEnd = end
  }
  for (let ayah = 1; ayah <= numberOfAyahs; ayah++) {
    if (!firstStart.has(ayah)) throw new Error(`Missing ayah timing at ${number}:${ayah}`)
    if (ayah > 1 && !(firstStart.get(ayah) > firstStart.get(ayah - 1))) {
      throw new Error(`Ayah timings out of order at ${number}:${ayah}`)
    }
  }
  const firstRows = new Map()
  for (const [ayah, pos, start, end, occurrence] of words) {
    if (occurrence !== 1) continue
    if (!firstRows.has(ayah)) firstRows.set(ayah, new Map())
    const map = firstRows.get(ayah)
    if (!map.has(pos)) map.set(pos, { start, end })
  }

  return text.ayahs.map((ayahText, index) => {
    const ayah = ayahText.numberInSurah
    const windowStart = firstStart.get(ayah)
    const windowEnd = ayah < numberOfAyahs ? firstStart.get(ayah + 1) : lastEnd
    if (!(windowEnd > windowStart)) throw new Error(`Empty ayah window at ${number}:${ayah}`)
    const appTokens = textTokens(ayahText.text, number, index)
    const apiRows = apiTextAyahs.get(ayah)
    if (!apiRows?.length) throw new Error(`Missing API text at ${number}:${ayah}`)
    const apiTokens = [...apiRows]
      .sort((a, b) => a[0] - b[0])
      .map(([pos, rasm]) => ({ pos, rasm }))
    const segments = alignAyah({
      surah: number,
      ayah,
      appTokens,
      apiTokens,
      apiSegments: firstRows.get(ayah) || new Map(),
      pieces,
      windowStart,
      windowEnd,
    })
    return { surah: number, ayah, ayahStartMs: windowStart, ayahEndMs: windowEnd, segments }
  })
}

const surahs = fallbackSurahs()
const official = surahs.filter((s) => s.number !== 33)
let done = 0
const rowsBySurah = await mapLimit(official, 5, async (surah) => {
  const rows = await fetchSurah(surah)
  done++
  if (done % 10 === 0 || done === official.length) console.log(`Imported ${done}/${official.length} surahs`)
  return rows
})

const local33 = JSON.parse(readFileSync(LOCAL_33, 'utf8'))
if (local33.length !== surahs[32].numberOfAyahs) {
  throw new Error(`Local surah 33 has ${local33.length} ayahs, expected ${surahs[32].numberOfAyahs}`)
}
for (const [index, row] of local33.entries()) {
  if (row.surah !== 33 || row.ayah !== index + 1) throw new Error(`Bad local surah 33 row ${index}`)
  if (!(row.ayahEndMs > row.ayahStartMs) || !row.segments?.length) {
    throw new Error(`Invalid local surah 33 ayah ${row.ayah}`)
  }
  if (index && row.ayahStartMs !== local33[index - 1].ayahEndMs) {
    throw new Error(`Gap in local surah 33 ayah ${row.ayah}`)
  }
  for (const [j, [w0, w1, start, end]] of row.segments.entries()) {
    if (w0 !== j || w1 !== j + 1 || start < 0 || end <= start || end > row.ayahEndMs - row.ayahStartMs) {
      throw new Error(`Bad local surah 33 segment ${row.ayah}:${j + 1}`)
    }
  }
}

const allRows = [...rowsBySurah.flat(), ...local33].sort(
  (a, b) => a.surah - b.surah || a.ayah - b.ayah,
)
for (const [i, row] of allRows.entries()) {
  const previous = allRows[i - 1]
  if (!(row.ayahEndMs > row.ayahStartMs)) throw new Error(`Bad window at ${row.surah}:${row.ayah}`)
  for (const [j, [w0, w1, start, end]] of row.segments.entries()) {
    if (w0 !== j || w1 !== j + 1 || start < 0 || end <= start || end > row.ayahEndMs - row.ayahStartMs) {
      throw new Error(`Bad segment at ${row.surah}:${row.ayah}:${j + 1}`)
    }
  }
  if (previous?.surah === row.surah && previous.ayah + 1 === row.ayah) {
    if (previous.ayahEndMs !== row.ayahStartMs) {
      throw new Error(`Non-contiguous ayah boundary at ${row.surah}:${row.ayah}`)
    }
  }
}
if (allRows.length !== surahs.reduce((sum, s) => sum + s.numberOfAyahs, 0)) {
  throw new Error(`Expected 6236 ayah rows, got ${allRows.length}`)
}
writeFileSync(OUT, JSON.stringify(allRows))
console.log(`Wrote ${allRows.length} ayah timings to ${OUT.pathname}`)
