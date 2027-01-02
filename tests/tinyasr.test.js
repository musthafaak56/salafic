import test from 'node:test'
import assert from 'node:assert/strict'
import { tailWords, tinyAsrErrorInfo, tinyAsrModelForLang, wordsToText } from '../src/lib/tinyasr.js'

test('tailWords keeps the last four recognized words', () => {
  assert.equal(tailWords('', 4), '')
  assert.equal(tailWords('الحمد لله', 4), 'الحمد لله')
  assert.equal(tailWords('الحمد لله الكبير المتعال الرحيم', 4), 'لله الكبير المتعال الرحيم')
  assert.equal(tailWords('  one   two\nthree four five  ', 4), 'two three four five')
})

test('wordsToText joins tinyasr words and respects joined syllables', () => {
  assert.equal(wordsToText([]), '')
  assert.equal(wordsToText([{ text: 'الحمد' }, { text: 'لله' }]), 'الحمد لله')
  assert.equal(wordsToText([{ text: 'ខ្មែរ' }, { text: 'ភាសា', join: true }]), 'ខ្មែរភាសា')
  assert.equal(wordsToText([{ text: 'one' }, { text: 'two', join: true }, { text: 'three' }]), 'onetwo three')
})

test('tinyasr chooses the Arabic or English model from the language code', () => {
  assert.equal(tinyAsrModelForLang('ar-SA'), 'ar')
  assert.equal(tinyAsrModelForLang('ar-AE'), 'ar')
  assert.equal(tinyAsrModelForLang('ar'), 'ar')
  assert.equal(tinyAsrModelForLang('en-US'), 'en')
  assert.equal(tinyAsrModelForLang('en-GB'), 'en')
  assert.equal(tinyAsrModelForLang(''), 'ar')
})

test('tinyasr errors keep microphone issues local but allow fallback for engine failures', () => {
  const denied = tinyAsrErrorInfo(new Error('Permission denied'))
  assert.equal(denied.fallback, false)
  assert.match(denied.message, /Microphone access was denied/)

  const missing = tinyAsrErrorInfo(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' }))
  assert.equal(missing.fallback, false)
  assert.match(missing.message, /No microphone was found/)

  const network = tinyAsrErrorInfo(new Error('Failed to fetch'))
  assert.equal(network.fallback, true)
  assert.match(network.message, /Could not download the speech model/)

  const unpack = tinyAsrErrorInfo(new Error('DecompressionStream is not defined'))
  assert.equal(unpack.fallback, true)
  assert.match(unpack.message, /could not unpack/)

  const engine = tinyAsrErrorInfo(new Error('The speech engine stopped unexpectedly.'))
  assert.equal(engine.fallback, true)
  assert.match(engine.message, /speech engine stopped unexpectedly/)
})
