import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  alignPassageSentences,
  alignSentences,
  buildDraft,
  extractDocxParagraphs,
  mergeEnglishParagraphs,
  normalizeArabic,
  normalizeEnglish,
  readDocxTitle,
  readZipEntries,
  splitArabicSentences,
  splitEnglishSentences,
  splitSections,
  validateEdition,
} from '../scripts/import-khutba.mjs'

const khutbaDir = fileURLToPath(new URL('../src/data/khutbas', import.meta.url))

function storedZip(entries) {
  const local = []
  const central = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name)
    const data = Buffer.from(content)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt32LE(0, 10)
    localHeader.writeUInt32LE(data.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    local.push(localHeader, nameBuf, data)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt32LE(data.length, 20)
    centralHeader.writeUInt32LE(data.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt32LE(offset, 42)
    central.push(centralHeader, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0)
  const count = Object.keys(entries).length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(count, 8)
  eocd.writeUInt16LE(count, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, ...central, eocd])
}

const escapeXml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const paragraphXml = text => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`

function docxWithBody(body, title = '') {
  const entries = {
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  }
  if (title) {
    entries['docProps/core.xml'] = `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(title)}</dc:title></cp:coreProperties>`
  }
  return storedZip(entries)
}

const docx = (paragraphs, title = '') => docxWithBody(paragraphs.map(paragraphXml).join(''), title)

test('all committed khutba editions validate and include both parts', () => {
  const files = readdirSync(khutbaDir).filter(file => file.endsWith('.json')).sort()
  assert.ok(files.length >= 3)
  const dates = []
  for (const file of files) {
    const edition = JSON.parse(readFileSync(join(khutbaDir, file), 'utf8'))
    validateEdition(edition, file)
    assert.equal(file, `${edition.date}.json`)
    assert.ok(edition.passages.some(passage => passage.part === 1))
    assert.ok(edition.passages.some(passage => passage.part === 2))
    dates.push(edition.date)
  }
  assert.deepEqual(dates.sort().reverse().slice(0, 3), ['2026-12-25', '2026-12-18', '2026-12-11'])
})

test('validateEdition reports malformed editions clearly', () => {
  const valid = {
    date: '2026-12-25',
    title: 'Example khutba',
    arabicTitle: 'عنوان',
    passages: [
      { part: 1, ar: 'الحمد لله', en: 'All praise is due to Allah.', sentences: [{ ar: 'الحمد لله', en: 'All praise is due to Allah.' }] },
      { part: 2, ar: 'الحمد لله وحده', en: 'All praise is due to Allah alone.', sentences: [{ ar: 'الحمد لله وحده', en: 'All praise is due to Allah alone.' }] },
    ],
  }
  assert.equal(validateEdition(valid), valid)
  assert.throws(() => validateEdition({ ...valid, date: '2026-02-30' }), /invalid date/)
  assert.throws(() => validateEdition({ ...valid, title: '  ' }), /missing English title/)
  assert.throws(() => validateEdition({ ...valid, passages: valid.passages.map((passage, index) => (index ? passage : { ...passage, en: '' })) }), /passage 1 is missing English/)
  assert.throws(() => validateEdition({ ...valid, passages: [...valid.passages].reverse() }), /out of order/)
  assert.throws(() => validateEdition({ ...valid, passages: [valid.passages[0]] }), /needs at least two passages/)
  assert.throws(() => validateEdition({ ...valid, passages: valid.passages.map((passage, index) => (index ? passage : { ...passage, sentences: [] })) }), /passage 1 needs sentence pairs/)
  assert.throws(() => validateEdition({ ...valid, passages: valid.passages.map((passage, index) => (index ? passage : { ...passage, sentences: [{ ar: 'الحمد لله', en: 'All praise' }] })) }), /passage 1 sentence English does not cover/)
  assert.throws(() => validateEdition({ ...valid, passages: valid.passages.map((passage, index) => (index ? passage : { ...passage, sentences: [{ ar: 'الحمد', en: 'All praise is due to Allah.' }] })) }), /passage 1 sentence Arabic does not cover/)
})

test('Arabic and English normalization cleans official DOCX text', () => {
  assert.equal(normalizeArabic('الْحَمْدُ لِلَّهِ * الْعَالَمِينَ'), 'الحمد لله ﴾ ﴿ العالمين')
  assert.equal(normalizeArabic('قال "نعم" ()'), 'قال «نعم»')
  assert.equal(
    normalizeEnglish('He said, وَلَا تَأْكُلُوا أَمْوَالَكُمْ بَيْنَكُمْ بِالْبَاطِلِ and stopped .'),
    'He said, and stopped.',
  )
})

test('section splitting, paragraph merging, and sentence splitting preserve order', () => {
  const arabic = splitSections(['مقدمة', 'الخطبة الأولى:', 'النص الأول', 'الخطبة الثانية:', 'النص الثاني'], 'ar')
  assert.deepEqual(arabic.preamble, ['مقدمة'])
  assert.deepEqual(arabic.parts, { 1: ['النص الأول'], 2: ['النص الثاني'] })
  const english = splitSections(['Preface', 'The First Khutbah', 'First text', 'Second Khutbah', 'Second text'], 'en')
  assert.deepEqual(english.preamble, ['Preface'])
  assert.deepEqual(english.parts, { 1: ['First text'], 2: ['Second text'] })
  assert.throws(() => splitSections(['الخطبة الأولى:', 'النص'], 'ar'), /الخطبة الثانية/)

  assert.deepEqual(
    mergeEnglishParagraphs(['He said:', '“Peace be upon you.”', 'Next paragraph.']),
    ['He said: “Peace be upon you.”', 'Next paragraph.'],
  )
  assert.deepEqual(
    splitArabicSentences('جملة أولى. جملة ثانية؛ جملة ثالثة'),
    ['جملة أولى.', 'جملة ثانية؛', 'جملة ثالثة'],
  )
  assert.deepEqual(
    splitEnglishSentences('He met Dr. Ahmad in 2026. Then he left. Really?'),
    ['He met Dr. Ahmad in 2026.', 'Then he left.', 'Really?'],
  )
})

test('sentence alignment is monotonic and never drops Arabic or English text', () => {
  const arabic = [
    'الحمد لله رب العالمين الرحمن الرحيم.',
    'أما بعد أيها المؤمنون فإن التقوى خير زاد.',
    'ثم ننتقل إلى الحديث عن الصبر وأثره في حياة المسلم.',
  ]
  const english = [
    'All praise is due to Allah, Lord of the worlds, the Most Merciful, and praise be to Him in the beginning and the end.',
    'Then we move to speak about patience and its effect on the life of a Muslim.',
  ]
  const blocks = alignSentences(arabic, english)
  assert.equal(blocks.map(block => block.ar).join(' '), arabic.join(' '))
  assert.equal(blocks.map(block => block.en).join(' '), english.join(' '))
  assert.ok(blocks.every(block => block.ar && block.en))

  const fallback = alignSentences(['واحدة'], Array.from({ length: 8 }, (_, index) => `Paragraph ${index + 1}.`))
  assert.equal(fallback.length, 1)
  assert.equal(fallback[0].en, Array.from({ length: 8 }, (_, index) => `Paragraph ${index + 1}.`).join(' '))
})

test('sentence pairs cover each passage and attach citations to the right sentence', () => {
  const ar = 'فإياكم والتهاون في أدائها، أو التفريط في تحري مستحقيها، وقد هيأت قيادتنا الحكيمة جهات رسمية معتمدة.'
  const en = 'Beware of being negligent in paying it. Our wise leadership has designated approved bodies. This safeguards the wealth of donors. (See WAM, 13 December 2026.)'
  const pairs = alignPassageSentences(ar, en)
  assert.ok(pairs.length >= 2)
  assert.ok(pairs.every(pair => pair.ar && pair.en))
  assert.match(pairs.at(-1).en, /See WAM/)
  assert.equal(pairs.map(pair => pair.en).join(' '), en)
  assert.equal(pairs.map(pair => pair.ar).join(' '), ar.replace(/،/g, '.'))
})

test('ZIP and DOCX readers parse stored entries, XML entities, tabs, and core titles', () => {
  assert.throws(() => readZipEntries(Buffer.from('not a zip')), /missing central directory/)
  const archive = docxWithBody(
    '<w:p><w:r><w:t>All praise</w:t><w:tab/><w:t>is due to Allah &amp; His mercy.</w:t></w:r></w:p>',
    'Parents & Children',
  )
  const entries = readZipEntries(archive)
  assert.ok(entries.has('word/document.xml'))
  assert.deepEqual(extractDocxParagraphs(archive), ['All praise is due to Allah & His mercy.'])
  assert.equal(readDocxTitle(archive), 'Parents & Children')
})

test('buildDraft creates a valid draft and prefers preamble heading then metadata title', () => {
  const englishDoc = docx([
    'First Khutbah',
    'All praise is due to Allah, the Lord of all worlds.',
    'To proceed, O believers, be mindful of Allah.',
    'Second Khutbah',
    'All praise is due to Allah alone, and peace be upon His Messenger.',
  ])
  const draft = buildDraft({
    date: '2026-12-25',
    title: 'The Scourge of Exploitation',
    arabicDoc: docx([
      'داء الاستغلال',
      'الخطبة الأولى:',
      'الحمد لله رب العالمين.',
      'أما بعد أيها المؤمنون.',
      'الخطبة الثانية:',
      'الحمد لله وحده.',
    ], 'الاستغلال المذموم'),
    englishDoc,
  })
  validateEdition(draft)
  assert.equal(draft.title, 'The Scourge of Exploitation')
  assert.equal(draft.arabicTitle, 'داء الاستغلال')
  assert.deepEqual([...new Set(draft.passages.map(passage => passage.part))], [1, 2])
  assert.match(draft.passages[0].ar, /الحمد لله/)
  assert.match(draft.passages[0].en, /All praise/)

  const metadataOnly = buildDraft({
    date: '2026-12-11',
    title: 'The Blight of Habitual Complaining',
    arabicDoc: docx([
      'الخطبة الأولى:',
      'الحمد لله رب العالمين.',
      'الخطبة الثانية:',
      'الحمد لله وحده.',
    ], 'آفة التذمر'),
    englishDoc,
  })
  validateEdition(metadataOnly)
  assert.equal(metadataOnly.arabicTitle, 'آفة التذمر')
  assert.throws(() => buildDraft({
    date: '2026-12-11',
    title: 'Missing second part',
    arabicDoc: docx(['الخطبة الأولى:', 'الحمد لله رب العالمين.'], 'عنوان'),
    englishDoc,
  }), /الخطبة الثانية/)
})
