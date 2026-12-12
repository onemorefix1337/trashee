import { useEffect, useRef, type JSX, type RefObject } from 'react'
import { rustAudio } from '../lib/tauri-bridge'
import { usePlayer } from '../store/player'
import type { Rgb } from '../lib/cover'

const BANDS = 28

/**
 * Audio-reactive dual-ribbon spline visualizer driven by Rust's real-time FFT (`player:spectrum`).
 * Updates `--hud-bass` on `bassTargetRef` smoothly so album halos breathe with the kick.
 */
export default function HudSpectrum({
  accentRgb,
  variant = 'stage',
  bassTargetRef
}: {
  accentRgb: Rgb
  variant?: 'stage' | 'dock'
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
    const rawSpectrum = new Float32Array(BANDS)
    let bassSmooth = 0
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
        rawSpectrum[i] = (bars[idx] ?? 0) / 255
      }
    })

    const drawRibbon = (
      pts: { x: number; y: number }[],
      baseY: number,
      fillStyle: CanvasGradient | string,
      strokeStyle: string,
      lineWidth: number
    ): void => {
      if (pts.length < 2) return
      ctx.beginPath()
      ctx.moveTo(0, baseY)
      ctx.lineTo(pts[0].x, pts[0].y)
      for (let i = 0; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) * 0.5
        const my = (pts[i].y + pts[i + 1].y) * 0.5
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my)
      }
      const last = pts[pts.length - 1]
      ctx.lineTo(last.x, last.y)
      ctx.lineTo(width, baseY)
      ctx.closePath()
      ctx.fillStyle = fillStyle
      ctx.fill()

      ctx.beginPath()
      ctx.moveTo(pts[0].x, pts[0].y)
      for (let i = 0; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) * 0.5
        const my = (pts[i].y + pts[i + 1].y) * 0.5
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my)
      }
      ctx.lineTo(last.x, last.y)
      ctx.strokeStyle = strokeStyle
      ctx.lineWidth = lineWidth
      ctx.stroke()
    }

    const tick = (now: number): void => {
      const stale = !playingRef.current || now - lastBarsAt > 400
      let energy = 0
      for (let i = 0; i < BANDS; i++) {
        const target = stale ? 0 : rawSpectrum[i]
        levels[i] = Math.max(target, levels[i] * 0.86)
        if (levels[i] < 0.002) levels[i] = 0
        energy += levels[i]
      }

      const subBass = (levels[0] + levels[1] + levels[2] + levels[3]) * 0.25
      bassSmooth = bassSmooth * 0.78 + subBass * 0.22
      if (bassTarget) {
        bassTarget.style.setProperty('--hud-bass', bassSmooth.toFixed(3))
      }

      ctx.clearRect(0, 0, width, height)
      if (width > 4 && height > 4 && energy > 0.005) {
        const [r, g, b] = accentRef.current
        const baseY = height
        const amp = variant === 'stage' ? height * 0.76 : height * 0.82

        // Primary symmetric wave (centered spectrum arc fading smoothly at sides)
        const pts1: { x: number; y: number }[] = []
        const pts2: { x: number; y: number }[] = []
        for (let i = 0; i < BANDS; i++) {
          const u = i / (BANDS - 1)
          const windowWeight = Math.sin(u * Math.PI)
          const mirroredIdx = Math.floor(Math.abs(u - 0.5) * 2 * (BANDS * 0.75))
          const val = levels[Math.min(BANDS - 1, mirroredIdx)] * (0.28 + 0.72 * windowWeight)
          const secondary =
            levels[Math.min(BANDS - 1, Math.floor(u * (BANDS - 1)))] * (0.25 + 0.75 * windowWeight)
          pts1.push({ x: u * width, y: baseY - val * amp })
          pts2.push({ x: u * width, y: baseY - secondary * amp * 0.62 })
        }

        const grad1 = ctx.createLinearGradient(0, 0, 0, height)
        grad1.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${variant === 'stage' ? 0.34 : 0.42})`)
        grad1.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)

        const grad2 = ctx.createLinearGradient(0, 0, 0, height)
        grad2.addColorStop(0, `rgba(255, 255, 255, ${variant === 'stage' ? 0.14 : 0.18})`)
        grad2.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)

        drawRibbon(pts2, baseY, grad2, `rgba(255, 255, 255, 0.18)`, 1)
        drawRibbon(
          pts1,
          baseY,
          grad1,
          `rgba(${r}, ${g}, ${b}, 0.55)`,
          variant === 'stage' ? 1.5 : 1.1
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
