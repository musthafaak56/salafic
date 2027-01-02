import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import {
  ArrowCounterClockwise,
  ArrowLeft,
  CheckCircle,
  Eye,
  EyeSlash,
  Play,
  Stop,
  WarningCircle,
} from '@phosphor-icons/react'
import KhutbaWaveform from '../components/KhutbaWaveform'
import { salahCategories, salahPrayers } from '../data/salahPrayers'
import { bestRecitation, tokenize } from '../lib/salahMatcher'
import { useTinyAsr } from '../hooks/useTinyAsr'

const LANGUAGES = {
  ar: { code: 'ar-SA', label: 'Arabic' },
  en: { code: 'en-US', label: 'Meaning' },
}
const HIDDEN_KEY = 'salafic:salah-hidden'
const STABLE_RESULT_MS = 750

function tailTranscript(text, max = 12) {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return ''
  return words.length > max ? `… ${words.slice(-max).join(' ')}` : words.join(' ')
}

function readHidden() {
  try { return window.sessionStorage.getItem(HIDDEN_KEY) === '1' } catch { return false }
}

function storeHidden(value) {
  try { window.sessionStorage.setItem(HIDDEN_KEY, value ? '1' : '0') } catch { /* storage unavailable */ }
}

export default function SalahPractice() {
  const { prayerId } = useParams()
  const [lang, setLang] = useState('ar')
  const [hidden, setHidden] = useState(readHidden)
  const prayer = salahPrayers.find(item => item.id === prayerId)

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  if (!prayer) return <Navigate to="/salah" replace />
  const category = salahCategories.find(item => item.id === prayer.categoryId) ?? salahCategories[0]
  return <Practice
    key={`${prayer.id}:${lang}`}
    prayer={prayer}
    category={category}
    lang={lang}
    hidden={hidden}
    onLanguage={setLang}
    onHidden={value => {
      setHidden(value)
      storeHidden(value)
    }}
  />
}

