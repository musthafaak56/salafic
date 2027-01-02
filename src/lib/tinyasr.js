// On-device Arabic speech recognition powered by tinyasr (WebAssembly).
// The runtime and model are downloaded once and cached in the browser; audio
// never leaves the device.

const WORKER_URL = '/tinyasr/worker.js?v=1'
const WASM_URLS = ['/tinyasr/tinyasr-relaxed.wasm', '/tinyasr/tinyasr.wasm']
const CACHE_NAME = 'salafic-tinyasr-v1'
const MODEL_BASE = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/'
const VAD_URL = MODEL_BASE + 'silero_vad.onnx.gz'
const PARA_URL = MODEL_BASE + 'tinypar.tpar.gz'
const WORKLET_NAME = 'salafic-tinyasr-resample'

const MODELS = {
  ar: { file: 'ar.tzf', url: MODEL_BASE + 'ar.tzf.gz', bytes: 31.3e6, label: 'Arabic' },
  en: { file: 'en.tzf', url: MODEL_BASE + 'en.tzf.gz', bytes: 35.4e6, label: 'English' },
}

const LANG_CODES = {
  'ar-SA': 'ar',
  'ar-AE': 'ar-Gulf',
  ar: 'ar',
  'en-US': 'en-US',
  'en-GB': 'en-GB',
  en: 'en-US',
}

export function tinyAsrModelForLang(lang) {
  return String(lang || '').toLowerCase().startsWith('en') ? 'en' : 'ar'
}

const WORKLET_SOURCE = `class SalaficResampleProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / 16000
    this.time = 0
    this.previous = 0
    this.previousFiltered = 0
    this.output = []
  }
  process(inputs) {
    const channel = inputs[0][0]
    if (!channel) return true
    const ratio = this.ratio
    const length = channel.length
    const filtered = new Float32Array(length)
    for (let i = 0; i < length; i++) {
      const before = i > 0 ? channel[i - 1] : this.previous
      const current = channel[i]
      const after = i + 1 < length ? channel[i + 1] : channel[i]
      filtered[i] = ratio >= 2 ? (before + current + after) / 3 : current
    }
    let time = this.time
    while (time < length - 1) {
      const index = Math.floor(time)
      const fraction = time - index
      const before = index < 0 ? this.previousFiltered : filtered[index]
      this.output.push(before + (filtered[index + 1] - before) * fraction)
      time += ratio
    }
    this.time = time - length
    this.previous = channel[length - 1]
    this.previousFiltered = filtered[length - 1]
    if (this.output.length >= 640) {
      const chunk = Float32Array.from(this.output)
      this.output = []
      this.port.postMessage(chunk, [chunk.buffer])
    }
    return true
  }
}
registerProcessor('${WORKLET_NAME}', SalaficResampleProcessor)`

export function tinyAsrSupported() {
  if (typeof window === 'undefined') return false
  const AudioCtor = window.AudioContext || window.webkitAudioContext
  return typeof Worker === 'function'
    && typeof WebAssembly === 'object'
    && Boolean(navigator?.mediaDevices?.getUserMedia)
    && Boolean(AudioCtor)
    && typeof DecompressionStream === 'function'
}

export function tinyAsrErrorInfo(error) {
  const name = error?.name || ''
  const message = String(error?.message || error || '')
  if (name === 'NotAllowedError' || name === 'SecurityError' || /not-allowed|permission|denied/i.test(message)) {
    return {
      fallback: false,
      message: 'Microphone access was denied. Allow access, or read the text without listening.',
    }
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || /requested device not found|no microphone/i.test(message)) {
    return {
      fallback: false,
      message: 'No microphone was found. Check the microphone, or read the text without listening.',
    }
  }
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(message)) {
    return {
      fallback: true,
      message: 'Could not download the speech model. Check your connection and try again.',
    }
  }
  if (/DecompressionStream|unpack/i.test(message)) {
    return {
      fallback: true,
      message: 'This browser could not unpack the speech model. Use a recent version of Chrome, Edge, Safari, or Firefox.',
    }
  }
  if (/worklet|AudioContext|not supported/i.test(message)) {
    return {
      fallback: true,
      message: 'This browser cannot process live audio. Use a recent version of Chrome, Edge, Safari, or Firefox.',
    }
  }
  return {
    fallback: true,
    message: message || 'Speech recognition could not start. Try again, or read the text without listening.',
  }
}

export function tinyAsrErrorMessage(error) {
  return tinyAsrErrorInfo(error).message
}

export function tailWords(text, max = 4) {
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean)
  return parts.length > max ? parts.slice(-max).join(' ') : parts.join(' ')
}

