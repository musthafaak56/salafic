// Tracks a short prayer word by word. Browser speech recognition is noisy:
// it rewrites interim results, varies Arabic spelling, and occasionally drops
// or duplicates short words. Matching therefore stays anchored to the next
// expected word, folds harmless spelling variants, and never skips ahead.
//
// `baseline` is the number of words confirmed before the current recognition
// session began. A browser session can be re-evaluated from that anchor as
// interim results change without double-counting earlier final results.

const MARKS = /[\p{M}\u0640\u06D6-\u06ED]/gu
const ARABIC_LETTERS = /[\u0621-\u063a\u0641-\u064a]+/g
const LATIN_WORDS = /[a-z0-9]+/g
const ENGLISH_ALIASES = new Map([['oh', 'o']])
const FILLERS = new Set(['uh', 'um', 'erm', 'hmm', 'mm', 'ah', 'aah', 'ام', 'اه', 'هم', 'امم'])
const REPEAT_WINDOW = 4
const FUZZY_THRESHOLD = 0.75

export function normalizeArabic(text) {
  return String(text)
    .normalize('NFKC')
    .replace(MARKS, '')
    .replace(/[أإآٱٲٳ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '')
}

export function normalizeEnglish(text) {
  return String(text)
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[’']/g, '')
}

function englishKey(value) {
  const key = (normalizeEnglish(value).match(LATIN_WORDS) ?? []).join('')
  return ENGLISH_ALIASES.get(key) ?? key
}

function arabicKey(value) {
  return (normalizeArabic(value).match(ARABIC_LETTERS) ?? []).join('')
}

export function tokenKey(raw, lang) {
  return lang === 'ar' ? arabicKey(raw) : englishKey(raw)
}

// Extracts comparison words from any speech transcript. Unlike tokenize(),
// this does not preserve display punctuation or spacing.
export function keysFromText(text, lang) {
  if (lang === 'ar') return normalizeArabic(text).match(ARABIC_LETTERS) ?? []
  return (normalizeEnglish(text).match(LATIN_WORDS) ?? []).map(key => ENGLISH_ALIASES.get(key) ?? key)
}

// Splits a prayer into displayable word tokens. Standalone punctuation is
// folded into its neighbour so every display token has one comparable key.
export function tokenize(text, lang) {
  const parts = String(text).trim().split(/\s+/).filter(Boolean)
  const tokens = []
  let prefix = ''
  for (const part of parts) {
    const key = tokenKey(part, lang)
    if (!key) {
      if (tokens.length) tokens[tokens.length - 1].raw += ' ' + part
      else prefix += part + ' '
      continue
    }
    tokens.push({ raw: prefix + part, key })
    prefix = ''
  }
  if (prefix && tokens.length) tokens[tokens.length - 1].raw += ' ' + prefix.trim()
  return tokens
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
      diagonal = above
    }
  }
  return row[b.length]
}

export function similarity(a, b) {
  if (!a || !b) return 0
  if (a === b) return 1
  const longest = Math.max(a.length, b.length)
  // Short words only match exactly: one changed letter makes a different word.
  if (longest < 4) return 0
  const allowed = Math.max(1, Math.floor(longest * 0.25))
  if (Math.abs(a.length - b.length) > allowed) return 0
  const edits = distance(a, b)
  if (edits > allowed) return 0
  const score = 1 - edits / longest
  return score >= FUZZY_THRESHOLD ? score : 0
}

export function keysMatch(heard, expected) {
  return heard === expected || similarity(heard, expected) >= FUZZY_THRESHOLD
}

function harmless(key, previous, target, progress) {
  if (FILLERS.has(key)) return true
  if (previous && key === previous) return true
  for (let index = Math.max(0, progress - REPEAT_WINDOW); index < progress; index++) {
    if (keysMatch(key, target[index])) return true
  }
  return false
}

// Scores a transcript against the prayer starting from `baseline` (the count
// of words already confirmed before this recognition session). Progress only
// advances through the next expected word. A trailing non-matching word sets
// `error`; saying the expected word afterwards clears it and moves forward.
export function scoreRecitation(target, baseline, transcript, lang) {
  const start = Math.min(Math.max(0, baseline), target.length)
  const heard = keysFromText(transcript, lang)
  let progress = start
  let matched = 0
  let error = false
  let wrongKey = ''
  let wrongCount = 0
  let previous = ''
  for (const key of heard) {
    if (progress >= target.length) break
    if (keysMatch(key, target[progress])) {
      progress += 1
      matched += 1
      error = false
      wrongKey = ''
    } else if (!harmless(key, previous, target, progress)) {
      error = true
      wrongKey = key
      wrongCount += 1
    }
    previous = key
  }
  return {
    progress,
    matched,
    heard: heard.length,
    error,
    wrongKey,
    wrongCount,
    complete: progress >= target.length,
  }
}

// Picks the most useful recognition hypothesis: furthest progress first, then
// a clean transcript over one with an unmatched trailing word.
export function bestRecitation(target, baseline, transcripts, lang) {
  let best = null
  for (const transcript of transcripts) {
    if (!transcript?.trim() && best) continue
    const score = { ...scoreRecitation(target, baseline, transcript ?? '', lang), transcript: transcript ?? '' }
    if (!best) {
      best = score
      continue
    }
    const better = score.progress > best.progress
      || (score.progress === best.progress && best.error && !score.error)
      || (score.progress === best.progress && score.error === best.error && score.wrongCount < best.wrongCount)
    if (better) best = score
  }
  return best ?? {
    progress: Math.min(Math.max(0, baseline), target.length),
    matched: 0,
    heard: 0,
    error: false,
    wrongKey: '',
    wrongCount: 0,
    complete: baseline >= target.length,
    transcript: '',
  }
}
