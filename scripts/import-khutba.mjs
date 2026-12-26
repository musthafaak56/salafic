// Import UAE Awqaf Friday khutbas from Islamic Network's public mirror.
// API and DOCX responses do not send CORS headers, so editions are fetched at
// import time and committed as static JSON files.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const API_BASE = 'https://sermons.islamic.network/api/uae-awqaf'
const DEFAULT_OUT_DIR = fileURLToPath(new URL('../src/data/khutbas', import.meta.url))

const ARABIC_DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g
const ARABIC_LETTERS = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/
const ARABIC_RUN = /[﴿﴾\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFE70-\uFEFF]+(?:\s+[﴿﴾\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFE70-\uFEFF]+)*/g
const ARABIC_SECTION = /^الخطبة\s+(?:الأولى|الاولى|الثانية)\s*:?$/
const ARABIC_FIRST_SECTION = /^الخطبة\s+(?:الأولى|الاولى)\s*:?$/
const ENGLISH_SECTION = /^(?:The\s+)?(First|Second)\s+Khutbah\s*:?$/i

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXml(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[entity] ?? match
  })
}

// Minimal ZIP reader for the XML parts stored in a DOCX file.
export function readZipEntries(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('Not a ZIP/DOCX file: missing central directory')
  const count = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)
  const entries = new Map()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP central directory entry')
    const method = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const newsize = buf.readUInt32LE(offset + 24)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen)
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Invalid ZIP local entry for ${name}`)
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const compressed = buf.subarray(dataStart, dataStart + compressedSize)
    let data
    if (method === 0) data = Buffer.from(compressed)
    else if (method === 8) data = inflateRawSync(compressed)
    else throw new Error(`Unsupported ZIP compression method ${method} for ${name}`)
    if (data.length !== newsize) throw new Error(`Unexpected size for ${name}`)
    entries.set(name, data)
    offset += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

export function extractDocxParagraphs(buffer) {
  const entries = readZipEntries(buffer)
  const document = entries.get('word/document.xml')
  if (!document) throw new Error('DOCX is missing word/document.xml')
  const xml = document.toString('utf8')
  const paragraphs = []
  for (const match of xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    let text = ''
    for (const part of match[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/?>|<w:br\b[^>]*\/?>|<w:cr\b[^>]*\/?>/g)) {
      text += part[1] !== undefined ? decodeXml(part[1]) : ' '
    }
    text = text.replace(/\s+/g, ' ').trim()
    if (text) paragraphs.push(text)
  }
  return paragraphs
}

export function readDocxTitle(buffer) {
  const entries = readZipEntries(buffer)
  const core = entries.get('docProps/core.xml')
  if (!core) return ''
  const match = core.toString('utf8').match(/<dc:title(?:\s[^>]*)?>([\s\S]*?)<\/dc:title>/i)
  if (!match) return ''
  return decodeXml(match[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

export function normalizeArabic(raw) {
  return raw
    .replace(ARABIC_DIACRITICS, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s*\*\s*/g, ' ﴾ ﴿ ')
    .replace(/"([^"]*)"/g, '«$1»')
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeEnglish(raw) {
  return raw
    .replace(ARABIC_RUN, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim()
}

function sectionId(text, language) {
  if (language === 'ar') {
    if (!ARABIC_SECTION.test(text)) return 0
    return ARABIC_FIRST_SECTION.test(text) ? 1 : 2
  }
  const match = text.match(ENGLISH_SECTION)
  if (!match) return 0
  return /^first$/i.test(match[1]) ? 1 : 2
}

export function splitSections(paragraphs, language) {
  const preamble = []
  const parts = { 1: [], 2: [] }
  let part = 0
  let sawSecond = false
  for (const paragraph of paragraphs) {
    const id = sectionId(paragraph, language)
    if (id) {
      part = id
      if (id === 2) sawSecond = true
      continue
    }
    if (!part) preamble.push(paragraph)
    else parts[part].push(paragraph)
  }
  if (!parts[1].length) throw new Error(`No "${language === 'ar' ? 'الخطبة الأولى' : 'The First Khutbah'}" section found`)
  if (!sawSecond || !parts[2].length) throw new Error(`No "${language === 'ar' ? 'الخطبة الثانية' : 'The Second Khutbah'}" section found`)
  return { preamble, parts }
}

function arabicTitleFrom(arabicRaw, preamble, metadataTitle) {
  const bodyHeading = preamble.find((text) => {
    const raw = arabicRaw.find(paragraph => normalizeArabic(paragraph) === text) ?? text
    return ARABIC_LETTERS.test(text) && !/^بسم\s+الله/i.test(raw)
  })
  for (const candidate of [bodyHeading, normalizeArabic(metadataTitle)]) {
    const title = normalizeArabic(candidate ?? '')
    if (title && ARABIC_LETTERS.test(title)) return title
  }
  return 'خطبة الجمعة'
}

export function mergeEnglishParagraphs(paragraphs) {
  const merged = []
  let current = ''
  const incomplete = text => /[:;,]\s*$/.test(text) || !/[.!?…”"’)]\s*$/.test(text)
  for (const paragraph of paragraphs) {
    if (!current) { current = paragraph; continue }
    if (incomplete(current) || (/[.]\s*$/.test(current) && /^[“"«]/.test(paragraph))) {
      current = `${current} ${paragraph}`
    } else {
      merged.push(current)
      current = paragraph
    }
  }
  if (current) merged.push(current)
  return merged
}

export function splitArabicSentences(text) {
  return text.split(/(?<=[.!؟؛])\s+/u).map(sentence => sentence.trim()).filter(Boolean)
}

export function splitEnglishSentences(text) {
  const sentences = []
  const boundary = /[.!?][”’"')]*/g
  let start = 0
  let match
  while ((match = boundary.exec(text))) {
    const before = text.slice(start, match.index + 1)
    if (/\b(?:no|p|pp|vol|ed|trans|e\.g|i\.e|al|Mr|Dr|St)\.$/i.test(before)) continue
    if (/(?:^|\s)[A-Z]\.$/.test(before)) continue
    let end = match.index + match[0].length
    if (end < text.length && !/\s/.test(text[end])) continue
    // A parenthetical reference right after the full stop belongs to the
    // sentence that just ended, not to the next sentence.
    const rest = text.slice(end)
    const citation = rest.match(/^\s+(\([^()]{1,120}\))(?=\s|$)/)
    if (citation) end += citation[0].length
    const piece = text.slice(start, end).trim()
    if (piece) sentences.push(piece)
    start = end
    boundary.lastIndex = start
  }
  if (start < text.length) {
    const piece = text.slice(start).trim()
    if (piece) sentences.push(piece)
  }
  return sentences.filter(Boolean)
}

function wordCount(text) {
  return text.trim().split(/\s+/).filter(Boolean).length
}

function alignmentWordCount(text) {
  return wordCount(text.replace(/\([^()]*\)/g, ' '))
}

function proportionalGroups(arabicUnits, englishUnits) {
  const aw = arabicUnits.map(wordCount)
  const ew = englishUnits.map(wordCount)
  const totalA = aw.reduce((sum, n) => sum + n, 0)
  const totalE = ew.reduce((sum, n) => sum + n, 0)
  const count = Math.max(1, Math.min(arabicUnits.length, englishUnits.length))
  const cut = (weights, total) => {
    const cuts = [0]
    let cursor = 0
    let seen = 0
    for (let g = 1; g < count; g++) {
      const target = total * g / count
      while (cursor < weights.length - 1 && seen < target) {
        seen += weights[cursor]
        cursor += 1
      }
      const last = cuts.at(-1)
      cuts.push(Math.max(last + 1, Math.min(cursor, weights.length - (count - g))))
    }
    cuts.push(weights.length)
    return cuts
  }
  const aCuts = cut(aw, totalA)
  const eCuts = cut(ew, totalE)
  const blocks = []
  for (let g = 0; g < count; g++) {
    blocks.push({
      ar: arabicUnits.slice(aCuts[g], aCuts[g + 1]).join(' '),
      en: englishUnits.slice(eCuts[g], eCuts[g + 1]).join(' '),
    })
  }
  return blocks
}

// Length-based unit alignment (Gale-Church style). Official Arabic and English
// editions split the same passage into different sentence/paragraph counts.
// Arabic is supplied as sentence-sized units and English as merged paragraphs,
// so mostly-one-to-one steps plus one-sided merges keep semantic boundaries.
export function alignSentences(arabicUnits, englishUnits) {
  const aWords = arabicUnits.map(wordCount)
  const eWords = englishUnits.map(wordCount)
  const totalA = aWords.reduce((sum, n) => sum + n, 0)
  const totalE = eWords.reduce((sum, n) => sum + n, 0)
  const ratio = Math.min(3, Math.max(0.4, totalE / Math.max(1, totalA)))
  const n = arabicUnits.length
  const m = englishUnits.length
  const aPrefix = [0]
  const ePrefix = [0]
  for (const nWords of aWords) aPrefix.push(aPrefix.at(-1) + nWords)
  for (const nWords of eWords) ePrefix.push(ePrefix.at(-1) + nWords)
  const steps = [[1, 1], [2, 2]]
  for (let di = 2; di <= 12; di++) steps.push([di, 1])
  for (let dj = 2; dj <= 6; dj++) steps.push([1, dj])
  const inf = Number.POSITIVE_INFINITY
  const cost = Array.from({ length: n + 1 }, () => Array(m + 1).fill(inf))
  const back = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null))
  cost[0][0] = 0
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (!Number.isFinite(cost[i][j])) continue
      for (const [di, dj] of steps) {
        const ni = i + di
        const nj = j + dj
        if (ni > n || nj > m) continue
        const ar = aPrefix[ni] - aPrefix[i]
        const en = ePrefix[nj] - ePrefix[j]
        const expected = ar * ratio
        const mismatch = (en - expected) ** 2 / Math.max(1, expected + en)
        const next = cost[i][j] + mismatch + 0.04 * (di + dj - 2)
        if (next < cost[ni][nj]) {
          cost[ni][nj] = next
          back[ni][nj] = [i, j]
        }
      }
    }
  }
  let blocks
  if (!Number.isFinite(cost[n][m])) {
    blocks = proportionalGroups(arabicUnits, englishUnits)
  } else {
    blocks = []
    let i = n
    let j = m
    while (i > 0 || j > 0) {
      const [pi, pj] = back[i][j]
      blocks.push({
        ar: arabicUnits.slice(pi, i).join(' '),
        en: englishUnits.slice(pj, j).join(' '),
      })
      i = pi
      j = pj
    }
    blocks.reverse()
  }
  const tidy = block => ({
    ar: block.ar.replace(/\s+/g, ' ').trim(),
    en: block.en.replace(/\s+/g, ' ').trim(),
  })
  const result = blocks.map(tidy)
  // Attach very short fragments to their nearest neighbour.
  for (let index = 0; index < result.length; index++) {
    const block = result[index]
    if (Math.min(wordCount(block.ar), wordCount(block.en)) >= 8 || result.length === 1) continue
    if (index === 0) {
      result[1] = tidy({ ar: `${block.ar} ${result[1].ar}`, en: `${block.en} ${result[1].en}` })
      result.splice(0, 1)
      index -= 1
    } else {
      result[index - 1] = tidy({
        ar: `${result[index - 1].ar} ${block.ar}`,
        en: `${result[index - 1].en} ${block.en}`,
      })
      result.splice(index, 1)
      index -= 1
    }
  }
  return result
}

// Splits a passage into sentence pairs for line-by-line live following.
// Arabic is cut at sentence punctuation and commas (so every unit is a
// readable clause), English at sentence boundaries. Monotonic DP alignment
// groups clauses into matching sentences by relative length.
export function splitArabicClauses(text) {
  const units = []
  let cursor = 0
  while (cursor < text.length) {
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++
    if (cursor >= text.length) break
    const start = cursor
    let end = text.length
    for (let j = cursor; j < text.length; j++) {
      if (!/[.!؟؛،]/.test(text[j])) continue
      let k = j + 1
      while (k < text.length && /[»”"')]/.test(text[k])) k++
      if (k < text.length && !/\s/.test(text[k])) continue
      end = k
      break
    }
    const raw = text.slice(start, end).trim()
    if (raw) units.push({ start, end, text: raw })
    cursor = end
  }
  return units
}

export function alignPassageSentences(arText, enText) {
  const arabic = splitArabicClauses(arText)
  const english = splitEnglishSentences(enText)
  const n = arabic.length
  const m = english.length
  if (!n || !m) return [{ ar: arText.trim(), en: enText.trim() }]
  const aPrefix = [0]
  const ePrefix = [0]
  for (const unit of arabic) aPrefix.push(aPrefix.at(-1) + alignmentWordCount(unit.text))
  for (const unit of english) ePrefix.push(ePrefix.at(-1) + alignmentWordCount(unit))
  const totalA = aPrefix[n]
  const totalE = ePrefix[m]
  const ratio = Math.min(3, Math.max(0.4, totalE / Math.max(1, totalA)))
  const MAX_A = 12
  const MAX_E = 8
  const inf = Number.POSITIVE_INFINITY
  const cost = Array.from({ length: n + 1 }, () => Array(m + 1).fill(inf))
  const back = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null))
  cost[0][0] = 0
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (!Number.isFinite(cost[i][j])) continue
      for (let di = 1; di <= MAX_A && i + di <= n; di++) {
        for (let dj = 1; dj <= MAX_E && j + dj <= m; dj++) {
          const ar = aPrefix[i + di] - aPrefix[i]
          const en = ePrefix[j + dj] - ePrefix[j]
          const expected = ar * ratio
          const mismatch = (en - expected) ** 2 / Math.max(1, expected + en)
          const penalty = 0.35 * (di - 1 + dj - 1) + 0.3 * (di - 1) * (dj - 1)
          const next = cost[i][j] + mismatch + penalty
          if (next < cost[i + di][j + dj]) {
            cost[i + di][j + dj] = next
            back[i + di][j + dj] = [i, j]
          }
        }
      }
    }
  }
  if (!Number.isFinite(cost[n][m])) return [{ ar: arText.trim(), en: enText.trim() }]
  const blocks = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    const previous = back[i][j]
    if (!previous) return [{ ar: arText.trim(), en: enText.trim() }]
    const [pi, pj] = previous
    const ar = arText.slice(arabic[pi].start, arabic[i - 1].end).replace(/\s+/g, ' ').trim()
    const en = english.slice(pj, j).join(' ').replace(/\s+/g, ' ').trim()
    blocks.push({ ar, en })
    i = pi
    j = pj
  }
  blocks.reverse()
  let pairs = blocks
    .map(block => ({
      ar: tidyArabicSentence(block.ar),
      en: block.en,
    }))
    .filter(block => block.ar && block.en)
  // Tiny sentences are hard to follow with speech recognition (and read as
  // fragments), so fold them into the following sentence, or the previous one
  // at the end of a passage.
  for (let index = 0; index < pairs.length && pairs.length > 1; index++) {
    const pair = pairs[index]
    if (wordCount(pair.ar) > 3 && wordCount(pair.en) > 5) continue
    if (index < pairs.length - 1) {
      pairs[index + 1] = {
        ar: joinArabicSentences(pair.ar, pairs[index + 1].ar),
        en: `${pair.en} ${pairs[index + 1].en}`.replace(/\s+/g, ' ').trim(),
      }
      pairs.splice(index, 1)
      index -= 1
    } else {
      pairs[index - 1] = {
        ar: joinArabicSentences(pairs[index - 1].ar, pair.ar),
        en: `${pairs[index - 1].en} ${pair.en}`.replace(/\s+/g, ' ').trim(),
      }
      pairs.splice(index, 1)
      index -= 1
    }
  }
  return pairs
}

function tidyArabicSentence(text) {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (/[.!؟]$/u.test(cleaned)) return cleaned
  if (/[،؛]$/u.test(cleaned)) return cleaned.slice(0, -1) + '.'
  return cleaned
}

function joinArabicSentences(first, second) {
  const left = /[.!؟]$/u.test(first) ? first : first.replace(/[،؛]?$/u, '.')
  return `${left} ${second}`.replace(/\s+/g, ' ').trim()
}

export function validateEdition(data, source = 'edition') {
  const fail = message => { throw new Error(`${source}: ${message}`) }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('expected an object')
  const { date, title, arabicTitle, passages } = data
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('date must be YYYY-MM-DD')
  const parsedDate = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) fail(`invalid date ${date}`)
  if (typeof title !== 'string' || !title.trim()) fail('missing English title')
  if (typeof arabicTitle !== 'string' || !ARABIC_LETTERS.test(arabicTitle)) fail('missing Arabic title')
  if (!Array.isArray(passages) || passages.length < 2) fail('needs at least two passages')
  let previousPart = 1
  let sawPartTwo = false
  passages.forEach((passage, index) => {
    const at = `passage ${index + 1}`
    if (!passage || (passage.part !== 1 && passage.part !== 2)) fail(`${at} must be part 1 or 2`)
    if (passage.part < previousPart) fail(`${at} is out of order`)
    if (passage.part === 2) sawPartTwo = true
    previousPart = passage.part
    if (typeof passage.ar !== 'string' || !passage.ar.trim() || !ARABIC_LETTERS.test(passage.ar)) fail(`${at} is missing Arabic`)
    if (typeof passage.en !== 'string' || !passage.en.trim() || !/[A-Za-z]/.test(passage.en)) fail(`${at} is missing English`)
    if (!Array.isArray(passage.sentences) || !passage.sentences.length) fail(`${at} needs sentence pairs`)
    passage.sentences.forEach((sentence, sentenceIndex) => {
      const where = `${at} sentence ${sentenceIndex + 1}`
      if (!sentence || typeof sentence.ar !== 'string' || !ARABIC_LETTERS.test(sentence.ar)) fail(`${where} is missing Arabic`)
      if (typeof sentence.en !== 'string' || !/[A-Za-z]/.test(sentence.en)) fail(`${where} is missing English`)
    })
    const sentenceAr = passage.sentences.map(sentence => sentence.ar).join(' ')
    const sentenceEn = passage.sentences.map(sentence => sentence.en).join(' ')
    const arTokens = text => text.match(/[\u0621-\u063A\u0641-\u064A\u066E-\u06D3]+/g) ?? []
    const enTokens = text => text.toLowerCase().match(/[a-z0-9]+/g) ?? []
    if (arTokens(sentenceAr).join(' ') !== arTokens(passage.ar).join(' ')) fail(`${at} sentence Arabic does not cover the passage`)
    if (enTokens(sentenceEn).join(' ') !== enTokens(passage.en).join(' ')) fail(`${at} sentence English does not cover the passage`)
  })
  if (passages[0].part !== 1) fail('must start with part 1')
  if (!sawPartTwo) fail('must include part 2')
  return data
}

// Build a best-effort bilingual draft from the official Arabic and English DOCX files.
// Alignment uses sentence/paragraph length heuristics, so drafts must be reviewed by a person.
export function buildDraft({ date, title, arabicDoc, englishDoc }) {
  const arabicRaw = extractDocxParagraphs(arabicDoc)
  const englishRaw = extractDocxParagraphs(englishDoc)
  const arabicParagraphs = arabicRaw.map(normalizeArabic).filter(Boolean)
  const englishParagraphs = englishRaw.map(normalizeEnglish).filter(Boolean)
  if (!arabicRaw.length || !englishRaw.length) throw new Error('DOCX files contain no paragraphs')
  const arabicSections = splitSections(arabicParagraphs, 'ar')
  const englishSections = splitSections(englishParagraphs, 'en')
  const arabicTitle = arabicTitleFrom(arabicRaw, arabicSections.preamble, readDocxTitle(arabicDoc))
  const englishTitle = (title || '').trim() || englishSections.preamble[0] || ''
  const passages = []
  for (const part of [1, 2]) {
    const arabicSentences = arabicSections.parts[part].flatMap(splitArabicSentences)
    const englishParagraphs = mergeEnglishParagraphs(englishSections.parts[part])
    if (!arabicSentences.length || !englishParagraphs.length) {
      throw new Error(`Part ${part} is missing Arabic or English text`)
    }
    for (const block of alignSentences(arabicSentences, englishParagraphs)) {
      passages.push({ part, ar: block.ar, en: block.en, sentences: alignPassageSentences(block.ar, block.en) })
    }
  }
  return validateEdition({ date, title: englishTitle, arabicTitle, passages })
}

function sermonDate(sermon) {
  return sermon?.date?.iso8601?.slice(0, 10) ?? ''
}

function docUrl(sermon, language) {
  const edition = sermon?.editions?.find(item => item.language === language && /^docx?$/i.test(item.format ?? ''))
  if (!edition?.url) throw new Error(`${sermonDate(sermon) || 'sermon'} is missing the ${language} DOCX edition`)
  return edition.url
}

async function fetchResponse(url) {
  let lastError
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { headers: { 'user-agent': 'salafic-khutba-import/1.0' } })
      if (response.status === 404) return response
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
      return response
    } catch (error) {
      lastError = error
      if (attempt < 3) await new Promise(resolveDelay => setTimeout(resolveDelay, attempt * 500))
    }
  }
  throw lastError
}

async function sermonsForMonth(year, month) {
  const url = `${API_BASE}/${year}/${String(month).padStart(2, '0')}/friday.json`
  const response = await fetchResponse(url)
  if (response.status === 404) return []
  const data = await response.json()
  return Array.isArray(data.sermons) ? data.sermons : []
}

async function findSermon(date) {
  const [year, month] = date.split('-').map(Number)
  const sermons = await sermonsForMonth(year, month)
  const sermon = sermons.find(item => sermonDate(item) === date)
  if (!sermon) throw new Error(`No UAE Friday khutba found for ${date}`)
  return sermon
}

async function findLatestSermon() {
  const now = new Date()
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  for (let attempt = 0; attempt < 4; attempt++) {
    const sermons = await sermonsForMonth(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1)
    if (sermons.length) {
      return [...sermons].sort((a, b) => sermonDate(a).localeCompare(sermonDate(b))).at(-1)
    }
    cursor.setUTCMonth(cursor.getUTCMonth() - 1)
  }
  throw new Error('No UAE Friday khutba found in the last four months')
}

async function downloadDocx(url) {
  const response = await fetchResponse(url)
  if (response.status === 404) throw new Error(`DOCX not found: ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

