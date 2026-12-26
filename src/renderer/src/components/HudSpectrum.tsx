import { useEffect, useRef, type JSX } from 'react'
import { rustAudio } from '../lib/tauri-bridge'
import { createBarsWebGL } from '../lib/webgl-vis'
import { usePlayer } from '../store/player'
import { useSettings } from '../store/settings'
import type { Rgb } from '../lib/cover'

const BANDS = 32
const CURVE_POINTS = 56

function smoothSpatial(arr: Float32Array): void {
  const len = arr.length
  for (let pass = 0; pass < 2; pass++) {
    let prev = arr[0]
    for (let i = 0; i < len; i++) {
      const next = arr[Math.min(len - 1, i + 1)]
      const cur = arr[i]
      arr[i] = prev * 0.22 + cur * 0.56 + next * 0.22
      prev = cur
    }
  }
}

/**
 * Liquid-smooth dual-ribbon spline visualizer driven by Rust FFT (`player:spectrum`).
 * Uses preallocated typed arrays (zero per-frame GC) and auto-sleeps rAF when idle.
 */
export default function HudSpectrum({
  accentRgb,
  variant = 'stage'
}: {
  accentRgb: Rgb
  variant?: 'stage' | 'dock' | 'fullscreen'
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const playing = usePlayer((s) => s.playing)
  const visStyle = useSettings((s) => s.visualizerStyle)
  const accentRef = useRef<Rgb>(accentRgb)
  const playingRef = useRef(playing)
  const styleRef = useRef(visStyle)
  const wakeRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    accentRef.current = accentRgb
    wakeRef.current?.()
  }, [accentRgb])

  useEffect(() => {
    styleRef.current = visStyle
    wakeRef.current?.()
  }, [visStyle])

  useEffect(() => {
    playingRef.current = playing
    if (playing) wakeRef.current?.()
  }, [playing])

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const glVis = createBarsWebGL(el, BANDS)
    const ctx = glVis ? null : el.getContext('2d')
    if (!glVis && !ctx) return

    let width = 0
    let height = 0
    const levels = new Float32Array(BANDS)
    const blurred = new Float32Array(BANDS)
    const rawSpectrum = new Float32Array(BANDS)
    const xs = new Float32Array(CURVE_POINTS)
    const ysPrimary = new Float32Array(CURVE_POINTS)
    const ysHarmonic = new Float32Array(CURVE_POINTS)
    const envLut = new Float32Array(CURVE_POINTS)
    for (let p = 0; p < CURVE_POINTS; p++) {
      const s = Math.sin((p / (CURVE_POINTS - 1)) * Math.PI)
      envLut[p] = s * s
    }

    let gradPrimary: CanvasGradient | null = null
    let gradHarmonic: CanvasGradient | null = null
    let gradKey = ''
    let phase = 0
    let raf = 0
    let lastBarsAt = 0
    let prevNow = performance.now()

    const rebuildGradients = (): void => {
      const [r, g, b] = accentRef.current
      const key = `${width}:${r},${g},${b}:${variant}`
      if (key === gradKey || width <= 4) return
      gradKey = key
      if (!ctx) return
      gradPrimary = ctx.createLinearGradient(0, 0, width, 0)
      gradPrimary.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`)
      gradPrimary.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${variant === 'dock' ? 0.26 : 0.22})`)
      gradPrimary.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)

      gradHarmonic = ctx.createLinearGradient(0, 0, width, 0)
      gradHarmonic.addColorStop(0, 'rgba(255, 255, 255, 0)')
      gradHarmonic.addColorStop(0.5, `rgba(244, 240, 255, ${variant === 'dock' ? 0.11 : 0.09})`)
      gradHarmonic.addColorStop(1, 'rgba(255, 255, 255, 0)')
    }

    const resize = (): void => {
      const maxDpr = variant === 'fullscreen' ? 1.5 : 2
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr)
      const rect = el.getBoundingClientRect()
      width = rect.width
      height = rect.height
      const pw = Math.max(1, Math.round(width * dpr))
      const ph = Math.max(1, Math.round(height * dpr))
      if (glVis) {
        glVis.resize(pw, ph)
      } else if (ctx) {
        el.width = pw
        el.height = ph
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      }
      for (let p = 0; p < CURVE_POINTS; p++) {
        xs[p] = (p / (CURVE_POINTS - 1)) * width
      }
      gradKey = ''
    }

    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)

    const traceCurve = (ys: Float32Array): void => {
      if (!ctx) return
      ctx.moveTo(xs[0], ys[0])
      for (let i = 0; i < CURVE_POINTS - 1; i++) {
        const mx = (xs[i] + xs[i + 1]) * 0.5
        const my = (ys[i] + ys[i + 1]) * 0.5
        ctx.quadraticCurveTo(xs[i], ys[i], mx, my)
      }
      ctx.lineTo(xs[CURVE_POINTS - 1], ys[CURVE_POINTS - 1])
    }

    const drawRibbon = (
      ys: Float32Array,
      baseY: number,
      fillStyle: CanvasGradient,
      glowColor: string,
      coreColor: string,
      coreWidth: number
    ): void => {
      if (!ctx) return
      ctx.beginPath()
      ctx.moveTo(0, baseY)
      traceCurve(ys)
      ctx.lineTo(width, baseY)
      ctx.closePath()
      ctx.fillStyle = fillStyle
      ctx.fill()

      ctx.beginPath()
      traceCurve(ys)
      ctx.strokeStyle = glowColor
      ctx.lineWidth = coreWidth * 4
      ctx.lineCap = 'round'
      ctx.stroke()

      ctx.beginPath()
      traceCurve(ys)
      ctx.strokeStyle = coreColor
      ctx.lineWidth = coreWidth
      ctx.lineCap = 'round'
      ctx.stroke()
    }

    const tick = (now: number): void => {
      const dt = Math.min(34, Math.max(1, now - prevNow)) / 16.6667
      prevNow = now
      phase += 0.02 * dt

      const stale = !playingRef.current || now - lastBarsAt > 450
      let energy = 0
      for (let i = 0; i < BANDS; i++) {
        const target = stale ? 0 : rawSpectrum[i]
        const rate = target > levels[i] ? 0.24 : 0.085
        const alpha = 1 - Math.pow(1 - rate, dt)
        levels[i] += (target - levels[i]) * alpha
        if (levels[i] < 0.0015) levels[i] = 0
        blurred[i] = levels[i]
        energy += levels[i]
      }

      if (energy <= 0.004 && stale) {
        if (glVis) {
          glVis.render(levels.fill(0), accentRef.current, 0)
        } else if (ctx) {
          ctx.clearRect(0, 0, width, height)
        }
        raf = 0
        return
      }

      smoothSpatial(blurred)
      if (glVis) {
        const curStyle = styleRef.current
        const modeInt =
          curStyle === 'wave' ? 1 : curStyle === 'radial' ? 2 : curStyle === 'minimal' ? 3 : 0
        glVis.render(blurred, accentRef.current, modeInt)
        raf = requestAnimationFrame(tick)
        return
      }
      if (!ctx) return
      ctx.clearRect(0, 0, width, height)

      if (width > 4 && height > 4) {
        rebuildGradients()
        const [r, g, b] = accentRef.current
        const baseY = height
        const amp =
          variant === 'dock'
            ? height * 0.72
            : variant === 'fullscreen'
              ? height * 0.76
              : height * 0.68

        for (let p = 0; p < CURVE_POINTS; p++) {
          const u = p / (CURVE_POINTS - 1)
          const env = envLut[p]
          const pos = Math.abs(u - 0.5) * 2 * (BANDS * 0.72)
          const lo = Math.min(BANDS - 1, Math.floor(pos))
          const hi = Math.min(BANDS - 1, lo + 1)
          const specA = blurred[lo] + (blurred[hi] - blurred[lo]) * (pos - lo)

          const posB = u * (BANDS * 0.85)
          const loB = Math.min(BANDS - 1, Math.floor(posB))
          const hiB = Math.min(BANDS - 1, loB + 1)
          const specB = blurred[loB] + (blurred[hiB] - blurred[loB]) * (posB - loB)

          const driftA = 0.92 + 0.08 * Math.sin(u * 5.2 + phase)
          const driftB = 0.9 + 0.1 * Math.cos(u * 6.8 - phase * 1.2)
          ysPrimary[p] = baseY - Math.max(0.5, specA * driftA * env * amp)
          ysHarmonic[p] = baseY - Math.max(0.5, specB * driftB * env * amp * 0.62)
        }

        if (gradHarmonic && gradPrimary) {
          const curStyle = styleRef.current
          if (curStyle === 'bars' || curStyle === 'radial') {
            const count = curStyle === 'radial' ? 40 : 48
            const step = width / count
            const bw = Math.max(2, step * 0.56)
            ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${variant === 'dock' ? 0.3 : variant === 'fullscreen' ? 0.2 : 0.36})`
            for (let i = 0; i < count; i++) {
              const u =
                curStyle === 'radial' ? Math.abs(i / (count - 1) - 0.5) * 2 : i / (count - 1)
              const bIdx = Math.min(BANDS - 1, Math.floor(u * (BANDS - 1)))
              const env =
                envLut[
                  Math.min(CURVE_POINTS - 1, Math.floor((i / (count - 1)) * (CURVE_POINTS - 1)))
                ]
              const bh = Math.max(2, blurred[bIdx] * (0.4 + env * 0.65) * amp * 0.92)
              const x = i * step + (step - bw) * 0.5
              const y = curStyle === 'radial' ? (height - bh) * 0.68 : baseY - bh
              ctx.beginPath()
              ctx.roundRect(x, y, bw, bh, bw * 0.5)
              ctx.fill()
            }
          } else if (curStyle === 'minimal') {
            ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.58)`
            ctx.lineWidth = 1.6
            ctx.beginPath()
            traceCurve(ysPrimary)
            ctx.stroke()
          } else {
            drawRibbon(
              ysHarmonic,
              baseY,
              gradHarmonic,
              'rgba(244, 240, 255, 0.04)',
              'rgba(255, 255, 255, 0.16)',
              0.9
            )
            drawRibbon(
              ysPrimary,
              baseY,
              gradPrimary,
              `rgba(${r}, ${g}, ${b}, 0.14)`,
              `rgba(${r}, ${g}, ${b}, ${variant === 'dock' ? 0.48 : 0.56})`,
              variant === 'dock' ? 1.1 : 1.4
            )
          }
        }
      }

      raf = requestAnimationFrame(tick)
    }

    const ensureRunning = (): void => {
      if (raf === 0) {
        prevNow = performance.now()
        raf = requestAnimationFrame(tick)
      }
    }
    wakeRef.current = ensureRunning

    const unsub = rustAudio.onSpectrum((bars) => {
      lastBarsAt = performance.now()
      const step = Math.max(1, Math.floor(bars.length / BANDS))
      for (let i = 0; i < BANDS; i++) {
        const idx = Math.min(bars.length - 1, i * step)
        rawSpectrum[i] = Math.pow((bars[idx] ?? 0) / 255, 0.9)
      }
      ensureRunning()
    })

    if (playingRef.current) ensureRunning()

    return () => {
      wakeRef.current = null
      if (raf !== 0) cancelAnimationFrame(raf)
      unsub()
      ro.disconnect()
      glVis?.dispose()
    }
  }, [variant])

  return <canvas ref={canvasRef} className={`hud-spectrum-canvas ${variant}`} aria-hidden="true" />
}
