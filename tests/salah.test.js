import test from 'node:test'
import assert from 'node:assert/strict'
import { salahCategories, salahPrayers } from '../src/data/salahPrayers.js'
import {
  bestRecitation,
  keysFromText,
  keysMatch,
  normalizeArabic,
  normalizeEnglish,
  scoreRecitation,
  similarity,
  tokenize,
} from '../src/lib/salahMatcher.js'

const opening = salahPrayers.find(prayer => prayer.id === 'allahumma-baid')
const wajjahtu = salahPrayers.find(prayer => prayer.id === 'wajjahtu-wajhiya')

function recitationOf(text, lang) {
  return tokenize(text, lang).map(token => token.key)
}

test('catalog starts with the two opening supplications', () => {
  assert.equal(salahCategories[0].id, 'opening')
  assert.deepEqual(salahCategories[0].prayers.map(prayer => prayer.id), ['allahumma-baid', 'wajjahtu-wajhiya'])
  assert.equal(salahPrayers.length, 2)
  const ids = new Set()
  for (const category of salahCategories) {
    assert.ok(category.title.trim() && category.arabicTitle.trim() && category.intro.trim())
    for (const prayer of category.prayers) {
      assert.ok(!ids.has(prayer.id), `duplicate prayer id: ${prayer.id}`)
      ids.add(prayer.id)
      assert.ok(prayer.label.trim() && prayer.summary.trim() && prayer.source.trim())
      assert.match(prayer.ar, /[\u0621-\u064a]/)
      assert.match(prayer.en, /[A-Za-z]/)
      assert.ok(prayer.ar.includes('اللَّهُمَّ') || prayer.ar.includes('وَجَّهْتُ'))
    }
  }
})

test('tokenize preserves display words while supplying normalized keys', () => {
  const arabic = tokenize('اللَّهُمَّ بَاعِدْ بَيْنِي، وَبَيْنَ خَطَايَايَ.', 'ar')
  assert.deepEqual(arabic.map(token => token.key), ['اللهم', 'باعد', 'بيني', 'وبين', 'خطاياي'])
  assert.equal(arabic[2].raw, 'بَيْنِي،')
  assert.equal(arabic.at(-1).raw, 'خَطَايَايَ.')

  const english = tokenize('O Allah, distance me — from my sins!', 'en')
  assert.deepEqual(english.map(token => token.key), ['o', 'allah', 'distance', 'me', 'from', 'my', 'sins'])
  assert.equal(english[1].raw, 'Allah,')
  assert.equal(english[3].raw, 'me —')
})

test('normalization folds Arabic letter variants and English case and punctuation', () => {
  assert.equal(normalizeArabic('إِنَّ الصَّلَاةَ وَصَلَاتِي'), 'ان الصلاه وصلاتي')
  assert.equal(keysFromText('أَنَا مِنَ الْمُشْرِكِينَ؟', 'ar').join(' '), 'انا من المشركين')
  assert.equal(normalizeEnglish('O Allah, purify me!'), 'o allah, purify me!')
  assert.deepEqual(keysFromText('Oh Allah — purify me!', 'en'), ['o', 'allah', 'purify', 'me'])
  assert.equal(keysMatch('اللهم', 'اللهم'), true)
  assert.equal(similarity('باعد', 'بعد') >= 0.75, true)
  assert.equal(similarity('من', 'عن'), 0)
})

test('split, attached, and dropped Arabic conjunctions still match', () => {
  assert.equal(keysFromText('اللهم باعد بيني و بين خطاياي', 'ar').join(' '), 'اللهم باعد بيني وبين خطاياي')
  assert.equal(keysMatch('بين', 'وبين'), true)
  assert.equal(keysMatch('ما', 'وما'), true)
  assert.equal(keysMatch('في', 'في'), true)
  const target = ['اللهم', 'باعد', 'بيني', 'وبين', 'خطاياي']
  assert.equal(scoreRecitation(target, 0, 'اللهم باعد بيني و بين خطاياي', 'ar').progress, 5)
  assert.equal(scoreRecitation(target, 0, 'اللهم باعد بيني بين خطاياي', 'ar').progress, 5)
  const stalled = scoreRecitation(target, 0, 'اللهم باعد بيني وما', 'ar')
  assert.equal(stalled.progress, 3)
  assert.equal(stalled.error, true)
})

test('both full Arabic and English recitations complete from the beginning', () => {
  for (const prayer of salahPrayers) {
    for (const lang of ['ar', 'en']) {
      const target = recitationOf(prayer[lang], lang)
      assert.ok(target.length > 20, `${prayer.id} ${lang} should have a full text`)
      const transcript = lang === 'ar' ? normalizeArabic(prayer.ar) : normalizeEnglish(prayer.en)
      const score = scoreRecitation(target, 0, transcript, lang)
      assert.equal(score.complete, true, `${prayer.id} ${lang} completes`)
      assert.equal(score.progress, target.length)
      assert.equal(score.error, false)
    }
  }
})

test('vowel marks, spelling variants and English punctuation do not block progress', () => {
  const arabic = recitationOf(opening.ar, 'ar')
  const spokenArabic = 'اللهم باعد بيني وبين خطاياي كما باعدت بين المشرق والمغرب اللهم نقني من الخطايا كما ينقى الثوب الابيض من الدنس اللهم اغسلني من الخطايا بالثلج والماء والبرد'
  const score = scoreRecitation(arabic, 0, spokenArabic, 'ar')
  assert.equal(score.complete, true)
  assert.equal(score.error, false)

  const english = recitationOf(opening.en, 'en')
  const scoreEnglish = scoreRecitation(english, 0, 'oh ALLAH distance me from my sins, as you have distanced the east from the west!', 'en')
  const prefix = recitationOf('O Allah, distance me from my sins as You have distanced the East from the West', 'en')
  assert.equal(prefix.length, 16)
  assert.equal(scoreEnglish.progress, 16)
  assert.equal(scoreEnglish.error, false)
})

