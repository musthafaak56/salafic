import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bestMatch, findPassage, followPassage, followSentence, rankPassages, words } from '../src/lib/khutba.js'
import khutba from '../src/data/khutba.json' with { type: 'json' }
import november from '../src/data/khutbas/2026-11-20.json' with { type: 'json' }

const ARABIC_LETTERS = 'ابتثجحخدذرزسشصضطظعغفقكلمنهوي'

function seeded(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
}

// Simulates far-field recognition: dropped words and single-letter slips.
function noisySpeech(text, next, { drop = 0.2, typo = 0.15 } = {}) {
  return words(text)
    .filter(() => next() > drop)
    .map((word) => {
      if (word.length < 4 || next() > typo) return word
      const position = 1 + Math.floor(next() * (word.length - 1))
      const kind = next()
      if (kind < 0.4) return word.slice(0, position) + word.slice(position + 1)
      if (kind < 0.8) {
        const replacement = ARABIC_LETTERS[Math.floor(next() * ARABIC_LETTERS.length)]
        return word.slice(0, position) + replacement + word.slice(position + 1)
      }
      return word.slice(0, position) + word[position] + word.slice(position)
    })
    .join(' ')
}

test('November 20 includes both khutbahs in sequence with matchable bilingual passages', () => {
  assert.equal(november.date, '2026-11-20')
  assert.deepEqual([...new Set(november.passages.map(p => p.part))], [1, 2])
  november.passages.forEach(({ ar, en, part }, i) => {
    assert.ok(en.trim() && ar.trim())
    assert.ok(!i || part >= november.passages[i - 1].part)
    assert.equal(findPassage(ar.split(' ').slice(0, 8).join(' '), november.passages), i)
  })
  assert.match(november.passages.at(-1).en, /establish the prayer/)
})

test('each prepared passage can be joined midway and has a translation', () => {
  khutba.passages.forEach(({ ar, en }, i) => {
    assert.ok(en.trim())
    assert.equal(findPassage(ar.split(' ').slice(-3).join(' '), khutba.passages), i)
  })
})

test('every committed khutba opening passage is matchable and translated', () => {
  const dir = fileURLToPath(new URL('../src/data/khutbas', import.meta.url))
  const files = readdirSync(dir).filter(file => file.endsWith('.json'))
  assert.ok(files.length >= 3)
  for (const file of files) {
    const edition = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    edition.passages.forEach(({ ar, en }, i) => {
      assert.ok(en.trim(), `${file} passage ${i + 1} needs a translation`)
      assert.equal(findPassage(ar.split(' ').slice(0, 8).join(' '), edition.passages), i, `${file} passage ${i + 1}`)
    })
  }
})

test('ignores vowel marks, alef variants, and unrelated speech', () => {
  assert.equal(findPassage('الَّذِي أَمَرَنَا بِالإِحْسَانِ', khutba.passages), 0)
  assert.equal(findPassage('من حسن الجوار كلام آخر', khutba.passages), -1)
  assert.equal(findPassage('من حسن', khutba.passages), -1)
})

test('does not jump on a phrase shared by two passages', () => {
  const lines = [{ ar: 'وفي هذا اليوم' }, { ar: 'وفي هذا اليوم نتحدث' }]
  assert.equal(findPassage(lines[0].ar, lines), -1)
  assert.equal(findPassage(lines[1].ar, lines), 1)
})

test('needs more than a common two-word phrase to match', () => {
  assert.equal(findPassage('الحمد لله رب العالمين الرحمن الرحيم', khutba.passages), -1)
})

test('tolerates dropped words and small recognition errors', () => {
  assert.equal(findPassage('الحمد لله الذي امرنه بالاحسان الي الجار', khutba.passages), 0)
  assert.equal(findPassage('الحمد لله الذي امرنا للاحسان الي الجار', khutba.passages), 0)
  assert.equal(findPassage('من حسن الجوار ان نسال عن الجار اذا مرض', khutba.passages), 1)
})

test('fuzzy matching finds every passage in the khutba through heavy noise', () => {
  const next = seeded(42)
  november.passages.forEach((passage, index) => {
    assert.equal(findPassage(noisySpeech(passage.ar, next), november.passages), index)
  })
})

test('uses alternate recognition hypotheses and reports the matching one', () => {
  const wrong = 'الحمد لله رب العالمين الرحمن الرحيم'
  const right = 'الحمد لله الذي أمرنا بالإحسان إلى الجار'
  const result = bestMatch([wrong, right], khutba.passages)
  assert.equal(result.index, 0)
  assert.equal(result.transcript, right)
  assert.equal(bestMatch([], khutba.passages).index, -1)
})

