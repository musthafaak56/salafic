import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fallbackSurahs, RECITERS, surahAudioUrl, surahMode, rangeTiming } from '../src/lib/quran.js'
import { loadKaraoke, ayahWords } from '../src/lib/karaoke.js'

test('Idrees uses the matching complete-surah recording with word timings', async (t) => {
  assert.ok(RECITERS.some(r => r.id === 'Idrees'))
  assert.ok(surahMode('Idrees'))
  assert.deepEqual(rangeTiming('Idrees'), { pad: 0, lead: 0 })
  assert.equal(surahAudioUrl('Idrees', 67), 'https://cdn.mp3quran.net/audio/idrees-abkar/r1/067.mp3')

  const rows = JSON.parse(readFileSync(new URL('../public/data/timings-Idrees.json', import.meta.url)))
  let index = 0
  for (const { number, numberOfAyahs } of fallbackSurahs()) {
    const surahRows = rows.slice(index, index + numberOfAyahs)
    index += numberOfAyahs
    assert.equal(surahRows.length, numberOfAyahs, String(number))
    for (const [i, row] of surahRows.entries()) {
      const where = `${number}:${i + 1}`
      assert.equal(row.surah, number, where)
      assert.equal(row.ayah, i + 1, where)
      assert.ok(row.ayahEndMs > row.ayahStartMs, where)
      if (i > 0) assert.equal(row.ayahStartMs, surahRows[i - 1].ayahEndMs, where)
      const duration = row.ayahEndMs - row.ayahStartMs
      assert.ok(row.segments.length > 0, where)
      let previousStart = -1
      for (const [j, [w0, w1, start, end]] of row.segments.entries()) {
        assert.ok(w0 === j && w1 === j + 1, `${where}:${j + 1}`)
        assert.ok(start >= 0 && start >= previousStart && start < duration, `${where}:${j + 1}`)
        assert.ok(end > start && end <= duration, `${where}:${j + 1}`)
        previousStart = start
      }
    }
    if (number === 67) {
      assert.deepEqual(surahRows.slice(0, 3).map(v => v.ayahStartMs), [3753, 13160, 25308])
    }
  }
  assert.equal(index, rows.length)

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/data/timings-Idrees.json') return Response.json(rows)
    if (url === '/data/ml-words.json') return Response.json({})
    throw new Error(`Unexpected fetch: ${url}`)
  })
  const { timings, ml } = await loadKaraoke('Idrees', 67)
  const first = timings.find(row => row.surah === 67 && row.ayah === 1)
  const words = ayahWords(timings, ml, 67, 1, Array(first.segments.length).fill('كلمة').join(' '))
  assert.ok(words)
  assert.equal(words.ar.length, first.segments.length)
  assert.deepEqual(words.segs, first.segments)
  assert.equal(words.startMs, first.ayahStartMs)
  assert.equal(words.endMs, first.ayahEndMs)
})