test('wrong trailing speech alerts without advancing, then correct speech resumes', () => {
  const target = recitationOf(opening.ar, 'ar')
  const first = scoreRecitation(target, 0, 'اللهم باعد بيني يا قوم', 'ar')
  assert.equal(first.progress, 3)
  assert.equal(first.error, true)
  assert.equal(first.wrongKey, 'قوم')
  assert.equal(first.complete, false)

  const corrected = scoreRecitation(target, 3, 'وبين خطاياي كما باعدت', 'ar')
  assert.equal(corrected.progress, 7)
  assert.equal(corrected.error, false)
  assert.equal(corrected.complete, false)
})

test('saying the right words after a wrong word clears the error in the same phrase', () => {
  const target = recitationOf(opening.en, 'en')
  const score = scoreRecitation(target, 0, 'O Allah please distance me,', 'en')
  assert.equal(score.progress, 4)
  assert.equal(score.error, false)
  assert.equal(score.wrongCount, 1)

  const wrongAgain = scoreRecitation(target, 4, 'banana', 'en')
  assert.equal(wrongAgain.progress, 4)
  assert.equal(wrongAgain.error, true)
  assert.equal(wrongAgain.wrongKey, 'banana')
})

test('one skipped word is marked unclear while later words still advance', () => {
  const target = ['اللهم', 'باعد', 'بيني', 'وبين', 'خطاياي']
  const skipped = scoreRecitation(target, 0, 'اللهم بيني وبين خطاياي', 'ar')
  assert.equal(skipped.progress, 5)
  assert.equal(skipped.matched, 4)
  assert.deepEqual(skipped.unclear, [1])
  assert.equal(skipped.error, false)
  assert.equal(skipped.complete, true)

  const recovered = scoreRecitation(target, 1, 'باعد بيني وبين خطاياي', 'ar')
  assert.equal(recovered.progress, 5)
  assert.equal(recovered.complete, true)

  const openingTarget = recitationOf(opening.ar, 'ar')
  const skippedVariant = scoreRecitation(
    openingTarget,
    0,
    'اللهم باعد بيني وبين خطاياي كما بين المشرق',
    'ar',
  )
  assert.equal(skippedVariant.progress, 9)
  assert.deepEqual(skippedVariant.unclear, [6])
  assert.equal(skippedVariant.error, false)

  const resumed = scoreRecitation(openingTarget, 5, 'كما بين المشرق', 'ar')
  assert.equal(resumed.progress, 9)
  assert.deepEqual(resumed.unclear, [6])
  assert.equal(resumed.error, false)
})

test('a short accidental word does not skip a longer unmatched word', () => {
  const target = recitationOf(opening.en, 'en')
  const short = scoreRecitation(target, 0, 'o allah me', 'en')
  assert.equal(short.progress, 2)
  assert.equal(short.error, true)
  assert.deepEqual(short.unclear, [])

  const arabic = ['اللهم', 'باعد', 'بيني', 'وبين']
  const far = scoreRecitation(arabic, 0, 'اللهم كلام', 'ar')
  assert.equal(far.progress, 1)
  assert.equal(far.error, true)
  assert.deepEqual(far.unclear, [])
})

test('repeating completed words or hesitating is treated as harmless', () => {
  const target = ['اللهم', 'باعد', 'بيني', 'وبين', 'خطاياي']
  const repeated = scoreRecitation(target, 2, 'باعد بيني أم وبين خطاياي', 'ar')
  assert.equal(repeated.progress, 5)
  assert.equal(repeated.error, false)
  assert.equal(repeated.wrongCount, 0)

  const english = ['o', 'allah', 'distance', 'me']
  const stuttered = scoreRecitation(english, 2, 'distance, uh distance me', 'en')
  assert.equal(stuttered.progress, 4)
  assert.equal(stuttered.error, false)
})

test('bestRecitation prefers further clean progress over noisy alternatives', () => {
  const target = ['اللهم', 'باعد', 'بيني', 'وبين']
  const best = bestRecitation(target, 0, ['اللهم كلام', 'اللهم باعد بيني', 'اللهم باعد شيء'], 'ar')
  assert.equal(best.progress, 3)
  assert.equal(best.error, false)
  assert.equal(best.transcript, 'اللهم باعد بيني')

  const trailing = bestRecitation(target, 0, ['اللهم باعد', 'اللهم باعد بيني شيء'], 'ar')
  assert.equal(trailing.progress, 3)
  assert.equal(trailing.error, true)
  assert.equal(trailing.transcript, 'اللهم باعد بيني شيء')

  const skipped = bestRecitation(target, 0, ['اللهم بيني وبين'], 'ar')
  assert.equal(skipped.progress, 4)
  assert.equal(skipped.error, false)
  assert.deepEqual(skipped.unclear, [1])
})

test('a confirmed baseline resumes a later recognition session without repeating earlier words', () => {
  const target = recitationOf(wajjahtu.ar, 'ar')
  const firstWords = target.slice(0, 10).join(' ')
  const first = scoreRecitation(target, 0, firstWords, 'ar')
  assert.equal(first.progress, 10)
  const rest = normalizeArabic(wajjahtu.ar).split(' ').slice(10).join(' ')
  const second = scoreRecitation(target, first.progress, rest, 'ar')
  assert.equal(second.progress, target.length)
  assert.equal(second.complete, true)
  assert.equal(second.error, false)
})
