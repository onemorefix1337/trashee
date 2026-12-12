import { useEffect, useRef, type JSX, type RefObject } from 'react'

export type WindowTransitionMode = 'closing' | 'minimizing'

interface RgbaTuple {
  r: number
  g: number
  b: number
}

interface DissolveParticle {
  x: number
  y: number
  vx: number
  vy: number
  r0: number
  phase: number
  baseAlpha: number
  rgb: RgbaTuple
  dist: number
  bandOffset: number
  spawnMs: number
  lifeMs: number
}

interface SlipstreamMote {
  x: number
  y: number
  px: number
  py: number
  vx: number
  vy: number
  r: number
  alpha: number
  rgb: RgbaTuple
  age: number
  lifeMs: number
}

interface UiRect {
  left: number
  top: number
  width: number
  height: number
}

const CLOSE_DURATION_MS = 760
const MINIMIZE_DURATION_MS = 520
const REDUCED_DURATION_MS = 160

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}
const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
const easeInOutQuart = (t: number): number =>
  t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3)

const mixRgb = (a: RgbaTuple, b: RgbaTuple, t: number): RgbaTuple => ({
  r: Math.round(lerp(a.r, b.r, t)),
  g: Math.round(lerp(a.g, b.g, t)),
  b: Math.round(lerp(a.b, b.b, t))
})

function readPalette(): RgbaTuple[] {
  const style = getComputedStyle(document.documentElement)
  const ar = clamp(Number.parseFloat(style.getPropertyValue('--ar')) || 192, 0, 255)
  const ag = clamp(Number.parseFloat(style.getPropertyValue('--ag')) || 132, 0, 255)
  const ab = clamp(Number.parseFloat(style.getPropertyValue('--ab')) || 252, 0, 255)
  const accent: RgbaTuple = { r: ar, g: ag, b: ab }
  const lilac: RgbaTuple = { r: 178, g: 138, b: 255 }
  const rose: RgbaTuple = { r: 244, g: 114, b: 182 }
  const pearl: RgbaTuple = { r: 236, g: 240, b: 250 }
  const mist: RgbaTuple = { r: 168, g: 184, b: 224 }
  return [
    mixRgb(accent, lilac, 0.35),
    mixRgb(accent, pearl, 0.45),
    mixRgb(accent, rose, 0.3),
    mist,
    pearl
  ]
}

function sampleUiRects(shell: HTMLElement | null): UiRect[] {
  if (!shell) return []
  const els = shell.querySelectorAll(
    '.sidebar, .titlebar, .win-controls, .mini, .mini-bar, .card, .track, .art, img, .login .primary'
  )
  const rects: UiRect[] = []
  for (let i = 0; i < els.length && rects.length < 42; i++) {
    const r = els[i].getBoundingClientRect()
    if (r.width >= 10 && r.height >= 10) {
      rects.push({ left: r.left, top: r.top, width: r.width, height: r.height })
    }
  }
  return rects
}

function drawGlowingMote(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  rgb: RgbaTuple,
  alpha: number
): void {
  if (alpha <= 0.008 || radius <= 0.15) return
  const color = `${rgb.r}, ${rgb.g}, ${rgb.b}`
  // Soft outer aura (using source-over safe rgba stops to avoid DWM dark fringes)
  ctx.fillStyle = `rgba(${color}, ${(alpha * 0.22).toFixed(4)})`
  ctx.beginPath()
  ctx.arc(x, y, radius * 2.5, 0, Math.PI * 2)
  ctx.fill()
  // Crisp luminous core
  ctx.fillStyle = `rgba(${color}, ${Math.min(1, alpha).toFixed(4)})`
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
}

