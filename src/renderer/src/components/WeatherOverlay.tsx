import { useEffect, useRef, useState, type JSX } from 'react'
import {
  fetchWeatherByCity,
  fetchWeatherByIp,
  readCachedWeather,
  type WeatherEffect,
  type WeatherSnapshot
} from '../lib/weather'
import { useSettings } from '../store/settings'

interface Particle {
  x: number
  y: number
  r: number
  vx: number
  vy: number
  alpha: number
  phase: number
  layer: number
}

const GARLAND_COLORS = ['#ffd166', '#ff5d73', '#7bdff2', '#70e0a4', '#ffb703', '#c77dff']

function GarlandBar(): JSX.Element {
  const bulbs = Array.from({ length: 24 }, (_, i) => i)
  return (
    <div className="ny-garland" aria-hidden="true">
      <svg className="ny-garland-wire" viewBox="0 0 1200 32" preserveAspectRatio="none">
        <path
          d="M0,4 Q150,24 300,6 T600,6 T900,6 T1200,4"
          fill="none"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="1.2"
        />
      </svg>
      <div className="ny-garland-bulbs">
        {bulbs.map((i) => {
          const t = i / (bulbs.length - 1)
          const arch = Math.sin(((i % 6) / 5) * Math.PI) * 14
          const color = GARLAND_COLORS[i % GARLAND_COLORS.length]
          return (
            <span
              key={i}
              className="ny-bulb"
              style={{
                left: `${t * 100}%`,
                top: `${4 + arch}px`,
                backgroundColor: color,
                boxShadow: `0 0 7px ${color}`,
                animationDelay: `${(i * 0.27) % 2.8}s`
              }}
            />
          )
        })}
      </div>
    </div>
  )
}