test('followPassage holds on weak or barely-better matches and moves on clear ones', () => {
  assert.equal(followPassage(null, 2), 2)
  assert.equal(followPassage({ index: -1, score: 3, scores: [3, 0] }, 0), 0)
  assert.equal(followPassage({ index: 1, score: 6, scores: [5.5, 6] }, 0), 0)
  assert.equal(followPassage({ index: 1, score: 6.5, scores: [5.5, 6.5] }, 0), 1)
  assert.equal(followPassage({ index: 0, score: 10, scores: [10, 0] }, 2), 0)
})

test('follows a clean stream across every passage boundary without skipping', () => {
  const passages = november.passages
  let current = -1
  passages.forEach((passage, index) => {
    const previous = index ? words(passages[index - 1].ar).slice(-4) : []
    const target = words(passage.ar)
    let switchedAt = 0
    for (let heard = 1; heard <= target.length; heard++) {
      const result = rankPassages([...previous, ...target.slice(0, heard)].join(' '), passages)
      const next = followPassage(result, current)
      if (next !== current) {
        assert.ok(next <= index, `skipped ahead of passage ${index}`)
        assert.equal(next, index)
        current = next
        if (!switchedAt) switchedAt = heard
      }
      if (!switchedAt) assert.ok(heard < 6, `did not reach passage ${index} quickly`)
    }
    assert.ok(switchedAt >= 3 && switchedAt <= 6, `passage ${index} switched after ${switchedAt} words`)
  })
  assert.equal(current, passages.length - 1)
})

test('follows every committed sentence pair sequentially without skipping ahead', () => {
  const dir = fileURLToPath(new URL('../src/data/khutbas', import.meta.url))
  for (const file of readdirSync(dir).filter(file => file.endsWith('.json'))) {
    const edition = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    const sentences = edition.passages.flatMap(passage => passage.sentences)
    assert.ok(sentences.length > edition.passages.length, `${file} needs sentence pairs`)
    sentences.forEach(sentence => {
      assert.ok(sentence.ar.trim() && sentence.en.trim(), `${file} has an empty sentence pair`)
    })
    let current = -1
    sentences.forEach((sentence, index) => {
      const previous = index ? words(sentences[index - 1].ar).slice(-4) : []
      const target = words(sentence.ar)
      let switched = false
      for (let heard = 1; heard <= target.length; heard++) {
        const result = rankPassages([...previous, ...target.slice(0, heard)].join(' '), sentences)
        const next = followSentence(result, current)
        assert.ok(next <= index, `${file} sentence ${index} skipped ahead`)
        if (next === index) {
          current = index
          switched = true
        }
      }
      assert.ok(switched, `${file} sentence ${index} never matched`)
    })
    assert.equal(current, sentences.length - 1, `${file} ended on the wrong sentence`)
  }
})

test('followSentence blocks distant jumps on weak gains but allows clear local and strong far moves', () => {
  const scores = Array(25).fill(0)
  scores[3] = 4.5
  assert.equal(followSentence({ index: 20, score: 7, scores: scores.map((score, i) => (i === 20 ? 7 : score)) }, 3), 3)
  assert.equal(followSentence({ index: 4, score: 7, scores: scores.map((score, i) => (i === 4 ? 7 : score)) }, 3), 4)
  assert.equal(followSentence({ index: 20, score: 11, scores: scores.map((score, i) => (i === 20 ? 11 : score)) }, 3), 20)
  assert.equal(followSentence({ index: -1, score: 0, scores: [] }, 3), 3)
})

test('recovers through a noisy stream without jumping ahead', () => {
  const passages = november.passages
  const next = seeded(7)
  const spoken = []
  passages.forEach((passage, index) => {
    words(passage.ar).forEach(word => spoken.push([index, word]))
  })
  let current = -1
  let heardCount = 0
  let correct = 0
  let wrong = 0
  const heard = []
  for (const [index, word] of spoken) {
    if (next() < 0.2) continue
    let recognized = word
    if (word.length >= 4 && next() < 0.15) {
      const position = 1 + Math.floor(next() * (word.length - 1))
      const replacement = ARABIC_LETTERS[Math.floor(next() * ARABIC_LETTERS.length)]
      recognized = word.slice(0, position) + replacement + word.slice(position + 1)
    }
    heard.push(recognized)
    if (heard.length > 40) heard.shift()
    heardCount++
    current = followPassage(rankPassages(heard.join(' '), passages), current)
    if (current === index) correct++
    else if (current > index) wrong++
  }
  assert.equal(wrong, 0)
  assert.equal(current, passages.length - 1)
  assert.ok(correct / heardCount > 0.6, `matched only ${Math.round((correct / heardCount) * 100)}%`)
})