export default function ParticleDissolve({
  mode,
  shellRef,
  reduced = false,
  onDone
}: {
  mode: WindowTransitionMode
  shellRef: RefObject<HTMLDivElement | null>
  reduced?: boolean
  onDone: () => void
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const doneRef = useRef(onDone)

  useEffect(() => {
    doneRef.current = onDone
  }, [onDone])

  useEffect(() => {
    const shell = shellRef.current
    const finish = (() => {
      let called = false
      return () => {
        if (called) return
        called = true
        doneRef.current()
      }
    })()

    if (reduced) {
      const start = performance.now()
      let raf = 0
      const stepReduced = (now: number): void => {
        const p = clamp((now - start) / REDUCED_DURATION_MS, 0, 1)
        const e = easeOutCubic(p)
        if (shell) {
          shell.style.opacity = (1 - e).toFixed(4)
          shell.style.transform =
            mode === 'minimizing'
              ? `translate3d(0, ${(e * 18).toFixed(1)}px, 0) scale(${(1 - e * 0.04).toFixed(4)})`
              : `scale(${(1 - e * 0.03).toFixed(4)})`
        }
        if (p < 1) raf = requestAnimationFrame(stepReduced)
        else finish()
      }
      raf = requestAnimationFrame(stepReduced)
      return () => cancelAnimationFrame(raf)
    }

    const canvas = canvasRef.current
    if (!canvas) {
      finish()
      return
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = window.innerWidth
    const h = window.innerHeight
    canvas.width = Math.floor(w * dpr)
    canvas.height = Math.floor(h * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      finish()
      return
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const palette = readPalette()
    const accentRgb = palette[0]
    const uiRects = sampleUiRects(shell)
    const maxDist = Math.hypot(w, h)
    const ox = Math.max(w - 30, w * 0.92)
    const oy = 24

    // Pre-build dissolve particles for 'closing'
    const dissolveParticles: DissolveParticle[] =
      mode === 'closing'
        ? Array.from({ length: 420 }, (_, i) => {
            let x: number
            let y: number
            if (uiRects.length > 0 && i % 10 < 7) {
              const rect = uiRects[i % uiRects.length]
              const onPerimeter = i % 3 === 0
              if (onPerimeter) {
                const edge = i % 4
                if (edge === 0) {
                  x = rect.left + Math.random() * rect.width
                  y = rect.top + (Math.random() - 0.5) * 6
                } else if (edge === 1) {
                  x = rect.left + Math.random() * rect.width
                  y = rect.top + rect.height + (Math.random() - 0.5) * 6
                } else if (edge === 2) {
                  x = rect.left + (Math.random() - 0.5) * 6
                  y = rect.top + Math.random() * rect.height
                } else {
                  x = rect.left + rect.width + (Math.random() - 0.5) * 6
                  y = rect.top + Math.random() * rect.height
                }
              } else {
                x = rect.left + Math.random() * rect.width
                y = rect.top + Math.random() * rect.height
              }
            } else if (i % 7 === 0) {
              // Window rim particles for edge-to-mist continuity
              const edge = i % 4
              x = edge < 2 ? Math.random() * w : edge === 2 ? 2 : w - 2
              y = edge >= 2 ? Math.random() * h : edge === 0 ? 2 : h - 2
            } else {
              x = Math.random() * w
              y = Math.random() * h
            }
            x = clamp(x, 2, w - 2)
            y = clamp(y, 2, h - 2)
            const dist = Math.hypot(x - ox, y - oy)
            const ang = Math.atan2(y - oy, x - ox) + (Math.random() - 0.5) * 0.55
            const baseSpeed = 0.25 + Math.random() * 0.65
            return {
              x,
              y,
              vx: Math.cos(ang) * baseSpeed,
              vy: Math.sin(ang) * baseSpeed - 0.35 - Math.random() * 0.45,
              r0: 0.95 + Math.random() * 2.15,
              phase: Math.random() * Math.PI * 2,
              baseAlpha: 0.48 + Math.random() * 0.46,
              rgb: palette[Math.floor(Math.random() * palette.length)],
              dist,
              bandOffset: (Math.random() - 0.68) * maxDist * 0.14,
              spawnMs: -1,
              lifeMs: 360 + Math.random() * 210
            }
          })
        : []

    // Dynamic slipstream motes for 'minimizing'
    const slipMotes: SlipstreamMote[] = []
    let nextSlipSpawnAt = 0

    const durationMs = mode === 'closing' ? CLOSE_DURATION_MS : MINIMIZE_DURATION_MS
    const startMs = performance.now()
    let prevMs = startMs
    let raf = 0

    const tick = (now: number): void => {
      const elapsed = now - startMs
      const dt = Math.min(34, Math.max(1, now - prevMs)) / 16.6667
      prevMs = now
      const p = clamp(elapsed / durationMs, 0, 1)

      ctx.clearRect(0, 0, w, h)

      if (mode === 'closing') {
        const waveT = easeInOutCubic(clamp(p / 0.62, 0, 1))
        const feather = maxDist * 0.3
        const frontPx = lerp(-feather, maxDist + feather, waveT)
        const innerPx = Math.max(0, frontPx - feather)
        const midPx = Math.max(0, frontPx)
        const outerPx = Math.max(0, frontPx + feather)

        if (shell) {
          const shrink = easeOutCubic(clamp(p / 0.72, 0, 1))
          const opacity = 1 - smoothstep(0.46, 0.68, p)
          const mask = `radial-gradient(circle at ${ox.toFixed(0)}px ${oy}px, transparent ${innerPx.toFixed(1)}px, rgba(0,0,0,0.48) ${midPx.toFixed(1)}px, #000 ${outerPx.toFixed(1)}px)`
          shell.style.transformOrigin = '50% 50%'
          shell.style.transform = `scale(${(1 - shrink * 0.032).toFixed(4)})`
          shell.style.filter = `blur(${(waveT * 5.2).toFixed(2)}px)`
          shell.style.opacity = opacity.toFixed(4)
          shell.style.maskImage = mask
          shell.style.webkitMaskImage = mask
        }

        for (const pt of dissolveParticles) {
          if (pt.spawnMs < 0 && frontPx >= pt.dist + pt.bandOffset) {
            pt.spawnMs = elapsed
          }
          if (pt.spawnMs < 0) continue
          const age = clamp((elapsed - pt.spawnMs) / pt.lifeMs, 0, 1)
          if (age >= 1) continue

          const curl = age * 4.8 + pt.phase
          pt.vx = (pt.vx + Math.cos(curl) * 0.028 * dt) * Math.pow(0.978, dt)
          pt.vy = (pt.vy - 0.012 * dt + Math.sin(curl * 1.15) * 0.024 * dt) * Math.pow(0.978, dt)
          pt.x += pt.vx * dt
          pt.y += pt.vy * dt

          const fadeIn = smoothstep(0, 0.16, age)
          const fadeOut = Math.pow(1 - age, 1.75)
          const globalFade = 1 - smoothstep(0.84, 1.0, p)
          const alpha = pt.baseAlpha * fadeIn * fadeOut * globalFade
          const radius = pt.r0 * (0.65 + 0.35 * fadeIn) * (1 - 0.52 * age)
          drawGlowingMote(ctx, pt.x, pt.y, radius, pt.rgb, alpha)
        }
      } else {
        // 'minimizing': fluid downward glass fold + converging slipstream light trails
        const fold = easeInOutQuart(clamp(p / 0.86, 0, 1))
        const scaleX = 1 - fold * 0.78
        const scaleY = 1 - fold * 0.89
        const shiftY = fold * h * 0.42
        const opacity = 1 - smoothstep(0.5, 0.86, p)
        const sinkX = w * 0.5
        const sinkY = h - 18

        if (shell) {
          const topSolid = Math.max(0, 96 - fold * 58)
          const midFade = Math.max(topSolid, 100 - fold * 22)
          const mask = `linear-gradient(to bottom, #000 ${topSolid.toFixed(1)}%, rgba(0,0,0,0.45) ${midFade.toFixed(1)}%, transparent 100%)`
          shell.style.transformOrigin = '50% 94%'
          shell.style.transform = `translate3d(0px, ${shiftY.toFixed(1)}px, 0) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`
          shell.style.borderRadius = `${(14 + fold * 70).toFixed(1)}px`
          shell.style.filter = `blur(${(Math.pow(fold, 1.35) * 8.5).toFixed(2)}px) brightness(${(1 + fold * 0.18).toFixed(3)})`
          shell.style.opacity = opacity.toFixed(4)
          shell.style.maskImage = mask
          shell.style.webkitMaskImage = mask
        }

        // Compute live transformed window silhouette so motes peel directly off its shrinking edges
        const curHalfW = (w * scaleX) / 2
        const anchorY = h * 0.94 + shiftY
        const curTop = anchorY - h * 0.94 * scaleY
        const curBottom = Math.min(h, anchorY + h * 0.06 * scaleY)

        if (p > 0.03 && p < 0.72 && elapsed >= nextSlipSpawnAt) {
          nextSlipSpawnAt = elapsed + 10
          const burst = p < 0.45 ? 5 : 3
          for (let k = 0; k < burst; k++) {
            const side = k % 3
            let sx: number
            let sy: number
            if (side === 0) {
              sx = sinkX - curHalfW + Math.random() * 14
              sy = lerp(curTop, curBottom, Math.random())
            } else if (side === 1) {
              sx = sinkX + curHalfW - Math.random() * 14
              sy = lerp(curTop, curBottom, Math.random())
            } else {
              sx = lerp(sinkX - curHalfW, sinkX + curHalfW, Math.random())
              sy = curTop + Math.random() * 16
            }
            const dx = sinkX - sx
            const dy = sinkY - sy
            const len = Math.max(1, Math.hypot(dx, dy))
            slipMotes.push({
              x: sx,
              y: sy,
              px: sx,
              py: sy,
              vx: (dx / len) * 2.2 + (Math.random() - 0.5) * 0.6,
              vy: (dy / len) * 2.2 + 0.8,
              r: 0.9 + Math.random() * 1.4,
              alpha: 0.45 + Math.random() * 0.45,
              rgb: palette[Math.floor(Math.random() * palette.length)],
              age: 0,
              lifeMs: 220 + Math.random() * 150
            })
          }
        }

        for (const m of slipMotes) {
          if (m.age >= 1) continue
          m.age = clamp(m.age + (dt * 16.6667) / m.lifeMs, 0, 1)
          m.px = m.x
          m.py = m.y
          const pull = (0.045 + m.age * 0.085) * dt
          m.vx = m.vx * Math.pow(0.92, dt) + (sinkX - m.x) * pull
          m.vy = m.vy * Math.pow(0.92, dt) + (sinkY - m.y) * pull
          m.x += m.vx * dt
          m.y += m.vy * dt

          const fadeIn = smoothstep(0, 0.18, m.age)
          const fadeOut = Math.pow(1 - m.age, 1.5)
          const endFade = 1 - smoothstep(0.84, 1.0, p)
          const a = m.alpha * fadeIn * fadeOut * endFade
          if (a <= 0.01) continue

          const col = `${m.rgb.r}, ${m.rgb.g}, ${m.rgb.b}`
          ctx.strokeStyle = `rgba(${col}, ${(a * 0.72).toFixed(4)})`
          ctx.lineWidth = m.r * 1.35
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(m.px, m.py)
          ctx.lineTo(m.x, m.y)
          ctx.stroke()

          drawGlowingMote(ctx, m.x, m.y, m.r * 0.9, m.rgb, a)
        }

        // Bottom convergence light bead that catches the folded capsule and fades out cleanly
        const meniscusAppear = smoothstep(0.26, 0.6, p)
        const meniscusClose = 1 - smoothstep(0.68, 0.98, p)
        const meniscusAlpha = meniscusAppear * meniscusClose * 0.72
        if (meniscusAlpha > 0.01) {
          const halfSpan = lerp(110, 16, smoothstep(0.35, 0.98, p))
          const grad = ctx.createRadialGradient(sinkX, sinkY, 0, sinkX, sinkY, halfSpan)
          const col = `${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}`
          grad.addColorStop(0, `rgba(255, 255, 255, ${(meniscusAlpha * 0.65).toFixed(4)})`)
          grad.addColorStop(0.28, `rgba(${col}, ${(meniscusAlpha * 0.48).toFixed(4)})`)
          grad.addColorStop(1, `rgba(${col}, 0)`)
          ctx.save()
          ctx.translate(sinkX, sinkY)
          ctx.scale(1, 0.14)
          ctx.fillStyle = grad
          ctx.beginPath()
          ctx.arc(0, 0, halfSpan, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }
      }

      if (p < 1) {
        raf = requestAnimationFrame(tick)
      } else {
        finish()
      }
    }

    raf = requestAnimationFrame(tick)
    const fallbackTimer = setTimeout(finish, durationMs + 140)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(fallbackTimer)
    }
  }, [mode, reduced, shellRef])

  if (reduced) return <></>

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 9999
      }}
    />
  )
}