export function wordsToText(words) {
  let text = ''
  for (const word of words) {
    if (!word?.text) continue
    if (text && !word.join) text += ' '
    text += word.text
  }
  return text
}

async function fetchWithProgress(url, { fallbackTotal = 0, onProgress } = {}) {
  let store = null
  if (typeof caches !== 'undefined') {
    try {
      store = await caches.open(CACHE_NAME)
      const hit = await store.match(url)
      if (hit) {
        onProgress?.({ loaded: 1, total: 1, cached: true })
        return await hit.arrayBuffer()
      }
    } catch {
      store = null
    }
  }
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not download the speech model (${response.status}).`)
  const total = Number(response.headers.get('content-length')) || fallbackTotal
  if (!response.body) {
    const buffer = await response.arrayBuffer()
    onProgress?.({ loaded: buffer.byteLength, total: total || buffer.byteLength })
    if (store) {
      try {
        await store.put(url, new Response(buffer, { headers: { 'Content-Type': 'application/octet-stream' } }))
      } catch { /* cache may be unavailable */ }
    }
    return buffer
  }
  const reader = response.body.getReader()
  const parts = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value?.length) continue
    parts.push(value)
    loaded += value.length
    onProgress?.({ loaded, total })
  }
  const blob = new Blob(parts)
  if (store) {
    try {
      const headers = new Headers()
      const type = response.headers.get('content-type')
      if (type) headers.set('Content-Type', type)
      await store.put(url, new Response(blob, { headers }))
    } catch { /* cache may be unavailable or full */ }
  }
  return blob.arrayBuffer()
}

async function gunzip(buffer) {
  const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength))
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buffer
  if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot unpack the speech model.')
  return new Response(
    new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer()
}

async function fetchWasm() {
  for (const url of WASM_URLS) {
    try {
      const response = await fetch(url)
      if (!response.ok) continue
      const buffer = await response.arrayBuffer()
      if (url.includes('-relaxed') && !WebAssembly.validate(buffer)) continue
      return buffer
    } catch { /* try the next build */ }
  }
  throw new Error('The speech engine could not be loaded.')
}

export class TinyAsrEngine {
  constructor({ onStatus, onTranscript, onError, onStream } = {}) {
    this.onStatus = onStatus
    this.onTranscript = onTranscript
    this.onError = onError
    this.onStream = onStream
    this.worker = null
    this.workerReady = false
    this.workerPromise = null
    this.loadedModels = new Set()
    this.running = false
    this.sessionActive = false
    this.run = 0
    this.pending = {}
    this.mic = null
    this.stopPromise = null
    this.finalWords = []
    this.openWords = []
    this.tailWords = []
    this.heardSamples = 0
    this.peak = 0
    this.switchingMic = false
    this.destroyed = false
  }

  setStatus(message) {
    this.onStatus?.(message)
  }

  emitTranscript() {
    this.onTranscript?.(wordsToText([...this.finalWords, ...this.openWords, ...this.tailWords]))
  }

  isActive(run) {
    return this.running && this.run === run
  }

  request(ackType, send, timeoutMs = 30000) {
    const previous = this.pending[ackType]
    if (previous) previous.reject(new Error('Speech recognition was restarted.'))
    return new Promise((resolve, reject) => {
      let timer = null
      const entry = {
        resolve: value => {
          clearTimeout(timer)
          if (this.pending[ackType] === entry) delete this.pending[ackType]
          resolve(value)
        },
        reject: error => {
          clearTimeout(timer)
          if (this.pending[ackType] === entry) delete this.pending[ackType]
          reject(error)
        },
      }
      timer = setTimeout(() => {
        if (this.pending[ackType] === entry) entry.reject(new Error('Speech recognition timed out.'))
      }, timeoutMs)
      this.pending[ackType] = entry
      try {
        send()
      } catch (error) {
        entry.reject(error)
      }
    })
  }

  settlePending(type, value) {
    this.pending[type]?.resolve(value)
  }

  rejectPending(error) {
    for (const type of Object.keys(this.pending)) {
      this.pending[type]?.reject(error)
    }
  }

  handleWorkerMessage(message) {
    if (message.type === 'ready') this.settlePending('ready')
    else if (message.type === 'loaded') this.settlePending('loaded')
    else if (message.type === 'started') this.settlePending('started')
    else if (message.type === 'stopped') this.settlePending('stopped')
    else if (message.type === 'events') this.handleEvents(message.ev)
    else if (message.type === 'error') {
      const error = new Error(message.text || 'Speech recognition failed.')
      if (Object.keys(this.pending).length) {
        this.rejectPending(error)
      } else {
        this.fail(error)
        this.terminateWorker()
      }
    }
  }

  handleWorkerFailure(message) {
    const error = new Error(message || 'The speech engine stopped unexpectedly.')
    if (Object.keys(this.pending).length) {
      this.rejectPending(error)
    } else {
      this.fail(error)
    }
    this.terminateWorker()
  }

  terminateWorker() {
    const worker = this.worker
    this.worker = null
    this.workerReady = false
    this.workerPromise = null
    this.loadedModels.clear()
    this.sessionActive = false
    try {
      worker?.terminate()
    } catch { /* already gone */ }
  }

  ensureWorker() {
    if (this.workerReady) return Promise.resolve()
    if (this.workerPromise) return this.workerPromise
    const setup = (async () => {
      this.setStatus('Loading speech engine…')
      const [wasm, vad, para] = await Promise.all([
        fetchWasm(),
        fetchWithProgress(VAD_URL).then(gunzip),
        fetchWithProgress(PARA_URL).then(gunzip).catch(() => null),
      ])
      if (this.destroyed) throw new Error('Speech recognition was closed.')
      if (!this.worker) {
        const worker = new Worker(WORKER_URL)
        this.worker = worker
        worker.onmessage = event => {
          if (this.worker !== worker) return
          this.handleWorkerMessage(event.data)
        }
        worker.onerror = event => {
          if (this.worker !== worker) return
          this.handleWorkerFailure(event.message)
        }
      }
      await this.request('ready', () => {
        this.worker.postMessage(
          { type: 'init', wasm, vad, para },
          [wasm, vad, ...(para ? [para] : [])],
        )
      }, 30000)
      this.workerReady = true
    })()
    this.workerPromise = setup.catch(error => {
      this.workerPromise = null
      this.terminateWorker()
      throw error
    })
    return this.workerPromise
  }

  async ensureModel(lang) {
    const key = tinyAsrModelForLang(lang)
    const model = MODELS[key]
    if (!model) throw new Error('The selected recognition language is not supported.')
    if (this.loadedModels.has(key)) return model
    this.setStatus(`Downloading ${model.label} speech model…`)
    const compressed = await fetchWithProgress(model.url, {
      fallbackTotal: model.bytes,
      onProgress: ({ loaded, total, cached }) => {
        if (cached) {
          this.setStatus(`Loading ${model.label} speech model…`)
          return
        }
        const percent = total ? Math.min(100, Math.round((loaded / total) * 100)) : null
        this.setStatus(percent === null
          ? `Downloading ${model.label} speech model…`
          : `Downloading ${model.label} speech model… ${percent}%`)
      },
    })
    this.setStatus(`Unpacking ${model.label} speech model…`)
    const buffer = await gunzip(compressed)
    this.setStatus(`Loading ${model.label} speech model…`)
    await this.request('loaded', () => {
      this.worker.postMessage({ type: 'model', file: model.file, buf: buffer }, [buffer])
    }, 60000)
    this.loadedModels.add(key)
    return model
  }

  async startSession(lang, model) {
    await this.request('started', () => {
      this.worker.postMessage({
        type: 'start',
        file: model.file,
        lang: LANG_CODES[lang] || (tinyAsrModelForLang(lang) === 'en' ? 'en-US' : 'ar'),
      })
    }, 15000)
    this.sessionActive = true
  }

  async openMicrophone(run) {
    const media = await this.openMic(true)
    if (!this.isActive(run)) {
      this.closeMic(media)
      return
    }
    this.mic = media
    this.heardSamples = 0
    this.peak = 0
    this.onStream?.(media.stream)
  }

  async openMic(raw) {
    const AudioCtor = window.AudioContext || window.webkitAudioContext
    if (!AudioCtor) throw new Error('AudioContext is not supported.')
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: raw
        ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        : true,
    })
    let context = null
    try {
      context = new AudioCtor()
      if (!context.audioWorklet) throw new Error('Audio worklet is not supported.')
      const moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }))
      try {
        await context.audioWorklet.addModule(moduleUrl)
      } finally {
        URL.revokeObjectURL(moduleUrl)
      }
      const source = context.createMediaStreamSource(stream)
      const node = new AudioWorkletNode(context, WORKLET_NAME)
      const media = { stream, context, source, node, raw }
      node.port.onmessage = event => {
        if (this.mic === media) this.handleAudio(event.data)
      }
      source.connect(node)
      if (context.state === 'suspended') await context.resume()
      return media
    } catch (error) {
      stream.getTracks().forEach(track => track.stop())
      if (context && context.state !== 'closed') context.close().catch(() => {})
      throw error
    }
  }

  closeMic(media) {
    if (!media) return
    try { media.node?.port?.close?.() } catch { /* already closed */ }
    try { media.source?.disconnect() } catch { /* already disconnected */ }
    media.stream?.getTracks().forEach(track => track.stop())
    if (media.context && media.context.state !== 'closed') media.context.close().catch(() => {})
  }

  cleanupAudio() {
    const media = this.mic
    this.mic = null
    this.closeMic(media)
    this.onStream?.(null)
  }

  handleAudio(samples) {
    if (!this.running || !this.sessionActive || !this.worker) return
    let peak = 0
    for (let index = 0; index < samples.length; index++) {
      const value = Math.abs(samples[index])
      if (value > peak) peak = value
    }
    this.heardSamples += samples.length
    if (peak > this.peak) this.peak = peak
    if (this.mic?.raw && this.heardSamples >= 2 * 16000 && this.peak < 0.001) {
      this.switchToProcessed()
    }
    this.worker.postMessage({ type: 'audio', x: samples }, [samples.buffer])
  }

  async switchToProcessed() {
    if (this.switchingMic || !this.running) return
    this.switchingMic = true
    const previous = this.mic
    this.mic = null
    this.closeMic(previous)
    try {
      const media = await this.openMic(false)
      if (!this.running) {
        this.closeMic(media)
        return
      }
      this.mic = media
      this.heardSamples = 0
      this.peak = 0
      this.onStream?.(media.stream)
    } catch (error) {
      this.fail(error)
    } finally {
      this.switchingMic = false
    }
  }

  handleEvents(events) {
    if (!Array.isArray(events) || !events.length) return
    let changed = false
    for (const event of events) {
      if (event.type === 'commit') {
        if (event.words?.length) this.finalWords.push(...event.words)
        this.openWords = []
        this.tailWords = []
        changed = true
      } else if (event.type === 'partial') {
        this.openWords = event.open ?? []
        this.tailWords = event.tail ?? []
        changed = true
      } else if (event.type === 'replace') {
        this.finalWords = event.words ?? []
        this.openWords = []
        this.tailWords = []
        changed = true
      }
    }
    if (!changed) return
    if (this.finalWords.length > 160) this.finalWords = this.finalWords.slice(-160)
    this.emitTranscript()
  }

  fail(error) {
    this.run += 1
    this.running = false
    this.sessionActive = false
    this.cleanupAudio()
    this.setStatus('')
    this.onError?.(tinyAsrErrorMessage(error), error)
  }

  async start(lang) {
    if (this.destroyed) throw new Error('Speech recognition was closed.')
    const run = ++this.run
    if (this.stopPromise) await this.stopPromise
    if (this.run !== run) return
    if (this.running) return
    this.running = true
    this.finalWords = []
    this.openWords = []
    this.tailWords = []
    this.emitTranscript()
    try {
      await this.ensureWorker()
      if (!this.isActive(run)) return
      const model = await this.ensureModel(lang)
      if (!this.isActive(run)) return
      this.setStatus('Starting microphone…')
      await this.startSession(lang, model)
      if (!this.isActive(run)) {
        this.sessionActive = false
        return
      }
      await this.openMicrophone(run)
      if (!this.isActive(run)) return
      this.setStatus('')
    } catch (error) {
      if (this.run === run) {
        this.running = false
        this.sessionActive = false
        this.cleanupAudio()
        this.setStatus('')
      }
      throw error
    }
  }

  stop() {
    this.run += 1
    this.running = false
    this.sessionActive = false
    this.cleanupAudio()
    this.setStatus('')
    if (!this.worker) return Promise.resolve()
    const worker = this.worker
    const promise = this.request('stopped', () => {
      if (this.worker === worker) worker.postMessage({ type: 'stop' })
    }, 2000)
      .catch(() => {})
      .finally(() => {
        if (this.stopPromise === promise) this.stopPromise = null
      })
    this.stopPromise = promise
    return promise
  }

  dispose() {
    this.destroyed = true
    this.run += 1
    this.running = false
    this.sessionActive = false
    this.cleanupAudio()
    const worker = this.worker
    this.worker = null
    this.workerReady = false
    this.workerPromise = null
    this.loadedModels.clear()
    this.rejectPending(new Error('Speech recognition was closed.'))
    try {
      worker?.postMessage({ type: 'stop' })
      worker?.terminate()
    } catch { /* already gone */ }
  }
}
