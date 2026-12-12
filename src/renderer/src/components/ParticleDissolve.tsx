import { useEffect, useRef, type JSX } from 'react'

interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  alpha: number
  decay: number
  color: string
}

export default function ParticleDissolve({
  mode,
  onDone
}: {
  mode: 'closing' | 'minimizing'
  onDone: () => void
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const doneRef = useRef(onDone)

  useEffect(() => {
    doneRef.current = onDone
  }, [onDone])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) {
      doneRef.current()
      return
    }
    const dpr = window.devicePixelRatio || 1
    const w = window.innerWidth
    const h = window.innerHeight
    canvas.width = Math.floor(w * dpr)
    canvas.height = Math.floor(h * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      doneRef.current()
      return
    }
    ctx.scale(dpr, dpr)

    const style = getComputedStyle(document.documentElement)
    const ar = style.getPropertyValue('--ar').trim() || '192'
    const ag = style.getPropertyValue('--ag').trim() || '132'
    const ab = style.getPropertyValue('--ab').trim() || '252'
    const palette = [
      `rgb(${ar}, ${ag}, ${ab})`,
      'rgb(192, 132, 252)',
      'rgb(244, 114, 182)',
      'rgb(244, 244, 248)'
    ]

    const count = 90
    const particles: Particle[] = Array.from({ length: count }, () => {
      const x = Math.random() * w
      const y = Math.random() * h
      const angle = Math.atan2(y - h / 2, x - w / 2) + (Math.random() - 0.5) * 0.9
      const speed = 1.6 + Math.random() * 4.2
      return {
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed + (mode === 'minimizing' ? 2.4 : -0.6),
        r: 4 + Math.random() * 14,
        alpha: 0.75 + Math.random() * 0.25,
        decay: 0.024 + Math.random() * 0.02,
        color: palette[Math.floor(Math.random() * palette.length)]
      }
    })

    let raf = 0
    const tick = (): void => {
      ctx.clearRect(0, 0, w, h)
      let alive = 0
      for (const p of particles) {
        if (p.alpha <= 0.01 || p.r <= 0.3) continue
        alive++
        p.x += p.vx
        p.y += p.vy
        p.vx *= 0.96
        p.vy *= 0.96
        p.r *= 0.965
        p.alpha -= p.decay
        if (p.alpha <= 0.01) continue
        ctx.save()
        ctx.globalAlpha = Math.max(0, p.alpha)
        ctx.fillStyle = p.color
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      if (alive > 0) {
        raf = requestAnimationFrame(tick)
      } else {
        doneRef.current()
      }
    }

    raf = requestAnimationFrame(tick)
    const fallbackTimer = setTimeout(() => doneRef.current(), 550)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(fallbackTimer)
    }
  }, [mode])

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