function usage() {
  return [
    'Usage: node scripts/import-khutba.mjs [options]',
    '',
    'Options:',
    '  --date YYYY-MM-DD   Import a specific khutba (repeatable)',
    '  --force             Overwrite an existing edition JSON',
    '  --out-dir <path>    Write to a different directory (default: src/data/khutbas)',
    '  -h, --help          Show this help',
    '',
    'Without --date, the latest available Friday khutba is imported.',
    'Automatic Arabic/English passage alignment is a draft: review it before publishing.',
  ].join('\n')
}

function parseArgs(argv) {
  const args = { dates: [], force: false, outDir: DEFAULT_OUT_DIR, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--force') args.force = true
    else if (arg === '-h' || arg === '--help') args.help = true
    else if (arg === '--date') {
      if (!argv[i + 1]) throw new Error('--date needs a value')
      args.dates.push(argv[++i])
    } else if (arg.startsWith('--date=')) args.dates.push(arg.slice('--date='.length))
    else if (arg === '--out-dir') {
      if (!argv[i + 1]) throw new Error('--out-dir needs a value')
      args.outDir = resolve(argv[++i])
    } else if (arg.startsWith('--out-dir=')) args.outDir = resolve(arg.slice('--out-dir='.length))
    else throw new Error(`Unknown option: ${arg}`)
  }
  for (const date of args.dates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid --date ${date}; expected YYYY-MM-DD`)
  }
  return args
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) { console.log(usage()); return }
  const dates = args.dates.length ? args.dates : [sermonDate(await findLatestSermon())]
  for (const date of dates) {
    const outputPath = join(args.outDir, `${date}.json`)
    if (existsSync(outputPath) && !args.force) {
      const existing = validateEdition(JSON.parse(readFileSync(outputPath, 'utf8')), outputPath)
      console.log(`${date}: already imported (${existing.passages.length} passages), left unchanged`)
      continue
    }
    const sermon = await findSermon(date)
    const [arabicDoc, englishDoc] = await Promise.all([
      downloadDocx(docUrl(sermon, 'ar')),
      downloadDocx(docUrl(sermon, 'en')),
    ])
    const draft = buildDraft({ date, title: sermon.title, arabicDoc, englishDoc })
    mkdirSync(args.outDir, { recursive: true })
    writeFileSync(outputPath, `${JSON.stringify(draft, null, 2)}\n`)
    console.log(`${date}: imported ${draft.passages.length} passages -> ${outputPath}`)
    console.log('  Draft only: review the Arabic/English passage pairing before publishing.')
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  main().catch((error) => {
    console.error(`Import failed: ${error.message}`)
    process.exitCode = 1
  })
}