export default function WeatherOverlay(): JSX.Element {
  const weatherMode = useSettings((s) => s.weatherMode)
  const weatherGeoConsent = useSettings((s) => s.weatherGeoConsent)
  const weatherCity = useSettings((s) => s.weatherCity)
  const newYearTheme = useSettings((s) => s.newYearTheme)
  const motion = useSettings((s) => s.motion)

  const [live, setLive] = useState<WeatherSnapshot | null>(() => readCachedWeather())
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (weatherMode !== 'auto') return
    if (!weatherCity.trim() && weatherGeoConsent !== 'granted') return
    let cancelled = false
    const load = weatherCity.trim() ? fetchWeatherByCity(weatherCity) : fetchWeatherByIp()
    void load
      .then((snap) => {
        if (!cancelled) setLive(snap)
      })
      .catch(() => {
        // fail silently — keep last cached weather or none
      })
    const timer = window.setInterval(
      () => {
        const next = weatherCity.trim() ? fetchWeatherByCity(weatherCity) : fetchWeatherByIp(true)
        void next
          .then((snap) => {
            if (!cancelled) setLive(snap)
          })
          .catch(() => {})
      },
      30 * 60 * 1000
    )
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [weatherMode, weatherGeoConsent, weatherCity])

  const resolvedEffect: WeatherEffect = (() => {
    if (weatherMode === 'off') return newYearTheme ? 'snow' : 'none'
    if (weatherMode === 'auto') {
      const autoEff = live?.effect ?? 'none'
      if (autoEff === 'none' && newYearTheme) return 'snow'
      return autoEff
    }
    return weatherMode
  })()

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || resolvedEffect === 'none' || motion === 'off') return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = 0
    let height = 0
    let raf = 0
    let lastTime = performance.now()
    let flashAlpha = 0
    let nextFlashAt = performance.now() + 4500 + Math.random() * 6000
    let particles: Particle[] = []

    const scaleCount = (base: number): number =>
      motion === 'reduced' ? Math.max(12, Math.round(base * 0.45)) : base

    const buildParticles = (): void => {
      if (resolvedEffect === 'snow') {
        const count = scaleCount(68)
        particles = Array.from({ length: count }, (_, i) => {
          const layer = i % 3 === 0 ? 1 : 0
          return {
            x: Math.random() * width,
            y: Math.random() * height,
            r: layer ? 2.2 + Math.random() * 2.2 : 1.0 + Math.random() * 1.4,
            vx: -8 + Math.random() * 16,
            vy: layer ? 34 + Math.random() * 26 : 16 + Math.random() * 18,
            alpha: layer ? 0.55 + Math.random() * 0.35 : 0.28 + Math.random() * 0.28,
            phase: Math.random() * Math.PI * 2,
            layer
          }
        })
      } else if (resolvedEffect === 'rain' || resolvedEffect === 'storm') {
        const count = scaleCount(resolvedEffect === 'storm' ? 110 : 75)
        particles = Array.from({ length: count }, () => ({
          x: Math.random() * width,
          y: Math.random() * height,
          r: 10 + Math.random() * 14,
          vx: resolvedEffect === 'storm' ? -135 : -55,
          vy: resolvedEffect === 'storm' ? 680 + Math.random() * 220 : 480 + Math.random() * 180,
          alpha: 0.14 + Math.random() * 0.2,
          phase: 0,
          layer: 0
        }))
      } else if (resolvedEffect === 'fog') {
        particles = Array.from({ length: 6 }, (_, i) => ({
          x: Math.random() * width,
          y: height * (0.15 + (i / 6) * 0.72),
          r: width * (0.35 + Math.random() * 0.25),
          vx: (i % 2 === 0 ? 1 : -1) * (8 + Math.random() * 8),
          vy: 0,
          alpha: 0.045 + Math.random() * 0.035,
          phase: Math.random() * Math.PI * 2,
          layer: 0
        }))
      } else if (resolvedEffect === 'stars') {
        const count = scaleCount(55)
        particles = Array.from({ length: count }, () => ({
          x: Math.random() * width,
          y: Math.random() * height * 0.75,
          r: 0.8 + Math.random() * 1.4,
          vx: 0,
          vy: 0,
          alpha: 0.2 + Math.random() * 0.5,
          phase: Math.random() * Math.PI * 2,
          layer: 0
        }))
      }
    }

    const resize = (): void => {
      const parent = canvas.parentElement
      width = parent ? parent.clientWidth : window.innerWidth
      height = parent ? parent.clientHeight : window.innerHeight
      // Soft atmospheric particles look identical at 1x DPR and save 2.25x fill-rate on Retina
      canvas.width = Math.max(1, Math.round(width))
      canvas.height = Math.max(1, Math.round(height))
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      buildParticles()
    }
    resize()
    window.addEventListener('resize', resize)

    const tick = (now: number): void => {
      if (document.hidden) {
        raf = 0
        lastTime = now
        return
      }
      raf = requestAnimationFrame(tick)
      // Cap atmospheric canvas to ~30fps — stays silky while halving main-thread work during scroll
      const elapsed = now - lastTime
      if (elapsed < 32) return
      const dt = Math.min(0.06, Math.max(0.001, elapsed / 1000))
      lastTime = now
      ctx.clearRect(0, 0, width, height)

      if (resolvedEffect === 'snow') {
        const snowTint = newYearTheme ? '255, 250, 242' : '235, 244, 255'
        for (const p of particles) {
          p.phase += dt * (p.layer ? 1.1 : 0.7)
          p.x += (p.vx + Math.sin(p.phase) * (p.layer ? 18 : 9)) * dt
          p.y += p.vy * dt
          if (p.y > height + 8) {
            p.y = -8
            p.x = Math.random() * width
          }
          if (p.x < -12) p.x = width + 12
          if (p.x > width + 12) p.x = -12
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
          ctx.fillStyle = `rgba(${snowTint}, ${p.alpha})`
          ctx.fill()
        }
      } else if (resolvedEffect === 'rain' || resolvedEffect === 'storm') {
        ctx.lineCap = 'round'
        for (const p of particles) {
          p.x += p.vx * dt
          p.y += p.vy * dt
          if (p.y > height + 20 || p.x < -40) {
            p.y = -20 - Math.random() * 60
            p.x = Math.random() * (width + 120)
          }
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(p.x - p.vx * 0.025, p.y - p.r)
          ctx.strokeStyle = `rgba(198, 222, 255, ${p.alpha})`
          ctx.lineWidth = resolvedEffect === 'storm' ? 1.2 : 1
          ctx.stroke()
        }
        if (resolvedEffect === 'storm') {
          if (now >= nextFlashAt) {
            flashAlpha = 0.22 + Math.random() * 0.14
            nextFlashAt = now + 5000 + Math.random() * 9000
          }
          if (flashAlpha > 0.005) {
            ctx.fillStyle = `rgba(215, 232, 255, ${flashAlpha})`
            ctx.fillRect(0, 0, width, height)
            flashAlpha *= Math.pow(0.06, dt)
          }
        }
      } else if (resolvedEffect === 'fog') {
        for (const p of particles) {
          p.x += p.vx * dt
          if (p.x > width + p.r) p.x = -p.r
          if (p.x < -p.r) p.x = width + p.r
          const g = ctx.createRadialGradient(p.x, p.y, 10, p.x, p.y, p.r)
          g.addColorStop(0, `rgba(215, 226, 240, ${p.alpha})`)
          g.addColorStop(1, 'rgba(215, 226, 240, 0)')
          ctx.fillStyle = g
          ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2)
        }
      } else if (resolvedEffect === 'stars') {
        for (const p of particles) {
          p.phase += dt * 1.3
          const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(p.phase))
          ctx.beginPath()
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
          ctx.fillStyle = `rgba(235, 240, 255, ${p.alpha * twinkle})`
          ctx.fill()
        }
      }
    }

    const onVisibilityChange = (): void => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf)
          raf = 0
        }
      } else if (!raf) {
        lastTime = performance.now()
        raf = requestAnimationFrame(tick)
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    if (!document.hidden) {
      raf = requestAnimationFrame(tick)
    }
    return () => {
      if (raf) cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('resize', resize)
    }
  }, [resolvedEffect, motion, newYearTheme])

  return (
    <>
      {newYearTheme && <GarlandBar />}
      {resolvedEffect !== 'none' && motion !== 'off' && (
        <canvas ref={canvasRef} className="weather-canvas" aria-hidden="true" />
      )}
    </>
  )
}
