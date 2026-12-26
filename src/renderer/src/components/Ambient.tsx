import { useEffect, useRef, type JSX } from 'react'
import { createAmbientWebGL } from '../lib/webgl-vis'
import { usePlayer } from '../store/player'
import { useSettings } from '../store/settings'

/**
 * Audio-reactive ambient mesh background rendered via a single WebGL1 shader pass
 * (~0% CPU, silky 60 FPS even on weak GPUs like GT 710). Falls back to Canvas2D cleanly.
 */
export default function Ambient(): JSX.Element {
  const playing = usePlayer((s) => s.playing)
  const motion = useSettings((s) => s.motion)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || motion === 'off') return

    const glRenderer = createAmbientWebGL(canvas)
    const ctx = glRenderer ? null : canvas.getContext('2d')
    if (!glRenderer && !ctx) return

    let raf = 0
    let t = Math.random() * 100
    let liveSmooth = playing ? 1 : 0
    let frame = 0
    let rgb: [number, number, number] = [192, 132, 252]

    const readAccent = (): void => {
      const rootStyle = getComputedStyle(document.documentElement)
      const accent = rootStyle.getPropertyValue('--accent').trim() || '192 132 252'
      const parts = accent.split(/\s+/).map((n) => Number(n) || 160)
      rgb = [parts[0] ?? 192, parts[1] ?? 132, parts[2] ?? 252]
    }
    readAccent()

    const resize = (): void => {
      const dpr = Math.min(1, window.devicePixelRatio || 1)
      const w = Math.max(240, Math.round(window.innerWidth * 0.4 * dpr))
      const h = Math.max(160, Math.round(window.innerHeight * 0.4 * dpr))
      if (glRenderer) {
        glRenderer.resize(w, h)
      } else {
        canvas.width = w
        canvas.height = h
      }
    }
    resize()
    window.addEventListener('resize', resize)

    const draw = (): void => {
      if (document.hidden) {
        raf = requestAnimationFrame(draw)
        return
      }
      if (frame++ % 20 === 0) readAccent()
      const speed = playing ? (motion === 'reduced' ? 0.004 : 0.011) : 0.0025
      t += speed
      liveSmooth += ((playing ? 1 : 0) - liveSmooth) * 0.04

      if (glRenderer) {
        glRenderer.render(t, rgb, liveSmooth)
      } else if (ctx) {
        const w = canvas.width
        const h = canvas.height
        const [r, g, b] = rgb
        ctx.clearRect(0, 0, w, h)
        const blobs = [
          {
            x: 0.25 + Math.sin(t * 0.9) * 0.14,
            y: 0.22 + Math.cos(t * 0.7) * 0.1,
            rad: 0.58,
            a: playing ? 0.34 : 0.18
          },
          {
            x: 0.78 + Math.cos(t * 0.65) * 0.14,
            y: 0.76 + Math.sin(t * 0.8) * 0.12,
            rad: 0.64,
            a: playing ? 0.28 : 0.14
          },
          {
            x: 0.52 + Math.sin(t * 0.55 + 1.8) * 0.2,
            y: 0.48 + Math.cos(t * 0.6 + 1.2) * 0.18,
            rad: 0.52,
            a: playing ? 0.2 : 0.09
          }
        ]
        blobs.forEach((blob, idx) => {
          const cx = blob.x * w
          const cy = blob.y * h
          const radius = blob.rad * Math.max(w, h)
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius)
          const cr = idx === 1 ? Math.min(255, r + 40) : idx === 2 ? Math.max(0, r - 30) : r
          const cg = idx === 1 ? Math.max(0, g - 20) : idx === 2 ? Math.min(255, g + 35) : g
          const cb = idx === 1 ? Math.min(255, b + 20) : b
          grad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${blob.a})`)
          grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`)
          ctx.fillStyle = grad
          ctx.fillRect(0, 0, w, h)
        })
      }

      raf = requestAnimationFrame(draw)
    }

    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      glRenderer?.dispose()
    }
  }, [playing, motion])

  return (
    <div className={`ambient${playing ? ' live' : ''}`} aria-hidden="true">
      {motion !== 'off' && <canvas ref={canvasRef} className="ambient-mesh-canvas" />}
      <span />
      <span />
      <span />
    </div>
  )
}
