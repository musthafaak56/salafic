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
const ARABIC_PREFIXES = new Set(['و', 'ف', 'ب', 'ل', 'ك'])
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

// Speech recognition often writes an attached Arabic conjunction or preposition
// as a separate token ("و بين" instead of "وبين"). Fold those standalone
// prefixes back into the following word so either spelling compares equally.
function mergeArabicPrefixes(keys) {
  const merged = []
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]
    if (ARABIC_PREFIXES.has(key)) {
      if (index + 1 < keys.length) {
        keys[index + 1] = key + keys[index + 1]
      }
      continue
    }
    merged.push(key)
  }
  return merged
}

// Extracts comparison words from any speech transcript. Unlike tokenize(),
// this does not preserve display punctuation or spacing.
export function keysFromText(text, lang) {
  if (lang === 'ar') {
    return mergeArabicPrefixes(normalizeArabic(text).match(ARABIC_LETTERS) ?? [])
  }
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

// A leading Arabic conjunction or preposition can be dropped by recognition
// ("وبين" heard as "بين", "وما" heard as "ما"). Compare both the full words
// and their conjunction-stripped forms, but never strip a short word such as
// "في" that merely starts with the same letter.
function stripArabicPrefix(key) {
  if (key.length < 3) return key
  return key[0] === 'و' || key[0] === 'ف' ? key.slice(1) : key
}

export function keysMatch(heard, expected) {
  if (!heard || !expected) return false
  if (heard === expected || similarity(heard, expected) >= FUZZY_THRESHOLD) return true
  const heardBase = stripArabicPrefix(heard)
  const expectedBase = stripArabicPrefix(expected)
  if (heardBase !== heard && similarity(heardBase, expected) >= FUZZY_THRESHOLD) return true
  if (expectedBase !== expected && similarity(expectedBase, heard) >= FUZZY_THRESHOLD) return true
  if (heardBase !== heard && expectedBase !== expected) {
    return similarity(heardBase, expectedBase) >= FUZZY_THRESHOLD
  }
  return false
}

function recentRepeat(key, previous, target, progress) {
  if (previous && key === previous) return true
  for (let index = Math.max(0, progress - REPEAT_WINDOW); index < progress; index++) {
    if (keysMatch(key, target[index])) return true
  }
  return false
}

// Scores a transcript against the prayer starting from `baseline` (the count
// of words already confirmed before this recognition session). Progress
// advances through the next expected word. If the next word is missed but the
// following word is heard, that one skipped word is returned in `unclear`
// instead of stalling forever; it is never silently treated as confirmed.
// A trailing non-matching word sets `error`; saying the expected word
// afterwards clears it and moves forward.
export function scoreRecitation(target, baseline, transcript, lang) {
  const start = Math.min(Math.max(0, baseline), target.length)
  const heard = keysFromText(transcript, lang)
  let progress = start
  let matched = 0
  let error = false
  let wrongKey = ''
  let wrongCount = 0
  let previous = ''
  const unclear = []
  for (const key of heard) {
    if (progress >= target.length) break
    if (keysMatch(key, target[progress])) {
      progress += 1
      matched += 1
      error = false
      wrongKey = ''
    } else if (FILLERS.has(key)) {
      // Filler sounds and hesitations do not block progress.
    } else if (
      key.length >= 3
      && progress + 1 < target.length
      && keysMatch(key, target[progress + 1])
    ) {
      // One missed word followed by a clearly longer matched word: keep
      // moving, but mark the missed word as unclear so the reader can see it.
      unclear.push(progress)
      progress += 2
      matched += 1
      error = false
      wrongKey = ''
    } else if (recentRepeat(key, previous, target, progress)) {
      // Repeating a recently confirmed word is harmless.
    } else {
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
    unclear,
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
      || (score.progress === best.progress && score.error === best.error && score.wrongCount === best.wrongCount && score.unclear.length < best.unclear.length)
    if (better) best = score
  }
  return best ?? {
    progress: Math.min(Math.max(0, baseline), target.length),
    matched: 0,
    heard: 0,
    error: false,
    wrongKey: '',
    wrongCount: 0,
    unclear: [],
    complete: baseline >= target.length,
    transcript: '',
  }
}
