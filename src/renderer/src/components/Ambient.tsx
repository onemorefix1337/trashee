import { useEffect, useRef, useState, type JSX } from 'react'
import { coverUrl } from '../lib/cover'
import { createAmbientWebGL } from '../lib/webgl-vis'
import { currentTrack, usePlayer } from '../store/player'
import { useSettings } from '../store/settings'

type DayPhase = 'morning' | 'day' | 'sunset' | 'night'

function getDayPhase(hour: number): DayPhase {
  if (hour >= 6 && hour < 11) return 'morning'
  if (hour >= 11 && hour < 17) return 'day'
  if (hour >= 17 && hour < 21) return 'sunset'
  return 'night'
}

/**
 * Customizable background layer:
 * - ambient: single-pass WebGL1 mesh shader (~0% CPU, 60 FPS even on weak GPUs)
 * - oled: pure OLED black (#000) with zero GPU blur overhead
 * - blur: blurred cover art backdrop
 * - liquid: dual-color animated mesh driven by --accent and --accent2
 * - custom: user-picked image/video behind frosted glass
 */
export default function Ambient(): JSX.Element {
  const playing = usePlayer((s) => s.playing)
  const track = usePlayer(currentTrack)
  const motion = useSettings((s) => s.motion)
  const bgMode = useSettings((s) => s.bgMode)
  const bgCustomUrl = useSettings((s) => s.bgCustomUrl)
  const videoCovers = useSettings((s) => s.videoCovers)
  const autoDayNight = useSettings((s) => s.autoDayNight)
  const [failedVideoUri, setFailedVideoUri] = useState<string | null>(null)
  const [dayPhase, setDayPhase] = useState<DayPhase>(() => getDayPhase(new Date().getHours()))
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const coverSrc = bgMode === 'blur' ? coverUrl(track, '400x400') : null
  const videoCoverUri = (track as { backgroundVideoUri?: string } | null | undefined)
    ?.backgroundVideoUri
  const showVideoCover = Boolean(
    videoCovers && motion !== 'off' && videoCoverUri && failedVideoUri !== videoCoverUri
  )
  const useShader = (bgMode === 'ambient' || bgMode === 'liquid') && motion !== 'off'
  const isCustomVideo =
    bgMode === 'custom' && /^data:video\/|\.mp4($|\?)|\.webm($|\?)/i.test(bgCustomUrl)
  const dayClass = autoDayNight ? ` day-${dayPhase}` : ''

  useEffect(() => {
    if (!autoDayNight) return
    const syncPhase = (): void => setDayPhase(getDayPhase(new Date().getHours()))
    syncPhase()
    const timer = window.setInterval(syncPhase, 5 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [autoDayNight])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !useShader) return

    const glRenderer = createAmbientWebGL(canvas)
    const ctx = glRenderer ? null : canvas.getContext('2d')
    if (!glRenderer && !ctx) return

    let raf = 0
    let lastTime = performance.now()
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

    const draw = (now: number): void => {
      if (document.hidden) {
        raf = 0
        return
      }
      const elapsed = now - lastTime
      // Throttle ambient animation to ~18 fps when paused while preserving elapsed time progression.
      if (!playing && elapsed < 55) {
        raf = requestAnimationFrame(draw)
        return
      }
      const dtFrames = Math.min(4, Math.max(0.25, elapsed / 16.667))
      lastTime = now
      if (frame++ % 20 === 0) readAccent()
      const baseSpeed = bgMode === 'liquid' ? 0.019 : 0.011
      const speed = playing ? (motion === 'reduced' ? baseSpeed * 0.4 : baseSpeed) : 0.0025
      t += speed * dtFrames
      liveSmooth += ((playing ? 1 : 0) - liveSmooth) * 0.04

      if (glRenderer) {
        glRenderer.render(t, rgb, bgMode === 'liquid' ? Math.max(0.75, liveSmooth) : liveSmooth)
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
          }
        ]
        blobs.forEach((blob, idx) => {
          const cx = blob.x * w
          const cy = blob.y * h
          const radius = blob.rad * Math.max(w, h)
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius)
          const cr = idx === 1 ? Math.min(255, r + 40) : r
          const cg = idx === 1 ? Math.max(0, g - 20) : g
          const cb = idx === 1 ? Math.min(255, b + 20) : b
          grad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${blob.a})`)
          grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`)
          ctx.fillStyle = grad
          ctx.fillRect(0, 0, w, h)
        })
      }

      raf = requestAnimationFrame(draw)
    }

    const onVisibilityChange = (): void => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf)
          raf = 0
        }
      } else if (!raf) {
        lastTime = performance.now()
        raf = requestAnimationFrame(draw)
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    if (!document.hidden) {
      raf = requestAnimationFrame(draw)
    }
    return () => {
      if (raf) cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('resize', resize)
      glRenderer?.dispose()
    }
  }, [playing, motion, bgMode, useShader])

  if (bgMode === 'oled' && !showVideoCover) {
    return <div className={`ambient oled${dayClass}`} aria-hidden="true" />
  }

  return (
    <div
      className={`ambient mode-${bgMode}${playing ? ' live' : ''}${dayClass}`}
      aria-hidden="true"
    >
      {showVideoCover && videoCoverUri && (
        <video
          key={videoCoverUri}
          className="ambient-video-cover"
          src={videoCoverUri}
          autoPlay
          muted
          loop
          playsInline
          onError={() => setFailedVideoUri(videoCoverUri)}
        />
      )}
      {!showVideoCover && useShader && <canvas ref={canvasRef} className="ambient-mesh-canvas" />}
      {!showVideoCover && bgMode === 'blur' && coverSrc && (
        <div className="ambient-cover-bg" style={{ backgroundImage: `url("${coverSrc}")` }} />
      )}
      {!showVideoCover &&
        bgMode === 'custom' &&
        bgCustomUrl &&
        (isCustomVideo ? (
          <video
            className="ambient-custom-media"
            src={bgCustomUrl}
            autoPlay
            muted
            loop
            playsInline
          />
        ) : (
          <div className="ambient-cover-bg" style={{ backgroundImage: `url("${bgCustomUrl}")` }} />
        ))}
      {!showVideoCover && bgMode === 'ambient' && (
        <>
          <span />
          <span />
          <span />
        </>
      )}
      {!showVideoCover && bgMode === 'liquid' && (
        <>
          <span className="liquid-blob a" />
          <span className="liquid-blob b" />
        </>
      )}
    </div>
  )
}
