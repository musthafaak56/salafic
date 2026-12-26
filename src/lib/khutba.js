// Follows the imam through a prepared khutba by aligning recent speech
// against each passage. Browser speech recognition is noisy: it drops words,
// spells Arabic inconsistently, and revises its own interim results, so the
// matcher normalizes spelling, tolerates small errors, and answers with a
// ranked score rather than a single brittle phrase.

const MIN_SCORE = 4.5
const WINDOW = 14
const MATCH = 2
const MISMATCH = -1.5
const GAP = -1.5
const FUZZY = 0.72
const TRAILING_TOLERANCE = 0.5

// Vowel marks, tatweel, and Quranic annotation signs carry no sound here.
const MARKS = /[\p{M}\u0640\u06D6-\u06ED]/gu
const LETTERS = /[\u0621-\u063a\u0641-\u064a]+/g

function normalize(text) {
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

// Splits Arabic text into comparison words with spelling variants folded
// together (أ/إ/آ → ا, ى → ي, ة → ه, ؤ → و, ئ → ي, bare hamza dropped).
export function words(text) {
  return normalize(text).match(LETTERS) ?? []
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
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

function similarity(a, b) {
  if (a === b) return 1
  const longest = Math.max(a.length, b.length)
  // Short words only match exactly: a one-letter edit to "من" or "في" is a
  // different word, not a misrecognition.
  if (longest < 4) return 0
  if (longest - Math.min(a.length, b.length) > Math.max(1, Math.floor(longest * 0.3))) return 0
  const score = 1 - distance(a, b) / longest
  return score >= FUZZY ? score : 0
}

function pairScore(a, b) {
  const score = similarity(a, b)
  return score ? MATCH * score : MISMATCH
}

// Local (Smith–Waterman) alignment between the heard words and one passage.
// Both gaps and mismatches cost the same, so a run of unrelated words at the
// end cancels an old match; the best score ending on the last heard word wins.
// One trailing word may be forgiven because interim results often end with a
// half-heard word.
function passageScore(recent, line) {
  const m = line.length
  let prev = new Float64Array(m + 1)
  let cur = new Float64Array(m + 1)
  let last = 0
  let beforeLast = 0
  for (let i = 0; i < recent.length; i++) {
    let rowBest = 0
    for (let j = 1; j <= m; j++) {
      const value = Math.max(
        0,
        prev[j - 1] + pairScore(recent[i], line[j - 1]),
        prev[j] + GAP,
        cur[j - 1] + GAP,
      )
      cur[j] = value
      if (value > rowBest) rowBest = value
    }
    if (i === recent.length - 1) last = rowBest
    if (i === recent.length - 2) beforeLast = rowBest
    const swap = prev
    prev = cur
    cur = swap
    cur.fill(0)
  }
  return Math.max(last, beforeLast - TRAILING_TOLERANCE)
}

// Scores every passage against the most recent speech. `index` is -1 when no
// passage is clearly matched (too little evidence or a tie between passages);
// `scores` always holds the per-passage scores for the caller's own logic.
export function rankPassages(transcript, passages) {
  const recent = words(transcript).slice(-WINDOW)
  const scores = passages.map((passage) => {
    const line = words(passage?.ar ?? '')
    return recent.length && line.length ? passageScore(recent, line) : 0
  })
  let max = 0
  for (const score of scores) if (score > max) max = score
  if (max < MIN_SCORE) return { index: -1, score: max, scores }
  let winner = -1
  let ties = 0
  for (let i = 0; i < scores.length; i++) {
    if (Math.abs(scores[i] - max) < 1e-9) {
      winner = i
      ties++
    }
  }
  return { index: ties === 1 ? winner : -1, score: max, scores }
}

// Scores several candidate transcripts (speech recognition's alternative
// hypotheses) and keeps the best unambiguous match. `transcript` is the
// hypothesis that produced it, so callers can carry the validated wording
// into the next recognition session.
export function bestMatch(transcripts, passages) {
  let best = null
  for (const transcript of transcripts) {
    if (!transcript?.trim()) continue
    const result = { ...rankPassages(transcript, passages), transcript }
    if (!best) {
      best = result
      continue
    }
    const valid = result.index >= 0
    const bestValid = best.index >= 0
    if ((valid && !bestValid) || (valid === bestValid && result.score > best.score)) best = result
  }
  return best ?? { index: -1, score: 0, scores: passages.map(() => 0), transcript: '' }
}

// Decides whether a match should move the reader away from the passage it is
// already showing. Ambiguous or weak results hold position; a new passage
// must beat the current one by `margin` points, which absorbs a phrase shared
// with the passage just read or a single noisy hypothesis.
export function followPassage(result, current, margin = 1) {
  if (!result || result.index < 0) return current
  if (current < 0 || current >= result.scores.length) return result.index
  if (result.index === current) return current
  const currentScore = result.scores[current] ?? 0
  return result.score - currentScore >= margin ? result.index : current
}

// Sentence-level variant of followPassage. Short sentences can match a
// repeated phrase far away in the khutba, so a distant jump must clear a
// larger margin than a step to a neighbouring sentence.
export function followSentence(result, current, margin = 1, maxStep = 3, jumpMargin = 5) {
  if (!result || result.index < 0) return current
  if (current < 0 || current >= result.scores.length) return result.index
  if (result.index === current) return current
  const currentScore = result.scores[current] ?? 0
  const gain = result.score - currentScore
  if (gain < margin) return current
  if (Math.abs(result.index - current) > maxStep && gain < jumpMargin) return current
  return result.index
}

// Match only a recent phrase. Old speech must not keep moving the reader
// after the imam goes off script. Reject ties (common repeated phrases).
export function findPassage(transcript, passages) {
  return rankPassages(transcript, passages).index
}
