// tinyasr WebAssembly worker: runs speech recognition entirely on-device.
// Based on the worker in https://github.com/dkaraush/tinyasr (Apache-2.0),
// trimmed to the single-threaded build used by this app.
let x = null
let MEM = 0
const models = {}
const BEAM = 0 // library default (4) for the full-context pass
let S = 0
let M = 0
let vad = null
let para = null

const mem = () => new Uint8Array(MEM.buffer)

function str(pointer) {
  if (!pointer) return null
  const bytes = mem()
  let end = pointer
  while (bytes[end]) end++
  return new TextDecoder().decode(bytes.slice(pointer, end))
}

function instantiate(wasm) {
  const exports = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
    env: { now: () => performance.now() / 1000 },
  }).exports
  MEM = exports.memory
  return exports
}

function put(bytes) {
  const pointer = x.tinyasr_alloc(bytes.length)
  mem().set(bytes, pointer)
  return [pointer, bytes.length]
}

function cstr(text) {
  return put(new TextEncoder().encode(text + '\0'))
}

function free([pointer, length]) {
  x.tinyasr_dealloc(pointer, length)
}

function withPcm(samples, run) {
  const pointer = x.tinyasr_alloc(samples.length * 4)
  new Float32Array(MEM.buffer, pointer, samples.length).set(samples)
  try {
    return run(pointer)
  } finally {
    x.tinyasr_dealloc(pointer, samples.length * 4)
  }
}

function load(file, buffer) {
  if (models[file]) return
  const model = put(new Uint8Array(buffer))
  const voice = put(vad)
  const err = x.tinyasr_alloc(256)
  const loaded = x.tinyasr_load(model[0], model[1], voice[0], voice[1], err, 256)
  free(model)
  free(voice)
  const message = str(err)
  x.tinyasr_dealloc(err, 256)
  if (!loaded) throw new Error(message || `Could not load ${file}`)
  if (para) {
    const paragraph = put(para)
    const paraErr = x.tinyasr_alloc(256)
    x.tinyasr_set_para(loaded, paragraph[0], paragraph[1], paraErr, 256)
    free(paragraph)
    x.tinyasr_dealloc(paraErr, 256)
  }
  models[file] = loaded
}

function create(make, lang) {
  const language = cstr(lang || '')
  const err = x.tinyasr_alloc(512)
  mem()[err] = 0
  const session = make(language[0], err, 512)
  const message = str(err)
  free(language)
  x.tinyasr_dealloc(err, 512)
  if (!session) throw new Error(message || 'Could not start recognition')
  return session
}

function newSession(lang) {
  return create(
    (language, err, size) => x.tinyasr_session_new(M, language, x.tinyasr_clock(), BEAM, 0, err, size),
    lang,
  )
}

function flush() {
  if (!S) return
  const raw = str(x.tinyasr_session_finish(S))
  if (raw) postMessage({ type: 'events', ev: JSON.parse(raw) })
  x.tinyasr_session_free(S)
  S = 0
}

onmessage = (event) => {
  const message = event.data
  try {
    if (message.type === 'init') {
      vad = new Uint8Array(message.vad)
      para = message.para ? new Uint8Array(message.para) : null
      x = instantiate(message.wasm)
      postMessage({ type: 'ready' })
    } else if (message.type === 'model') {
      load(message.file, message.buf)
      postMessage({ type: 'loaded', file: message.file })
    } else if (message.type === 'start') {
      if (S) {
        x.tinyasr_session_free(S)
        S = 0
      }
      M = models[message.file]
      if (!M) throw new Error('Speech model is not loaded.')
      S = newSession(message.lang)
      postMessage({ type: 'started' })
    } else if (message.type === 'audio') {
      if (!S) return
      const raw = str(withPcm(message.x, pointer => x.tinyasr_session_push(S, pointer, message.x.length)))
      const events = raw ? JSON.parse(raw) : []
      if (events.length) postMessage({ type: 'events', ev: events })
    } else if (message.type === 'stop') {
      flush()
      postMessage({ type: 'stopped' })
    }
  } catch (err) {
    postMessage({ type: 'error', text: String(err?.message || err) })
  }
}
