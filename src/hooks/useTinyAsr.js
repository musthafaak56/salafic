import { useCallback, useEffect, useRef, useState } from 'react'
import { TinyAsrEngine, tailWords, tinyAsrErrorInfo, tinyAsrSupported } from '../lib/tinyasr'

export function useTinyAsr({ lang, onTranscript, onUnavailable } = {}) {
  const supported = tinyAsrSupported()
  const [listening, setListening] = useState(false)
  const [status, setStatus] = useState('')
  const [heard, setHeard] = useState('')
  const [stream, setStream] = useState(null)
  const engineRef = useRef(null)
  const onTranscriptRef = useRef(onTranscript)
  const onUnavailableRef = useRef(onUnavailable)
  const langRef = useRef(lang)
  onTranscriptRef.current = onTranscript
  onUnavailableRef.current = onUnavailable
  langRef.current = lang

  const handleFailure = useCallback((error) => {
    const info = tinyAsrErrorInfo(error)
    setListening(false)
    const handled = onUnavailableRef.current?.(info)
    setStatus(handled ? '' : info.message)
  }, [])

  const getEngine = useCallback(() => {
    if (engineRef.current) return engineRef.current
    const engine = new TinyAsrEngine({
      onStatus: message => setStatus(message),
      onTranscript: text => {
        setHeard(tailWords(text, 4))
        onTranscriptRef.current?.(text)
      },
      onError: (_message, error) => handleFailure(error),
      onStream: value => setStream(value),
    })
    engineRef.current = engine
    return engine
  }, [handleFailure])

  const startWith = useCallback(async (nextLang) => {
    if (!supported) return
    const engine = getEngine()
    setListening(true)
    setHeard('')
    setStatus('Preparing speech recognition…')
    try {
      await engine.start(nextLang)
      setStatus(current => (current === 'Preparing speech recognition…' ? '' : current))
    } catch (error) {
      handleFailure(error)
    }
  }, [getEngine, handleFailure, supported])

  const start = useCallback(() => startWith(langRef.current), [startWith])

  const stop = useCallback(() => {
    setListening(false)
    setStatus('')
    engineRef.current?.stop()
  }, [])

  const restart = useCallback(async (nextLang) => {
    const engine = engineRef.current
    if (!engine) return
    setHeard('')
    setStatus('Preparing speech recognition…')
    await engine.stop()
    if (!supported) return
    try {
      await engine.start(nextLang ?? langRef.current)
      setStatus(current => (current === 'Preparing speech recognition…' ? '' : current))
    } catch (error) {
      handleFailure(error)
    }
  }, [handleFailure, supported])

  useEffect(() => () => {
    engineRef.current?.dispose()
    engineRef.current = null
  }, [])

  return { supported, listening, status, heard, stream, start, stop, restart }
}