function Practice({ prayer, category, lang, hidden, onLanguage, onHidden }) {
  const Recognition = typeof window !== 'undefined'
    ? window.SpeechRecognition || window.webkitSpeechRecognition
    : null
  const tokens = useMemo(() => tokenize(prayer[lang], lang), [prayer, lang])
  const target = useMemo(() => tokens.map(token => token.key), [tokens])
  const total = tokens.length
  const isArabic = lang === 'ar'

  const [confirmed, setConfirmed] = useState(0)
  const [preview, setPreview] = useState(0)
  const [browserListening, setBrowserListening] = useState(false)
  const [browserFallback, setBrowserFallback] = useState(false)
  const [complete, setComplete] = useState(false)
  const [alert, setAlert] = useState(false)
  const [status, setStatus] = useState('')
  const [heard, setHeard] = useState('')
  const [unclear, setUnclear] = useState([])

  const runtime = useRef({
    run: 0,
    desired: false,
    recognition: null,
    timer: null,
    pendingTimer: null,
    pendingPreview: 0,
    pendingUnclear: [],
    retries: 0,
    startedAt: 0,
    baseline: 0,
    confirmed: 0,
    processedFinals: 0,
    issueKey: '',
    issueCount: 0,
    lastError: '',
    bestFinalText: '',
    unclear: new Set(),
  })
  const panelRef = useRef(null)
  const wordRefs = useRef([])

  const {
    supported: tinySupported,
    listening: tinyListening,
    status: tinyStatus,
    stream: tinyStream,
    start: startTiny,
    stop: stopTiny,
    restart: restartTiny,
  } = useTinyAsr({
    lang: LANGUAGES[lang].code,
    onTranscript: handleTinyTranscript,
    onUnavailable: handleTinyUnavailable,
  })
  const browserMode = !tinySupported || browserFallback
  const canListen = browserMode ? Boolean(Recognition) : tinySupported
  const listening = browserMode ? browserListening : tinyListening

  // Stop the microphone and any pending reconnect when leaving this prayer.
  useEffect(() => () => {
    const rt = runtime.current
    rt.desired = false
    rt.run += 1
    clearTimeout(rt.timer)
    rt.timer = null
    clearTimeout(rt.pendingTimer)
    rt.pendingTimer = null
    const recognition = rt.recognition
    rt.recognition = null
    try { recognition?.abort() } catch { /* already stopped */ }
  }, [])

  // Keep the screen awake while following a recitation.
  useEffect(() => {
    if (!listening || !('wakeLock' in navigator)) return undefined
    let sentinel = null
    let released = false
    const request = async () => {
      try {
        const lock = await navigator.wakeLock.request('screen')
        if (released) { lock.release().catch(() => {}); return }
        sentinel = lock
      } catch { /* battery saver or unsupported context */ }
    }
    request()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') request()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      released = true
      document.removeEventListener('visibilitychange', onVisibility)
      sentinel?.release().catch(() => {})
    }
  }, [listening])

  const focusIndex = Math.min(
    total - 1,
    hidden
      ? Math.max(0, confirmed - 1)
      : preview > confirmed
        ? preview - 1
        : Math.min(confirmed, total - 1),
  )

  // Keep the active or newly revealed word inside the reading panel.
  useEffect(() => {
    if (!listening) return
    const panel = panelRef.current
    const word = wordRefs.current[focusIndex]
    if (!panel || !word) return
    const panelRect = panel.getBoundingClientRect()
    const wordRect = word.getBoundingClientRect()
    const margin = 44
    if (wordRect.top >= panelRect.top + margin && wordRect.bottom <= panelRect.bottom - margin) return
    const top = panel.scrollTop + (wordRect.top - panelRect.top) - panel.clientHeight / 2 + wordRect.height / 2
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    panel.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' })
  }, [focusIndex, listening, hidden])

  function rememberAlert(value) {
    const rt = runtime.current
    if (!value) {
      rt.issueKey = ''
      rt.issueCount = 0
    }
    setAlert(value)
  }

  function clearPending(rt) {
    clearTimeout(rt.pendingTimer)
    rt.pendingTimer = null
    rt.pendingPreview = 0
    rt.pendingUnclear = []
  }

  function addUnclear(indices, minimum = 0) {
    if (!indices?.length) return
    const rt = runtime.current
    let changed = false
    for (const index of indices) {
      if (index < minimum || index >= total) continue
      if (!rt.unclear.has(index)) {
        rt.unclear.add(index)
        changed = true
      }
    }
    if (changed) setUnclear([...rt.unclear].sort((a, b) => a - b))
  }

  function applyRecitationScore(rt, score) {
    const previous = rt.confirmed
    // score.progress is already absolute: it starts from the session baseline.
    const reached = Math.max(previous, Math.min(total, score.progress))
    if (score.unclear?.length) addUnclear(score.unclear, previous)
    if (reached > previous) {
      rt.confirmed = reached
      setConfirmed(reached)
    }
    return reached
  }

  function handleTinyTranscript(text) {
    const rt = runtime.current
    if (!rt.desired || browserMode) return
    const trimmed = String(text || '').trim()
    if (!trimmed) {
      setPreview(rt.confirmed)
      clearPending(rt)
      return
    }
    const score = bestRecitation(target, rt.baseline, [trimmed], lang)
    rt.bestFinalText = score.transcript || ''
    if (score.transcript) setHeard(tailTranscript(score.transcript))
    const previewCount = Math.max(rt.confirmed, Math.min(total, score.progress))
    setPreview(previewCount)

    if (!score.complete && score.error && score.wrongKey) {
      const issue = `${rt.baseline}:${score.progress}:${score.wrongKey}`
      if (rt.issueKey === issue) rt.issueCount += 1
      else { rt.issueKey = issue; rt.issueCount = 1 }
      if (rt.issueCount >= 2) setAlert(true)
    } else if (score.heard > 0 && !score.error) {
      if (rt.issueKey || rt.issueCount) {
        rt.issueKey = ''
        rt.issueCount = 0
      }
      setAlert(false)
    }

    if (!score.error && previewCount > rt.confirmed) {
      rt.pendingPreview = previewCount
      rt.pendingUnclear = score.unclear ?? []
      if (!rt.pendingTimer) {
        const run = rt.run
        rt.pendingTimer = setTimeout(() => {
          rt.pendingTimer = null
          if (!rt.desired || rt.run !== run) return
          const targetCount = rt.pendingPreview
          const pendingUnclear = rt.pendingUnclear
          rt.pendingPreview = 0
          rt.pendingUnclear = []
          if (targetCount <= rt.confirmed) return
          const previous = rt.confirmed
          if (pendingUnclear.length) addUnclear(pendingUnclear, previous)
          rt.confirmed = targetCount
          setConfirmed(targetCount)
          if (targetCount >= total) {
            finish()
            return
          }
          rememberAlert(false)
          setStatus('Listening — continue from your place.')
        }, STABLE_RESULT_MS)
      }
    } else {
      clearPending(rt)
    }
  }

  function handleTinyUnavailable(info) {
    const rt = runtime.current
    if (!info.fallback || !Recognition) {
      rt.desired = false
      rt.run += 1
      clearPending(rt)
      setPreview(rt.confirmed)
      setAlert(false)
      return false
    }
    setBrowserFallback(true)
    clearTimeout(rt.timer)
    rt.timer = null
    clearPending(rt)
    rt.desired = true
    rt.run += 1
    rt.retries = 0
    setBrowserListening(true)
    setStatus('Starting microphone…')
    launch(rt, rt.run)
    return true
  }

  function finish() {
    const rt = runtime.current
    rt.desired = false
    rt.run += 1
    clearTimeout(rt.timer)
    rt.timer = null
    clearPending(rt)
    const recognition = rt.recognition
    rt.recognition = null
    rt.confirmed = total
    rt.issueKey = ''
    rt.issueCount = 0
    rt.bestFinalText = ''
    setConfirmed(total)
    setPreview(total)
    setComplete(true)
    setBrowserListening(false)
    setAlert(false)
    const unclearCount = rt.unclear.size
    setStatus(unclearCount
      ? `Prayer complete — review ${unclearCount === 1 ? 'the unclear word' : `${unclearCount} unclear words`}.`
      : 'Prayer complete — well done.')
    try { recognition?.abort() } catch { /* already stopped */ }
    stopTiny()
  }

  function launch(rt, run) {
    if (!rt.desired || rt.run !== run || !Recognition) return
    clearPending(rt)
    const recognition = new Recognition()
    rt.recognition = recognition
    // Every browser recognition session is scored from the words already
    // confirmed before it began, so interim revisions never double-count.
    rt.baseline = rt.confirmed
    rt.processedFinals = 0
    rt.issueKey = ''
    rt.issueCount = 0
    rt.lastError = ''
    rt.bestFinalText = ''
    setPreview(rt.confirmed)
    recognition.lang = LANGUAGES[lang].code
    recognition.continuous = true
    recognition.interimResults = true
    recognition.maxAlternatives = 5

    recognition.onstart = () => {
      if (rt.recognition !== recognition || rt.run !== run) return
      rt.startedAt = Date.now()
      rt.lastError = ''
      setStatus(rt.confirmed ? 'Listening — continue from your place.' : 'Listening — start reciting.')
    }

    recognition.onresult = (event) => {
      if (rt.recognition !== recognition || rt.run !== run) return
      rt.retries = 0
      const results = event.results
      const finalResults = []
      const interimResults = []
      for (let index = 0; index < results.length; index++) {
        const result = results[index]
        if (result.isFinal) finalResults.push(result)
        else interimResults.push(result)
      }

      const finalChanged = finalResults.length > rt.processedFinals
      rt.processedFinals = finalResults.length

      if (finalChanged) {
        clearPending(rt)
        const candidates = []
        const maxAlternatives = finalResults.reduce((most, result) => Math.max(most, result.length), 0)
        for (let alternative = 0; alternative < maxAlternatives; alternative++) {
          let text = ''
          for (const result of finalResults) {
            const value = result[alternative]?.transcript?.trim() || result[0]?.transcript?.trim()
            if (value) text = text ? `${text} ${value}` : value
          }
          if (text) candidates.push(text)
        }
        if (!candidates.length) candidates.push('')
        const score = bestRecitation(target, rt.baseline, candidates, lang)
        rt.bestFinalText = score.transcript || ''
        if (score.transcript) setHeard(tailTranscript(score.transcript))
        const reached = applyRecitationScore(rt, score)
        if (reached >= total) {
          finish()
          return
        }
        if (score.error) rememberAlert(true)
        else if (score.heard > 0) rememberAlert(false)
      }

      let interimScore = null
      if (interimResults.length) {
        const candidates = []
        const maxAlternatives = interimResults.reduce((most, result) => Math.max(most, result.length), 0)
        for (let alternative = 0; alternative < maxAlternatives; alternative++) {
          let text = rt.bestFinalText
          for (const result of interimResults) {
            const value = result[alternative]?.transcript?.trim() || result[0]?.transcript?.trim()
            if (value) text = text ? `${text} ${value}` : value
          }
          if (text) candidates.push(text)
        }
        if (candidates.length) interimScore = bestRecitation(target, rt.baseline, candidates, lang)
      }

      if (!interimScore) {
        setPreview(rt.confirmed)
        clearPending(rt)
        return
      }

      if (interimScore.transcript) setHeard(tailTranscript(interimScore.transcript))
      const previewCount = Math.max(rt.confirmed, Math.min(total, interimScore.progress))
      setPreview(previewCount)

      if (!interimScore.complete && interimScore.error && interimScore.wrongKey) {
        // A single noisy interim guess is ignored. The same unexpected word
        // across consecutive updates is a real mismatch worth flagging.
        const issue = `${rt.baseline}:${interimScore.progress}:${interimScore.wrongKey}`
        if (rt.issueKey === issue) rt.issueCount += 1
        else { rt.issueKey = issue; rt.issueCount = 1 }
        if (rt.issueCount >= 2) setAlert(true)
      } else if (interimScore.heard > 0 && !interimScore.error) {
        if (rt.issueKey || rt.issueCount) {
          rt.issueKey = ''
          rt.issueCount = 0
        }
        setAlert(false)
      }

      if (!interimScore.error && previewCount > rt.confirmed) {
        // Clean interim results become confirmed after a short stable pause so
        // progress does not wait for browsers that finalize late or not at all.
        rt.pendingPreview = previewCount
        rt.pendingUnclear = interimScore.unclear ?? []
        if (!rt.pendingTimer) {
          rt.pendingTimer = setTimeout(() => {
            rt.pendingTimer = null
            if (!rt.desired || rt.run !== run || rt.recognition !== recognition) return
            const targetCount = rt.pendingPreview
            const pendingUnclear = rt.pendingUnclear
            rt.pendingPreview = 0
            rt.pendingUnclear = []
            if (targetCount <= rt.confirmed) return
            const previous = rt.confirmed
            if (pendingUnclear.length) addUnclear(pendingUnclear, previous)
            rt.confirmed = targetCount
            setConfirmed(targetCount)
            if (targetCount >= total) {
              finish()
              return
            }
            rememberAlert(false)
            setStatus('Listening — continue from your place.')
          }, STABLE_RESULT_MS)
        }
      } else {
        clearPending(rt)
      }
    }

    recognition.onerror = (event) => {
      if (rt.recognition !== recognition || rt.run !== run) return
      const error = event.error
      if (error === 'not-allowed' || error === 'service-not-allowed') {
        stop('Microphone access was denied. Allow access, or show the text and read it without listening.')
      } else if (error === 'audio-capture') {
        stop('No microphone was found. Check the microphone, or show the text and read it without listening.')
      } else if (error === 'language-not-supported') {
        stop('This browser does not support the selected recognition language. Use Chrome or Edge.')
      } else if (error === 'network') {
        rt.lastError = 'network'
        setStatus('Speech service unreachable — retrying…')
      } else if (error === 'no-speech') {
        rt.lastError = 'no-speech'
        setStatus('No speech heard — still listening.')
      } else if (error === 'aborted') {
        rt.lastError = 'aborted'
      }
      // no-speech, aborted, and network failures end the session; onend reconnects.
    }

    recognition.onend = () => {
      if (rt.recognition !== recognition || rt.run !== run) return
      rt.recognition = null
      clearPending(rt)
      if (!rt.desired) return
      if (rt.retries > 0 && Date.now() - rt.startedAt > 5000) rt.retries = 0
      rt.retries += 1
      const delay = Math.min(4000, 300 * 2 ** Math.min(rt.retries - 1, 4))
      const reason = rt.lastError
      rt.lastError = ''
      if (reason === 'network') setStatus('Speech service unreachable — reconnecting…')
      else if (reason === 'no-speech') setStatus('No speech heard — reconnecting…')
      else setStatus('Reconnecting microphone…')
      rt.timer = setTimeout(() => {
        rt.timer = null
        if (rt.desired && rt.run === run) launch(rt, run)
      }, delay)
    }

    try {
      recognition.start()
    } catch {
      rt.recognition = null
      if (!rt.desired || rt.run !== run) return
      rt.retries += 1
      if (rt.retries > 6) {
        stop('Speech recognition could not start. Show the text and read it without listening.')
        return
      }
      setStatus('Microphone could not start — retrying…')
      rt.timer = setTimeout(() => {
        rt.timer = null
        if (rt.desired && rt.run === run) launch(rt, run)
      }, 500 * rt.retries)
    }
  }

  function stop(message = '') {
    const rt = runtime.current
    rt.desired = false
    rt.run += 1
    rt.retries = 0
    rt.issueKey = ''
    rt.issueCount = 0
    rt.lastError = ''
    rt.bestFinalText = ''
    clearTimeout(rt.timer)
    rt.timer = null
    clearPending(rt)
    const recognition = rt.recognition
    rt.recognition = null
    setBrowserListening(false)
    setPreview(rt.confirmed)
    setAlert(false)
    setStatus(message)
    try { recognition?.abort() } catch { /* already stopped */ }
    stopTiny()
  }

  function start() {
    if (!canListen) return
    const rt = runtime.current
    if (rt.desired) return
    clearTimeout(rt.timer)
    rt.timer = null
    clearPending(rt)
    if (complete) {
      rt.confirmed = 0
      rt.unclear.clear()
      setUnclear([])
      setConfirmed(0)
      setPreview(0)
      setComplete(false)
    }
    rt.desired = true
    rt.run += 1
    rt.retries = 0
    rt.baseline = rt.confirmed
    rt.issueKey = ''
    rt.issueCount = 0
    rt.lastError = ''
    rt.bestFinalText = ''
    setHeard('')
    setAlert(false)
    if (browserMode) {
      setBrowserListening(true)
      setStatus('Starting microphone…')
      launch(rt, rt.run)
    } else {
      setBrowserListening(false)
      setStatus(rt.confirmed ? 'Listening — continue from your place.' : 'Listening — start reciting.')
      startTiny()
    }
  }

  function restart() {
    const rt = runtime.current
    rt.confirmed = 0
    rt.unclear.clear()
    rt.bestFinalText = ''
    setUnclear([])
    setConfirmed(0)
    setPreview(0)
    setComplete(false)
    setHeard('')
    stop('Reset to the beginning. Press listen when ready.')
  }

  function markNext() {
    if (complete) return
    const rt = runtime.current
    const next = Math.min(total, rt.confirmed + 1)
    if (next <= rt.confirmed) return
    clearPending(rt)
    clearTimeout(rt.timer)
    rt.timer = null
    rt.issueKey = ''
    rt.issueCount = 0
    setAlert(false)
    rt.confirmed = next
    setConfirmed(next)
    setPreview(next)
    if (next >= total) {
      finish()
      return
    }
    if (listening) {
      // Restart from the new confirmed baseline so the rest of the session is
      // scored from the word after the one marked manually.
      const recognition = rt.recognition
      rt.recognition = null
      try { recognition?.abort() } catch { /* already stopped */ }
      rt.run += 1
      rt.baseline = next
      rt.processedFinals = 0
      rt.issueKey = ''
      rt.issueCount = 0
      rt.lastError = ''
      rt.bestFinalText = ''
      setHeard('')
      if (browserMode) {
        setStatus('Starting microphone…')
        launch(rt, rt.run)
      } else {
        setStatus('Listening — continue from your place.')
        restartTiny()
      }
    } else {
      setStatus('')
    }
  }

  function acceptUnclear(index) {
    const rt = runtime.current
    if (!rt.unclear.has(index)) return
    rt.unclear.delete(index)
    setUnclear([...rt.unclear].sort((a, b) => a - b))
    if (complete && rt.unclear.size === 0) setStatus('Prayer complete — well done.')
  }

  function toggle() {
    if (listening) stop('Paused — press listen to continue.')
    else start()
  }

  const canRestart = confirmed > 0 || preview > confirmed || listening || complete || alert || heard !== ''
  const showManual = canListen && !complete && (listening || confirmed > 0 || alert)
  const progressPercent = total ? Math.round((confirmed / total) * 100) : 0
  const unclearIndices = new Set(unclear)
  const listenLabel = listening ? 'Stop' : complete ? 'Recite again' : confirmed > 0 ? 'Continue' : 'Listen'
  const listenAria = listening
    ? 'Stop listening'
    : complete
      ? 'Recite again from the beginning'
      : confirmed > 0
        ? 'Continue listening'
        : 'Start listening'
  const fallbackStatus = complete
    ? 'Prayer complete — well done.'
    : listening
      ? confirmed > 0
        ? 'Listening — continue from your place.'
        : 'Listening — start reciting.'
      : confirmed > 0
        ? 'Paused — press listen to continue.'
        : 'Press listen, then begin reciting.'
  const statusText = !canListen
    ? 'Live listening is not supported in this browser. You can still read the prayer and hide or show the text.'
    : (browserMode ? status : tinyStatus) || status || fallbackStatus

  return <div className="salah-page">
    <header className="salah-top">
      <div className="salah-top-bar">
        <Link className="salah-home" to="/salah" aria-label="Back to salah prayers">
          <ArrowLeft size={18} weight="bold" aria-hidden="true" />
          <span>Prayers</span>
        </Link>
        <div className="salah-heading">
          <h1>{prayer.label}</h1>
          <p>{category.title} · {prayer.summary}</p>
        </div>
        <span className="salah-top-tag" lang="ar" dir="rtl">{prayer.arabicLabel}</span>
      </div>
    </header>

    <main className="salah-main">
      <section className="salah-toolbar" aria-label="Recitation settings">
        <div className="salah-control-group" role="group" aria-label="Text language">
          <span className="salah-control-label">Text</span>
          <div className="salah-segment">
            <button type="button" aria-pressed={isArabic} onClick={() => onLanguage('ar')}>Arabic</button>
            <button type="button" aria-pressed={!isArabic} onClick={() => onLanguage('en')}>Meaning</button>
          </div>
        </div>
        <div className="salah-control-group" role="group" aria-label="Text visibility">
          <span className="salah-control-label">Words</span>
          <div className="salah-segment">
            <button type="button" aria-pressed={!hidden} onClick={() => onHidden(false)}>
              <Eye size={15} weight="bold" aria-hidden="true" />
              <span>Show</span>
            </button>
            <button type="button" aria-pressed={hidden} onClick={() => onHidden(true)}>
              <EyeSlash size={15} weight="bold" aria-hidden="true" />
              <span>Hide</span>
            </button>
          </div>
        </div>
        <button type="button" className="salah-reset" onClick={restart} disabled={!canRestart}>
          <ArrowCounterClockwise size={16} weight="bold" aria-hidden="true" />
          <span>Restart</span>
        </button>
      </section>

      <section className="salah-stage" aria-label="Live recitation">
        <div className="salah-wave-wrap">
          <KhutbaWaveform
            active={listening}
            synthetic={false}
            stream={browserMode ? null : tinyStream}
            ownMic={browserMode}
          />
          <button
            type="button"
            className={listening ? 'salah-listen is-listening' : 'salah-listen'}
            onClick={toggle}
            disabled={!canListen}
            aria-label={listenAria}
            aria-pressed={listening}
            title={canListen ? undefined : 'Live listening is not supported in this browser'}
          >
            {listening
              ? <Stop size={21} weight="fill" aria-hidden="true" />
              : <Play size={22} weight="fill" aria-hidden="true" />}
            <span>{listenLabel}</span>
          </button>
        </div>
        <p className={complete ? 'salah-status is-complete' : alert ? 'salah-status is-alerting' : 'salah-status'} role="status" aria-live="polite">
          {complete && <CheckCircle size={17} weight="fill" aria-hidden="true" />}
          <span>{statusText}</span>
        </p>
        {canListen && <div className="salah-heard-row">
          <p className="salah-heard">
            <span className="salah-heard-label">Heard</span>
            <span
              className={heard ? 'salah-heard-text' : 'salah-heard-text is-empty'}
              lang={heard && isArabic ? 'ar' : 'en'}
              dir={heard && isArabic ? 'rtl' : 'ltr'}
            >{heard || (listening ? 'Waiting for speech…' : 'Press listen to see the live transcript.')}</span>
          </p>
          {showManual && <button
            type="button"
            className="salah-mark"
            onClick={markNext}
            aria-label="Mark the next word as recited"
          >Mark next word done</button>}
        </div>}
      </section>

      {alert && <div className="salah-alert" role="alert">
        <WarningCircle size={21} weight="fill" aria-hidden="true" />
        <p>
          <strong>Not quite.</strong>{' '}
          {hidden
            ? 'That does not match the next words. Continue from the outlined space — listening is still on.'
            : 'That does not match the next words. Continue from the highlighted word — listening is still on.'}
          {' '}If the microphone missed you, select Mark next word done.
        </p>
      </div>}

      <section className="salah-reader" aria-label={`${prayer.label} in ${LANGUAGES[lang].label}`} ref={panelRef} tabIndex={0}>
        <div className="salah-reader-progress" aria-hidden="true">
          <span style={{ width: `${progressPercent}%` }} />
        </div>
        <div className="salah-reader-meta">
          <span className="salah-reader-mode">{LANGUAGES[lang].label}</span>
          <span className="salah-reader-count">
            {confirmed} of {total} words{unclear.length > 0 ? ` · ${unclear.length} unclear` : ''}
          </span>
        </div>
        <p
          className={isArabic ? 'salah-text salah-text-ar' : 'salah-text salah-text-en'}
          lang={isArabic ? 'ar' : 'en'}
          dir={isArabic ? 'rtl' : 'ltr'}
        >
          {tokens.map((token, index) => {
            const visible = !hidden || index < confirmed
            const isNext = index === confirmed && !complete
            const isUnclear = unclearIndices.has(index)
            let className = 'salah-word'
            if (visible) className += ' is-visible'
            else className += ' is-masked'
            if (index < confirmed) className += isUnclear ? ' is-unclear' : ' is-done'
            else if (index < preview && visible) className += ' is-active'
            else if (isNext && !alert) className += ' is-next'
            if (alert && isNext) className += ' is-warning'
            return <span key={index}>
              {index > 0 ? ' ' : null}
              {isUnclear
                ? <button
                  type="button"
                  ref={element => { wordRefs.current[index] = element }}
                  className={`${className} salah-word-button`}
                  onClick={() => acceptUnclear(index)}
                  title="Mark this unclear word as recited"
                >
                  {token.raw}
                  <span className="sr-only"> — unclear. Select to mark as recited.</span>
                </button>
                : <span
                  ref={element => { wordRefs.current[index] = element }}
                  className={className}
                  aria-hidden={visible ? undefined : true}
                >{token.raw}</span>}
            </span>
          })}
        </p>
        <footer className="salah-reader-foot">
          <span>Source</span>
          <p>{prayer.source}</p>
        </footer>
      </section>
    </main>
  </div>
}
