import { useEffect, useRef } from 'react'

// Mirrored microphone waveform drawn through a horizontal center line.
// Uses Web Audio for live amplitude and falls back to a gentle synthetic
// animation when audio analysis is unavailable or blocked, unless the caller
// opts out to show a truthful idle line instead. Callers can also pass a
// microphone stream they already own (ownMic={false}).
export default function KhutbaWaveform({
  active,
  synthetic = true,
  stream: providedStream = null,
  ownMic = true,
}) {
  const canvasRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const context = canvas.getContext('2d')
    if (!context) return undefined

    let cancelled = false
    let frame = 0
    let width = 0
    let height = 0
    let mediaStream = null
    let ownsStream = false
    let audioContext = null
    let source = null
    let analyser = null
    let samples = null
    let phase = 0
    let smoothed = []
    const colors = { primary: '#2563eb', line: '#d9e4f3' }
    const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let reduced = motionQuery?.matches ?? false

    function readColors() {
      const style = getComputedStyle(canvas)
      colors.primary = style.getPropertyValue('--t-primary').trim() || colors.primary
      colors.line = style.getPropertyValue('--t-line').trim() || colors.line
    }

    function resize() {
      const rect = canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      width = rect.width
      height = rect.height
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    function draw() {
      if (!width || !height) resize()
      if (!width || !height) return
      context.clearRect(0, 0, width, height)
      const center = height / 2

      context.strokeStyle = colors.line
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(0, center)
      context.lineTo(width, center)
      context.stroke()

      const count = Math.max(21, Math.min(81, Math.floor(width / 10) | 1))
      const step = width / (count + 1)
      const barWidth = Math.max(2, Math.min(4, step * 0.38))
      const maxHalf = height * 0.42
      context.lineCap = 'round'
      context.lineWidth = barWidth
      context.strokeStyle = colors.primary

      for (let index = 0; index < count; index++) {
        let amplitude = 0.045
        if (active) {
          if (samples) {
            const bin = Math.min(samples.length - 1, Math.floor((index / count) * samples.length * 0.68))
            const raw = samples[bin] / 255
            const previous = smoothed[index] ?? 0
            const next = previous * 0.62 + raw * 0.38
            smoothed[index] = next
            amplitude = 0.07 + Math.min(1, Math.pow(next, 1.15) * 1.35) * 0.93
          } else if (synthetic) {
            if (reduced) {
              amplitude = 0.16
            } else {
              const wave = Math.sin(phase + index * 0.55) * Math.sin(phase * 0.7 + index * 0.19)
              amplitude = 0.12 + Math.abs(wave) * 0.5 * (0.78 + 0.22 * Math.sin(phase * 1.3))
            }
          }
        }
        const edge = Math.pow(Math.sin(((index + 0.5) / count) * Math.PI), 0.55)
        const half = Math.max(1.5, amplitude * maxHalf * (0.3 + 0.7 * edge))
        const x = step * (index + 1)
        context.beginPath()
        context.moveTo(x, center - half)
        context.lineTo(x, center + half)
        context.stroke()
      }
    }

    function tick() {
      if (cancelled) return
      if (analyser && samples) analyser.getByteFrequencyData(samples)
      phase += 0.045
      draw()
      if (!reduced) frame = requestAnimationFrame(tick)
    }

    function animate() {
      cancelAnimationFrame(frame)
      frame = 0
      if (reduced) {
        draw()
        return
      }
      frame = requestAnimationFrame(tick)
    }

    async function startAudio() {
      try {
        let media = providedStream
        if (!media) {
          if (!ownMic || !navigator.mediaDevices?.getUserMedia) return
          const AudioCtor = window.AudioContext || window.webkitAudioContext
          if (!AudioCtor) return
          media = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
          })
          if (cancelled) {
            media.getTracks().forEach(track => track.stop())
            return
          }
          ownsStream = true
        }
        const AudioCtor = window.AudioContext || window.webkitAudioContext
        if (!AudioCtor) return
        mediaStream = media
        audioContext = new AudioCtor()
        source = audioContext.createMediaStreamSource(mediaStream)
        analyser = audioContext.createAnalyser()
        analyser.fftSize = 256
        analyser.smoothingTimeConstant = 0.72
        samples = new Uint8Array(analyser.frequencyBinCount)
        source.connect(analyser)
        if (reduced) draw()
      } catch {
        // Keep the fallback waveform; speech recognition owns the microphone
        // permission error messaging.
      }
    }

    resize()
    readColors()
    const resizeObserver = new ResizeObserver(() => {
      resize()
      if (reduced || !active) draw()
    })
    resizeObserver.observe(canvas)
    const onMotionChange = () => {
      reduced = motionQuery?.matches ?? false
      animate()
    }
    motionQuery?.addEventListener?.('change', onMotionChange)
    const themeObserver = new MutationObserver(readColors)
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

    if (active) {
      animate()
      startAudio()
    } else {
      draw()
    }

    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      themeObserver.disconnect()
      motionQuery?.removeEventListener?.('change', onMotionChange)
      if (ownsStream) mediaStream?.getTracks().forEach(track => track.stop())
      try { source?.disconnect() } catch { /* already disconnected */ }
      if (audioContext && audioContext.state !== 'closed') audioContext.close().catch(() => {})
    }
  }, [active, synthetic, providedStream, ownMic])

  return <div className="khutba-listen-wave" aria-hidden="true"><canvas ref={canvasRef} /></div>
}
