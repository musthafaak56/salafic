// Add reviewed sentence pairs to every passage in the committed khutba
// editions. Existing sentence arrays are kept unless --force is passed.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { alignPassageSentences, validateEdition } from './import-khutba.mjs'

const dir = fileURLToPath(new URL('../src/data/khutbas', import.meta.url))
const force = process.argv.includes('--force')
let changed = 0
for (const file of readdirSync(dir).filter(name => name.endsWith('.json')).sort()) {
  const path = join(dir, file)
  const edition = JSON.parse(readFileSync(path, 'utf8'))
  let touched = false
  for (const passage of edition.passages) {
    if (!force && Array.isArray(passage.sentences) && passage.sentences.length) continue
    passage.sentences = alignPassageSentences(passage.ar, passage.en)
    touched = true
  }
  validateEdition(edition, file)
  if (touched) {
    writeFileSync(path, `${JSON.stringify(edition, null, 2)}\n`)
    changed++
    const total = edition.passages.reduce((sum, passage) => sum + passage.sentences.length, 0)
    console.log(`${file}: ${edition.passages.length} passages, ${total} sentence pairs`)
  }
}
if (!changed) console.log('All editions already have sentence pairs.')
