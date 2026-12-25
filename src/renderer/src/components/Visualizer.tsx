import { useEffect, useRef, type JSX } from 'react'
import { getAnalyser, usePlayer } from '../store/player'
import { useSettings } from '../store/settings'
import { isTauri, rustAudio } from '../lib/tauri-bridge'
import { createBarsWebGL } from '../lib/webgl-vis'

const BARS = 72
const FIRST_BIN = 2
const LAST_BIN = 300
const RELEASE = 0.9
const SETTLED = 0.004

/**
 * Log-spaced visualizer along the bottom edge, tinted with the accent color of the cover.
 * Uses a single-pass WebGL1 fragment shader (~0% CPU, silky on GT 710) with Canvas2D fallback.
 */
export default function Visualizer(): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const playing = usePlayer((s) => s.playing)
  const style = useSettings((s) => s.visualizerStyle)

  useEffect(() => {
    const element = canvas.current
    if (!element) return
    const glVis = createBarsWebGL(element, BARS)
    const context = glVis ? null : element.getContext('2d')
    if (!glVis && !context) return

    const levels = new Float32Array(BARS)
    const ranges = Array.from({ length: BARS }, (_, i) => {
      const lo = Math.round(FIRST_BIN * (LAST_BIN / FIRST_BIN) ** (i / BARS))
      const hi = Math.round(FIRST_BIN * (LAST_BIN / FIRST_BIN) ** ((i + 1) / BARS))
      return [lo, Math.max(hi, lo + 1)] as const
    })
    let spectrum: Uint8Array<ArrayBuffer> | null = null
    let rustSpectrum: number[] | null = null
    let width = 0
    let height = 0
    let rgb = '255, 255, 255'
    let rgbTuple: [number, number, number] = [255, 255, 255]
    let cachedFill: CanvasGradient | null = null
    let cachedFillKey = ''
    let frame = 0
    let lastDraw = 0
    let raf = 0

    const modeInt = style === 'wave' ? 1 : style === 'radial' ? 2 : style === 'minimal' ? 3 : 0

    const resize = (): void => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const box = element.getBoundingClientRect()
      width = box.width
      height = box.height
      const pw = Math.max(1, Math.round(width * ratio))
      const ph = Math.max(1, Math.round(height * ratio))
      if (glVis) {
        glVis.resize(pw, ph)
      } else if (context) {
        element.width = pw
        element.height = ph
        context.setTransform(ratio, 0, 0, ratio, 0, 0)
        cachedFill = null
      }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()

    const readColor = (): void => {
      const cs = getComputedStyle(document.documentElement)
      const ch = (name: string): number => Math.round(Number(cs.getPropertyValue(name)) || 255)
      rgbTuple = [ch('--ar'), ch('--ag'), ch('--ab')]
      rgb = `${rgbTuple[0]}, ${rgbTuple[1]}, ${rgbTuple[2]}`
    }
    readColor()

    const draw = (now: number): void => {
      raf = 0
      if (document.hidden) return

      const minStep = glVis ? 16 : 32
      if (now - lastDraw < minStep) {
        if (playing) raf = requestAnimationFrame(draw)
        return
      }
      lastDraw = now

      const analyser = !isTauri && playing ? getAnalyser() : null
      if (analyser) {
        spectrum ??= new Uint8Array(analyser.frequencyBinCount)
        analyser.getByteFrequencyData(spectrum)
      }

      let peak = 0
      for (let i = 0; i < BARS; i++) {
        let target = 0
        if (isTauri && playing && rustSpectrum && i < rustSpectrum.length) {
          target = rustSpectrum[i] / 255
        } else if (analyser && spectrum) {
          const [lo, hi] = ranges[i]
          let sum = 0
          for (let bin = lo; bin < hi; bin++) sum += spectrum[bin]
          target = Math.min(1, (sum / (hi - lo) / 255) * (1 + (i / BARS) * 0.9)) ** 1.25
        }
        levels[i] = Math.max(target, levels[i] * RELEASE)
        peak = Math.max(peak, levels[i])
      }

      if (frame++ % 24 === 0) readColor()

      if (glVis) {
        glVis.render(levels, rgbTuple, modeInt)
      } else if (context) {
        context.clearRect(0, 0, width, height)
        const fillKey = `${height}:${rgb}:${style}`
        if (!cachedFill || cachedFillKey !== fillKey) {
          const fill = context.createLinearGradient(0, height, 0, 0)
          fill.addColorStop(0, `rgba(${rgb}, 0.42)`)
          fill.addColorStop(1, `rgba(${rgb}, 0)`)
          cachedFill = fill
          cachedFillKey = fillKey
        }
        context.fillStyle = cachedFill

        if (style === 'wave') {
          context.beginPath()
          context.moveTo(0, height)
          for (let i = 0; i < BARS; i++) {
            const x = (i / (BARS - 1)) * width
            const y = height - Math.max(2, levels[i] * height * 0.88)
            if (i === 0) {
              context.lineTo(x, y)
            } else {
              const px = ((i - 1) / (BARS - 1)) * width
              const py = height - Math.max(2, levels[i - 1] * height * 0.88)
              context.quadraticCurveTo(px, py, (px + x) * 0.5, (py + y) * 0.5)
            }
          }
          context.lineTo(width, height)
          context.closePath()
          context.fill()
          context.strokeStyle = `rgba(${rgb}, 0.58)`
          context.lineWidth = 2
          context.stroke()
        } else if (style === 'radial') {
          const cx = width * 0.5
          const cy = height
          const baseR = Math.max(24, Math.min(height * 0.42, 72))
          context.strokeStyle = `rgba(${rgb}, 0.46)`
          context.lineWidth = 3
          context.lineCap = 'round'
          context.beginPath()
          for (let i = 0; i < BARS; i++) {
            const ang = Math.PI + (i / (BARS - 1)) * Math.PI
            const len = 4 + levels[i] * height * 0.52
            context.moveTo(cx + Math.cos(ang) * baseR, cy + Math.sin(ang) * baseR)
            context.lineTo(cx + Math.cos(ang) * (baseR + len), cy + Math.sin(ang) * (baseR + len))
          }
          context.stroke()
        } else if (style === 'minimal') {
          const segW = width / BARS
          for (let i = 0; i < BARS; i++) {
            const alpha = 0.08 + levels[i] * 0.72
            context.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`
            context.fillRect(i * segW + 1, height - 3 - levels[i] * 14, Math.max(2, segW - 2), 3)
          }
        } else {
          const step = width / BARS
          const barWidth = Math.max(2, step * 0.62)
          const radius = barWidth / 2
          context.beginPath()
          for (let i = 0; i < BARS; i++) {
            const barHeight = Math.max(3, levels[i] * height * 0.95)
            context.roundRect(
              i * step + (step - barWidth) / 2,
              height - barHeight,
              barWidth,
              barHeight,
              radius
            )
          }
          context.fill()
        }
      }

      if (playing || peak > SETTLED) raf = requestAnimationFrame(draw)
    }

    let unsubSpectrum: (() => void) | null = null
    if (isTauri) {
      void rustAudio.setVisualizerActive(playing && !document.hidden)
      unsubSpectrum = rustAudio.onSpectrum((bars) => {
        rustSpectrum = bars
        if (!raf && !document.hidden) raf = requestAnimationFrame(draw)
      })
    }

    const onVisibility = (): void => {
      if (isTauri) {
        void rustAudio.setVisualizerActive(playing && !document.hidden)
      }
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf)
          raf = 0
        }
      } else if (!raf && playing) {
        raf = requestAnimationFrame(draw)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    if (!document.hidden) raf = requestAnimationFrame(draw)

    return () => {
      if (raf) cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibility)
      observer.disconnect()
      unsubSpectrum?.()
      glVis?.dispose()
      if (isTauri) void rustAudio.setVisualizerActive(false)
    }
  }, [playing, style])

  return <canvas ref={canvas} className="visualizer" aria-hidden="true" />
}
