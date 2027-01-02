import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, CaretLeft, CaretRight, GearSix, Play, Stop } from '@phosphor-icons/react'
import KhutbaRecentNav from '../components/KhutbaRecentNav'
import KhutbaWaveform from '../components/KhutbaWaveform'
import { editions, flattenSentences, fullDate } from '../lib/khutbaCatalog'
import { bestMatch, followSentence } from '../lib/khutba'
import { tailWords } from '../lib/tinyasr'
import { useTinyAsr } from '../hooks/useTinyAsr'

const LANGUAGES = [
  { value: 'ar-SA', label: 'Standard Arabic (ar-SA)' },
  { value: 'ar-AE', label: 'Gulf Arabic (ar-AE)' },
  { value: 'ar', label: 'Arabic (ar)' },
]
const LANGUAGE_KEY = 'salafic.khutba.language'
const MAX_BUFFER_WORDS = 40

function savedLanguage() {
  try {
    const value = localStorage.getItem(LANGUAGE_KEY)
    return LANGUAGES.some(language => language.value === value) ? value : LANGUAGES[0].value
  } catch {
    return LANGUAGES[0].value
  }
}

export default function KhutbaLive() {
  const { date } = useParams()
  const khutba = date ? editions.find(k => k.date === date) : editions[0]
  if (!khutba) return <main className="khutba-listen-missing">
    <h1>Khutba not found</h1>
    <Link to="/uae">Browse khutbas</Link>
  </main>
  return <LiveExperience key={khutba.date} khutba={khutba} />
}

