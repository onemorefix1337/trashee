import { useEffect, useRef, type JSX, type RefObject } from 'react'
import { rustAudio } from '../lib/tauri-bridge'
import { usePlayer } from '../store/player'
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
 * Uses dt-normalized attack/release easing and dual-pass spatial smoothing
 * so motion flows like silk rather than jagged bars.
 */
export default function HudSpectrum({
  accentRgb,
  variant = 'stage',
  bassTargetRef
}: {
  accentRgb: Rgb
  variant?: 'stage' | 'dock' | 'fullscreen'
  bassTargetRef?: RefObject<HTMLElement | null>
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const playing = usePlayer((s) => s.playing)
  const accentRef = useRef<Rgb>(accentRgb)
  const playingRef = useRef(playing)

  useEffect(() => {
    accentRef.current = accentRgb
  }, [accentRgb])

  useEffect(() => {
    playingRef.current = playing
  }, [playing])

  useEffect(() => {
    const el = canvasRef.current
    const ctx = el?.getContext('2d')
    const bassTarget = bassTargetRef?.current ?? null
    if (!el || !ctx) return

    let width = 0
    let height = 0
    const levels = new Float32Array(BANDS)
    const blurred = new Float32Array(BANDS)
    const rawSpectrum = new Float32Array(BANDS)
    let bassSmooth = 0
    let phase = 0
    let raf = 0

    const resize = (): void => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const rect = el.getBoundingClientRect()
      width = rect.width
      height = rect.height
      el.width = Math.max(1, Math.round(width * dpr))
      el.height = Math.max(1, Math.round(height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)

    let lastBarsAt = 0
    const unsub = rustAudio.onSpectrum((bars) => {
      lastBarsAt = performance.now()
      const step = Math.max(1, Math.floor(bars.length / BANDS))
      for (let i = 0; i < BANDS; i++) {
        const idx = Math.min(bars.length - 1, i * step)
        // Compress dynamic range gently so quiet & loud sections both look graceful
        rawSpectrum[i] = Math.pow((bars[idx] ?? 0) / 255, 0.9)
      }
    })

    const traceSmoothCurve = (pts: { x: number; y: number }[]): void => {
      ctx.moveTo(pts[0].x, pts[0].y)
      for (let i = 0; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) * 0.5
        const my = (pts[i].y + pts[i + 1].y) * 0.5
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my)
      }
      const last = pts[pts.length - 1]
      ctx.lineTo(last.x, last.y)
    }

    const drawSilkWave = (
      pts: { x: number; y: number }[],
      baseY: number,
      fillStyle: CanvasGradient,
      glowColor: string,
      coreColor: string,
      coreWidth: number
    ): void => {
      if (pts.length < 2) return
      // Soft atmospheric fill under the wave
      ctx.beginPath()
      ctx.moveTo(0, baseY)
      ctx.lineTo(pts[0].x, pts[0].y)
      for (let i = 0; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) * 0.5
        const my = (pts[i].y + pts[i + 1].y) * 0.5
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my)
      }
      ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y)
      ctx.lineTo(width, baseY)
      ctx.closePath()
      ctx.fillStyle = fillStyle
      ctx.fill()

      // Wide diffuse halo stroke (cheap & zero DWM artifacts)
      ctx.beginPath()
      traceSmoothCurve(pts)
      ctx.strokeStyle = glowColor
      ctx.lineWidth = coreWidth * 4.5
      ctx.lineCap = 'round'
      ctx.stroke()

      // Crisp silky filament crest
      ctx.beginPath()
      traceSmoothCurve(pts)
      ctx.strokeStyle = coreColor
      ctx.lineWidth = coreWidth
      ctx.lineCap = 'round'
      ctx.stroke()
    }

    let prevNow = performance.now()
    const tick = (now: number): void => {
      const dt = Math.min(32, Math.max(1, now - prevNow)) / 16.6667
      prevNow = now
      phase += 0.022 * dt

      const stale = !playingRef.current || now - lastBarsAt > 420
      let energy = 0
      for (let i = 0; i < BANDS; i++) {
        const target = stale ? 0 : rawSpectrum[i]
        // Smooth viscous attack AND silky slow release
        const rate = target > levels[i] ? 0.24 : 0.085
        const alpha = 1 - Math.pow(1 - rate, dt)
        levels[i] += (target - levels[i]) * alpha
        if (levels[i] < 0.0015) levels[i] = 0
        blurred[i] = levels[i]
        energy += levels[i]
      }

      smoothSpatial(blurred)

      const subBass = (blurred[0] + blurred[1] + blurred[2] + blurred[3]) * 0.25
      const bassRate = 1 - Math.pow(1 - 0.14, dt)
      bassSmooth += (subBass - bassSmooth) * bassRate
      if (bassTarget) {
        bassTarget.style.setProperty('--hud-bass', bassSmooth.toFixed(3))
      }

      ctx.clearRect(0, 0, width, height)
      if (width > 4 && height > 4 && energy > 0.004) {
        const [r, g, b] = accentRef.current
        const baseY = height
        const amp =
          variant === 'dock'
            ? height * 0.72
            : variant === 'fullscreen'
              ? height * 0.78
              : height * 0.68

        const primary: { x: number; y: number }[] = []
        const harmonic: { x: number; y: number }[] = []
        const edgeFade = (u: number): number => {
          const s = Math.sin(u * Math.PI)
          return s * s
        }

        for (let p = 0; p < CURVE_POINTS; p++) {
          const u = p / (CURVE_POINTS - 1)
          const env = edgeFade(u)
          // Symmetric spectrum centered gracefully at u = 0.5
          const pos = Math.abs(u - 0.5) * 2 * (BANDS * 0.72)
          const lo = Math.min(BANDS - 1, Math.floor(pos))
          const hi = Math.min(BANDS - 1, lo + 1)
          const frac = pos - lo
          const specA = blurred[lo] * (1 - frac) + blurred[hi] * frac

          const posB = u * (BANDS * 0.85)
          const loB = Math.min(BANDS - 1, Math.floor(posB))
          const hiB = Math.min(BANDS - 1, loB + 1)
          const fracB = posB - loB
          const specB = blurred[loB] * (1 - fracB) + blurred[hiB] * fracB

          const driftA = 0.92 + 0.08 * Math.sin(u * 5.2 + phase)
          const driftB = 0.9 + 0.1 * Math.cos(u * 6.8 - phase * 1.2)

          primary.push({
            x: u * width,
            y: baseY - Math.max(0.5, specA * driftA * env * amp)
          })
          harmonic.push({
            x: u * width,
            y: baseY - Math.max(0.5, specB * driftB * env * amp * 0.62)
          })
        }

        const gradBg = ctx.createLinearGradient(0, 0, width, 0)
        gradBg.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`)
        gradBg.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${variant === 'stage' ? 0.22 : 0.28})`)
        gradBg.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)

        const gradHarm = ctx.createLinearGradient(0, 0, width, 0)
        gradHarm.addColorStop(0, 'rgba(255, 255, 255, 0)')
        gradHarm.addColorStop(0.5, `rgba(244, 240, 255, ${variant === 'stage' ? 0.1 : 0.12})`)
        gradHarm.addColorStop(1, 'rgba(255, 255, 255, 0)')

        drawSilkWave(
          harmonic,
          baseY,
          gradHarm,
          'rgba(244, 240, 255, 0.04)',
          'rgba(255, 255, 255, 0.16)',
          0.9
        )
        drawSilkWave(
          primary,
          baseY,
          gradBg,
          `rgba(${r}, ${g}, ${b}, 0.14)`,
          `rgba(${r}, ${g}, ${b}, ${variant === 'stage' ? 0.56 : 0.48})`,
          variant === 'stage' ? 1.4 : 1.1
        )
      }

      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      unsub()
      ro.disconnect()
      if (bassTarget) {
        bassTarget.style.setProperty('--hud-bass', '0')
      }
    }
  }, [variant, bassTargetRef])

  return <canvas ref={canvasRef} className={`hud-spectrum-canvas ${variant}`} aria-hidden="true" />
}
