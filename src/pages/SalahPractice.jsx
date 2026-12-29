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

const LANGUAGES = {
  ar: { code: 'ar-SA', label: 'Arabic' },
  en: { code: 'en-US', label: 'Meaning' },
}
const HIDDEN_KEY = 'salafic:salah-hidden'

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
  const [revealed, setRevealed] = useState(0)
  const [listening, setListening] = useState(false)
  const [complete, setComplete] = useState(false)
  const [alert, setAlert] = useState(false)
  const [status, setStatus] = useState('')

  const runtime = useRef({
    run: 0,
    desired: false,
    recognition: null,
    timer: null,
    retries: 0,
    startedAt: 0,
    baseline: 0,
    confirmed: 0,
    processedFinals: 0,
    issueKey: '',
    issueCount: 0,
  })
  const panelRef = useRef(null)
  const wordRefs = useRef([])

  // Stop the microphone and any pending reconnect when leaving this prayer.
  useEffect(() => () => {
    const rt = runtime.current
    rt.desired = false
    rt.run += 1
    clearTimeout(rt.timer)
    rt.timer = null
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

  const shown = Math.max(confirmed, preview)
  const focusIndex = Math.min(
    total - 1,
    hidden
      ? Math.max(0, shown - 1)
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

  function finish() {
    const rt = runtime.current
    rt.desired = false
    rt.run += 1
    clearTimeout(rt.timer)
    rt.timer = null
    const recognition = rt.recognition
    rt.recognition = null
    rt.confirmed = total
    rt.issueKey = ''
    rt.issueCount = 0
    setConfirmed(total)
    setPreview(total)
    setRevealed(total)
    setComplete(true)
    setListening(false)
    setAlert(false)
    setStatus('Prayer complete — well done.')
    try { recognition?.abort() } catch { /* already stopped */ }
  }

  function launch(rt, run) {
    if (!rt.desired || rt.run !== run || !Recognition) return
    const recognition = new Recognition()
    rt.recognition = recognition
    // Every browser recognition session is scored from the words already
    // confirmed before it began, so interim revisions never double-count.
    rt.baseline = rt.confirmed
    rt.processedFinals = 0
    rt.issueKey = ''
    rt.issueCount = 0
    setPreview(rt.confirmed)
    recognition.lang = LANGUAGES[lang].code
    recognition.continuous = true
    recognition.interimResults = true
    recognition.maxAlternatives = 5

    recognition.onstart = () => {
      if (rt.recognition !== recognition || rt.run !== run) return
      rt.startedAt = Date.now()
      setStatus(rt.confirmed ? 'Listening — continue from your place.' : 'Listening — start reciting.')
    }

    recognition.onresult = (event) => {
      if (rt.recognition !== recognition || rt.run !== run) return
      rt.retries = 0
      const results = event.results
      let finalText = ''
      let finals = 0
      let lastResult = null
      for (let index = 0; index < results.length; index++) {
        const result = results[index]
        if (result.isFinal) {
          finals += 1
          const text = result[0]?.transcript?.trim()
          if (text) finalText = finalText ? finalText + ' ' + text : text
        } else {
          lastResult = result
        }
      }
      const finalChanged = finals > rt.processedFinals
      rt.processedFinals = finals

      if (finalChanged) {
        const score = bestRecitation(target, rt.baseline, [finalText], lang)
        const reached = Math.max(rt.confirmed, Math.min(total, rt.baseline + score.progress))
        if (reached !== rt.confirmed) {
          rt.confirmed = reached
          setConfirmed(reached)
          setRevealed(value => Math.max(value, reached))
        }
        if (reached >= total) {
          finish()
          return
        }
        if (score.error) {
          rememberAlert(true)
        } else if (score.heard > 0) {
          rememberAlert(false)
        }
      }

      let interimScore = null
      if (lastResult) {
        const candidates = []
        for (let alternative = 0; alternative < lastResult.length; alternative++) {
          const text = lastResult[alternative]?.transcript?.trim()
          if (!text) continue
          candidates.push(finalText ? finalText + ' ' + text : text)
        }
        if (candidates.length) interimScore = bestRecitation(target, rt.baseline, candidates, lang)
      }

      if (!interimScore) {
        setPreview(rt.confirmed)
        return
      }
      const previewCount = Math.max(rt.confirmed, Math.min(total, rt.baseline + interimScore.progress))
      setPreview(previewCount)
      setRevealed(value => Math.max(value, previewCount))

      if (!interimScore.complete && interimScore.error && interimScore.wrongKey) {
        // A single noisy interim guess is ignored. The same unexpected word
        // across consecutive updates is a real mismatch worth flagging.
        const issue = `${rt.baseline + interimScore.progress}:${interimScore.wrongKey}`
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
        setStatus('Speech service unreachable — retrying…')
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
      setStatus('Reconnecting microphone…')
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
      setStatus('Reconnecting microphone…')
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
    clearTimeout(rt.timer)
    rt.timer = null
    const recognition = rt.recognition
    rt.recognition = null
    setListening(false)
    setPreview(rt.confirmed)
    setAlert(false)
    setStatus(message)
    try { recognition?.abort() } catch { /* already stopped */ }
  }

  function start() {
    if (!Recognition) return
    const rt = runtime.current
    if (rt.desired) return
    clearTimeout(rt.timer)
    rt.timer = null
    if (complete) {
      rt.confirmed = 0
      setConfirmed(0)
      setPreview(0)
      setRevealed(0)
      setComplete(false)
    }
    rt.desired = true
    rt.run += 1
    rt.retries = 0
    rt.baseline = rt.confirmed
    rt.issueKey = ''
    rt.issueCount = 0
    setAlert(false)
    setListening(true)
    setStatus('Starting microphone…')
    launch(rt, rt.run)
  }

  function restart() {
    const rt = runtime.current
    rt.confirmed = 0
    setConfirmed(0)
    setRevealed(0)
    setComplete(false)
    stop('Reset to the beginning. Press listen when ready.')
  }

  function toggle() {
    if (listening) stop('Paused — press listen to continue.')
    else start()
  }

  const canRestart = confirmed > 0 || revealed > 0 || preview > confirmed || listening || complete || alert
  const progressPercent = total ? Math.round((confirmed / total) * 100) : 0
  const listenLabel = listening ? 'Stop' : complete ? 'Recite again' : confirmed > 0 ? 'Continue' : 'Listen'
  const listenAria = listening
    ? 'Stop listening'
    : complete
      ? 'Recite again from the beginning'
      : confirmed > 0
        ? 'Continue listening'
        : 'Start listening'
  const statusText = !Recognition
    ? 'Live listening works in Chrome or Edge. You can still read the prayer and hide or show the text.'
    : status || (complete
      ? 'Prayer complete — well done.'
      : confirmed > 0
        ? 'Paused — press listen to continue.'
        : 'Press listen, then begin reciting.')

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
          <KhutbaWaveform active={listening} />
          <button
            type="button"
            className={listening ? 'salah-listen is-listening' : 'salah-listen'}
            onClick={toggle}
            disabled={!Recognition}
            aria-label={listenAria}
            aria-pressed={listening}
            title={Recognition ? undefined : 'Live listening works in Chrome or Edge'}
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
      </section>

      {alert && <div className="salah-alert" role="alert">
        <WarningCircle size={21} weight="fill" aria-hidden="true" />
        <p>
          <strong>Not quite.</strong>{' '}
          {hidden
            ? 'That does not match the next words. Continue from the outlined space — listening is still on.'
            : 'That does not match the next words. Continue from the highlighted word — listening is still on.'}
        </p>
      </div>}

      <section className="salah-reader" aria-label={`${prayer.label} in ${LANGUAGES[lang].label}`} ref={panelRef} tabIndex={0}>
        <div className="salah-reader-progress" aria-hidden="true">
          <span style={{ width: `${progressPercent}%` }} />
        </div>
        <div className="salah-reader-meta">
          <span className="salah-reader-mode">{LANGUAGES[lang].label}</span>
          <span className="salah-reader-count">{confirmed} of {total} words</span>
        </div>
        <p
          className={isArabic ? 'salah-text salah-text-ar' : 'salah-text salah-text-en'}
          lang={isArabic ? 'ar' : 'en'}
          dir={isArabic ? 'rtl' : 'ltr'}
        >
          {tokens.map((token, index) => {
            const visible = !hidden || index < revealed
            const isNext = index === confirmed && !complete
            let className = 'salah-word'
            if (visible) className += ' is-visible'
            else className += ' is-masked'
            if (index < confirmed) className += ' is-done'
            else if (index < preview) className += ' is-active'
            else if (isNext && !alert) className += ' is-next'
            if (alert && isNext) className += ' is-warning'
            return <span key={index}>
              {index > 0 ? ' ' : null}
              <span
                ref={element => { wordRefs.current[index] = element }}
                className={className}
                aria-hidden={visible ? undefined : true}
              >{token.raw}</span>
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