function LiveExperience({ khutba }) {
  const Recognition = typeof window !== 'undefined'
    ? window.SpeechRecognition || window.webkitSpeechRecognition
    : null
  const sentences = useMemo(() => flattenSentences(khutba), [khutba])
  const [sentenceIndex, setSentenceIndex] = useState(0)
  const [lang, setLang] = useState(savedLanguage)
  const [followStatus, setFollowStatus] = useState('')
  const [browserFallback, setBrowserFallback] = useState(false)
  const [browserListening, setBrowserListening] = useState(false)
  const [browserStatus, setBrowserStatus] = useState('')
  const [browserHeard, setBrowserHeard] = useState('')
  const indexRef = useRef(0)
  const langRef = useRef(lang)
  langRef.current = lang
  const browser = useRef({
    run: 0,
    desired: false,
    recognition: null,
    timer: null,
    finalText: '',
    sessionFinals: 0,
    retries: 0,
    startedAt: 0,
    lang: savedLanguage(),
  })

  const handleTranscript = useCallback((text) => {
    const trimmed = text.trim()
    const match = bestMatch(trimmed ? [trimmed] : [], sentences)
    const current = indexRef.current
    const next = followSentence(match, current)
    if (next !== current) {
      indexRef.current = next
      setSentenceIndex(next)
    }
    if (match.index >= 0) setFollowStatus('Following the khutba.')
    else if (trimmed) setFollowStatus('Hearing Arabic — looking for the sentence…')
    else setFollowStatus('Listening — waiting for Arabic speech…')
  }, [sentences])

  const {
    supported,
    listening: tinyListening,
    status: tinyStatus,
    heard: tinyHeard,
    stream: tinyStream,
    start,
    stop,
    restart,
  } = useTinyAsr({ lang, onTranscript: handleTranscript, onUnavailable: handleTinyUnavailable })

  const browserMode = !supported || browserFallback
  const canListen = browserMode ? Boolean(Recognition) : supported
  const listening = browserMode ? browserListening : tinyListening
  const heard = browserMode ? browserHeard : tinyHeard
  const engineStatus = browserMode ? browserStatus : tinyStatus
  const statusText = !canListen
    ? 'Live listening needs a browser with microphone and speech recognition support. You can still step through sentences below.'
    : browserMode
      ? engineStatus || (browserListening ? 'Listening — waiting for Arabic speech…' : '')
      : engineStatus || (tinyListening ? followStatus || 'Listening — waiting for Arabic speech…' : '')

  const sentence = sentences[sentenceIndex] ?? sentences[0]
  const total = sentences.length

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    browser.current.lang = lang
  }, [lang])

  useEffect(() => () => {
    const rt = browser.current
    rt.desired = false
    rt.run += 1
    clearTimeout(rt.timer)
    rt.timer = null
    const recognition = rt.recognition
    rt.recognition = null
    try { recognition?.abort() } catch { /* already stopped */ }
  }, [])

  // Keep the screen awake while the microphone is following the khutba.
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

  function launchBrowser(rt, run) {
    if (!rt.desired || rt.run !== run || !Recognition) return
    const recognition = new Recognition()
    rt.recognition = recognition
    rt.sessionFinals = 0
    recognition.lang = rt.lang
    recognition.continuous = true
    recognition.interimResults = true
    recognition.maxAlternatives = 5
    recognition.onstart = () => {
      if (rt.recognition !== recognition || rt.run !== run) return
      rt.startedAt = Date.now()
      setBrowserStatus(rt.finalText ? 'Following the khutba.' : 'Listening — waiting for Arabic speech…')
    }
    recognition.onresult = (event) => {
      if (rt.recognition !== recognition || rt.run !== run) return
      const results = event.results
      const last = results.length - 1
      const start = Math.max(event.resultIndex ?? 0, rt.sessionFinals)
      let prefix = rt.finalText
      let committed = rt.finalText
      let anyFinal = false
      let lastFinal = false
      let candidates = [rt.finalText]
      for (let i = start; i <= last; i++) {
        const result = results[i]
        if (i === last) {
          const alternatives = []
          for (let a = 0; a < result.length; a++) {
            const text = result[a]?.transcript?.trim()
            if (text) alternatives.push(text)
          }
          if (!alternatives.length) alternatives.push('')
          candidates = alternatives.map(text => (prefix && text ? prefix + ' ' + text : prefix || text))
          if (result.isFinal) {
            committed = candidates[0]
            rt.sessionFinals = i + 1
            anyFinal = true
            lastFinal = true
          }
          break
        }
        const text = result[0]?.transcript?.trim()
        if (text) prefix = prefix ? prefix + ' ' + text : text
        if (result.isFinal) {
          committed = prefix
          rt.sessionFinals = i + 1
          anyFinal = true
        }
      }
      rt.retries = 0
      const match = bestMatch(candidates, sentences)
      if (anyFinal) {
        // When one of the alternative hypotheses matched a sentence, keep that
        // wording in the buffer for the next recognition session.
        const chosen = lastFinal && match.index >= 0 && match.transcript ? match.transcript : committed
        rt.finalText = tailWords(chosen, MAX_BUFFER_WORDS)
      }
      const current = indexRef.current
      const next = followSentence(match, current)
      if (next !== current) {
        indexRef.current = next
        setSentenceIndex(next)
      }
      const spoken = tailWords(candidates[0] ?? '', 16)
      setBrowserHeard(tailWords(candidates[0] ?? '', 4))
      setBrowserStatus(match.index >= 0
        ? 'Following the khutba.'
        : spoken
          ? 'Hearing Arabic — looking for the sentence…'
          : 'Listening — waiting for Arabic speech…')
    }
    recognition.onerror = (event) => {
      if (rt.recognition !== recognition || rt.run !== run) return
      const error = event.error
      if (error === 'not-allowed' || error === 'service-not-allowed') {
        stopBrowser('Microphone access was denied. Allow access or use Previous and Next to browse sentences.')
      } else if (error === 'audio-capture') {
        stopBrowser('No microphone was found. Check the microphone or use Previous and Next to browse sentences.')
      } else if (error === 'language-not-supported') {
        stopBrowser('This browser does not support the selected language. Choose another recognition language or use Chrome or Edge.')
      } else if (error === 'network') {
        setBrowserStatus('Speech service unreachable — retrying…')
      }
      // no-speech, aborted, and network failures end the session; onend reconnects.
    }
    recognition.onend = () => {
      if (rt.recognition !== recognition || rt.run !== run) return
      rt.recognition = null
      if (!rt.desired) return
      if (rt.retries > 0 && Date.now() - rt.startedAt > 5000) rt.retries = 0
      rt.retries += 1
      const delay = Math.min(4000, 300 * 2 ** Math.min(rt.retries - 1, 4))
      setBrowserStatus('Reconnecting microphone…')
      rt.timer = setTimeout(() => {
        rt.timer = null
        if (rt.desired && rt.run === run) launchBrowser(rt, run)
      }, delay)
    }
    try {
      recognition.start()
    } catch {
      rt.recognition = null
      if (!rt.desired || rt.run !== run) return
      rt.retries += 1
      if (rt.retries > 6) {
        stopBrowser('Speech recognition could not start. Use Previous and Next to browse sentences.')
        return
      }
      setBrowserStatus('Reconnecting microphone…')
      rt.timer = setTimeout(() => {
        rt.timer = null
        if (rt.desired && rt.run === run) launchBrowser(rt, run)
      }, 500 * rt.retries)
    }
  }

  function stopBrowser(message = '') {
    const rt = browser.current
    rt.desired = false
    rt.run += 1
    rt.finalText = ''
    rt.sessionFinals = 0
    rt.retries = 0
    clearTimeout(rt.timer)
    rt.timer = null
    const recognition = rt.recognition
    rt.recognition = null
    setBrowserListening(false)
    setBrowserStatus(message)
    try { recognition?.abort() } catch { /* already stopped */ }
  }

  function startBrowser() {
    if (!Recognition) return
    const rt = browser.current
    if (rt.desired) return
    clearTimeout(rt.timer)
    rt.timer = null
    rt.desired = true
    rt.run += 1
    rt.finalText = ''
    rt.sessionFinals = 0
    rt.retries = 0
    rt.lang = langRef.current
    setBrowserListening(true)
    setBrowserHeard('')
    setBrowserStatus('Starting microphone…')
    launchBrowser(rt, rt.run)
  }

  function restartBrowser(message) {
    const rt = browser.current
    rt.finalText = ''
    rt.sessionFinals = 0
    rt.retries = 0
    const recognition = rt.recognition
    rt.recognition = null
    clearTimeout(rt.timer)
    rt.timer = null
    try { recognition?.abort() } catch { /* already stopped */ }
    if (message !== undefined) setBrowserStatus(message)
    const run = rt.run
    rt.timer = setTimeout(() => {
      rt.timer = null
      if (rt.desired && rt.run === run) launchBrowser(rt, run)
    }, 150)
  }

  function handleTinyUnavailable(info) {
    if (!info.fallback || !Recognition) return false
    setBrowserFallback(true)
    startBrowser()
    return true
  }

  function changeLanguage(value) {
    langRef.current = value
    setLang(value)
    try { localStorage.setItem(LANGUAGE_KEY, value) } catch { /* storage unavailable */ }
    if (!listening) return
    if (browserMode) {
      browser.current.lang = value
      restartBrowser('Switching recognition language…')
    } else {
      setFollowStatus('Listening — waiting for Arabic speech…')
      restart(value)
    }
  }

  function navigate(next) {
    if (next < 0 || next >= total) return
    indexRef.current = next
    setSentenceIndex(next)
    if (!listening) return
    if (browserMode) {
      restartBrowser()
    } else {
      setFollowStatus('Listening — waiting for Arabic speech…')
      restart()
    }
  }

  function toggle() {
    if (listening) {
      if (browserMode) stopBrowser()
      else {
        stop()
        setFollowStatus('')
      }
      return
    }
    indexRef.current = sentenceIndex
    if (browserMode) {
      startBrowser()
      return
    }
    setFollowStatus('Listening — waiting for Arabic speech…')
    start()
  }

  const partLabel = sentence.part === 1 ? 'First khutbah' : 'Second khutbah'

  return <div className="khutba-listen">
    <header className="khutba-listen-top">
      <div className="khutba-listen-bar">
        <Link className="khutba-listen-back" to={`/uae/khutba/${khutba.date}`} aria-label="Back to khutba reader">
          <ArrowLeft size={18} weight="bold" aria-hidden="true" />
          <span>Khutba</span>
        </Link>
        <div className="khutba-listen-heading">
          <strong title={khutba.title}>{khutba.title}</strong>
        </div>
        <KhutbaRecentNav currentDate={khutba.date} className="khutba-listen-recent" label="Choose a recent khutba" live />
        <details className="khutba-listen-settings">
          <summary aria-label="Listening settings"><GearSix size={19} aria-hidden="true" /></summary>
          <div className="khutba-listen-settings-panel">
            <label className="khutba-language">
              <span>Recognition language</span>
              <select value={lang} onChange={event => changeLanguage(event.target.value)}>
                {LANGUAGES.map(language => <option key={language.value} value={language.value}>{language.label}</option>)}
              </select>
            </label>
            <p>{browserMode
              ? 'Audio is processed by your browser’s speech service and is never saved here.'
              : 'Audio is processed on this device by tinyasr and is never uploaded or saved here. The first listen downloads a ~31 MB Arabic speech model.'}</p>
          </div>
        </details>
      </div>
    </header>

    <main className="khutba-listen-main">
      <section className="khutba-listen-sentence khutba-listen-ar" aria-label="Current Arabic sentence" key={`ar-${sentenceIndex}`}>
        <p lang="ar" dir="rtl" className="khutba-listen-ar-text">{sentence.ar}</p>
      </section>

      <section className="khutba-listen-stage" aria-label="Live listening">
        <div className="khutba-listen-wave-wrap">
          <KhutbaWaveform
            active={listening}
            synthetic={false}
            stream={browserMode ? null : tinyStream}
            ownMic={browserMode}
          />
          <button
            type="button"
            className={listening ? 'khutba-listen-toggle is-listening' : 'khutba-listen-toggle'}
            onClick={toggle}
            disabled={!canListen}
            aria-label={listening ? 'Stop listening' : 'Start listening'}
            aria-pressed={listening}
            title={canListen ? (listening ? 'Stop listening' : 'Start listening') : 'Live listening is not supported in this browser'}
          >
            {listening
              ? <Stop size={26} weight="fill" aria-hidden="true" />
              : <Play size={28} weight="fill" aria-hidden="true" />}
          </button>
        </div>
        {statusText && <p className="khutba-listen-status" role="status" aria-live="polite">{statusText}</p>}
        {canListen && <div className="khutba-listen-heard-row">
          <span className="khutba-listen-heard-label">Heard</span>
          <span
            className={heard ? 'khutba-listen-heard-text' : 'khutba-listen-heard-text is-empty'}
            lang={heard ? 'ar' : 'en'}
            dir={heard ? 'rtl' : 'ltr'}
          >
            {heard || (listening ? 'Waiting for speech…' : 'Press listen to see the last 4 words.')}
          </span>
        </div>}
      </section>

      <section className="khutba-listen-sentence khutba-listen-en" aria-label="English translation of the current sentence" key={`en-${sentenceIndex}`}>
        <p lang="en" className="khutba-listen-en-text">{sentence.en}</p>
      </section>

      <footer className="khutba-listen-footer">
        <button type="button" className="khutba-listen-step" aria-label="Previous sentence" disabled={!sentenceIndex} onClick={() => navigate(sentenceIndex - 1)}>
          <CaretLeft size={17} weight="bold" aria-hidden="true" />
          <span className="khutba-listen-step-long">Previous sentence</span>
          <span className="khutba-listen-step-short" aria-hidden="true">Previous</span>
        </button>
        <p className="khutba-listen-count">
          <span>{partLabel}</span>
          <span aria-hidden="true">·</span>
          <span>Sentence {sentenceIndex + 1} of {total}</span>
          <span className="sr-only">· {fullDate(khutba.date)}</span>
        </p>
        <button type="button" className="khutba-listen-step" aria-label="Next sentence" disabled={sentenceIndex === total - 1} onClick={() => navigate(sentenceIndex + 1)}>
          <span className="khutba-listen-step-long">Next sentence</span>
          <span className="khutba-listen-step-short" aria-hidden="true">Next</span>
          <CaretRight size={17} weight="bold" aria-hidden="true" />
        </button>
      </footer>
    </main>
  </div>
}
