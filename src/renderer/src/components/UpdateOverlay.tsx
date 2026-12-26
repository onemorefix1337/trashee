import { useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { UpdateState } from '../../../shared/update'
import Logo from './Logo'

interface OverlayRect {
  x: number
  y: number
  width: number
  height: number
}

interface UpdateOverlayPayload {
  mode:
    'real' | 'relaunch' | 'to-fullscreen' | 'to-window' | 'to-hud' | 'from-hud' | 'dissolve-space'
  version: string
  fromRect: OverlayRect
  safeTop: number
  safeRight: number
  accent?: [number, number, number]
}

type Phase =
  | 'waiting'
  | 'dissolve'
  | 'downloading'
  | 'evaporate'
  | 'reappear'
  | 'bloom'
  | 'to-fullscreen'
  | 'to-window'
  | 'to-hud'
  | 'from-hud'
  | 'dissolve-space'
  | 'done'

interface Rgb {
  r: number
  g: number
  b: number
}

interface OrbParticle {
  sx: number
  sy: number
  c1x: number
  c1y: number
  c2x: number
  c2y: number
  tx: number
  ty: number
  px: number
  py: number
  r: number
  alpha: number
  rgb: Rgb
  delay: number
  dur: number
  wobble: number
  phase: number
}

const PILL_W = 258
const PILL_H = 54
const DISSOLVE_MS = 1080
const EVAPORATE_MS = 820
const REAPPEAR_MS = 720
const BLOOM_MS = 1040
const MORPH_MS = 820

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}
const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
const easeOutQuint = (t: number): number => 1 - Math.pow(1 - t, 5)

function bezier3(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t
  const tt = t * t
  const uu = u * u
  return uu * u * p0 + 3 * uu * t * p1 + 3 * u * tt * p2 + tt * t * p3
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: Math.round(lerp(a.r, b.r, t)),
    g: Math.round(lerp(a.g, b.g, t)),
    b: Math.round(lerp(a.b, b.b, t))
  }
}

function makePalette(accentTuple?: [number, number, number]): Rgb[] {
  const accent: Rgb = accentTuple
    ? { r: accentTuple[0], g: accentTuple[1], b: accentTuple[2] }
    : { r: 255, g: 132, b: 112 }
  const pearl: Rgb = { r: 244, g: 244, b: 248 }
  const warm: Rgb = { r: 255, g: 154, b: 98 }
  const silver: Rgb = { r: 196, g: 198, b: 214 }
  return [accent, mixRgb(accent, pearl, 0.52), mixRgb(accent, warm, 0.32), silver, pearl]
}

function drawDroplet(
  ctx: CanvasRenderingContext2D,
  pt: OrbParticle,
  x: number,
  y: number,
  radius: number,
  alpha: number,
  withTrail: boolean
): void {
  if (alpha <= 0.008 || radius <= 0.18) return
  const c = `${pt.rgb.r}, ${pt.rgb.g}, ${pt.rgb.b}`
  if (withTrail) {
    const dx = x - pt.px
    const dy = y - pt.py
    const dist = Math.hypot(dx, dy)
    if (dist > 0.8 && dist < 44) {
      ctx.strokeStyle = `rgba(${c}, ${(alpha * 0.34).toFixed(4)})`
      ctx.lineWidth = radius * 1.15
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(pt.px, pt.py)
      ctx.lineTo(x, y)
      ctx.stroke()
    }
  }
  ctx.fillStyle = `rgba(${c}, ${(alpha * 0.18).toFixed(4)})`
  ctx.beginPath()
  ctx.arc(x, y, radius * 2.6, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = `rgba(${c}, ${Math.min(1, alpha).toFixed(4)})`
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, Math.PI * 2)
  ctx.fill()
}

function buildToPill(from: OverlayRect, pill: OverlayRect, palette: Rgb[]): OrbParticle[] {
  const pcx = pill.x + pill.width * 0.5
  const pcy = pill.y + pill.height * 0.5
  return Array.from({ length: 300 }, (_, i) => {
    const onEdge = i % 3 !== 0
    let sx: number
    let sy: number
    if (onEdge) {
      const edge = i % 4
      sx =
        edge < 2 ? from.x + Math.random() * from.width : edge === 2 ? from.x : from.x + from.width
      sy =
        edge >= 2
          ? from.y + Math.random() * from.height
          : edge === 0
            ? from.y
            : from.y + from.height
    } else {
      sx = from.x + Math.random() * from.width
      sy = from.y + Math.random() * from.height
    }
    const tx = pill.x + 18 + Math.random() * (pill.width - 36)
    const ty = pill.y + 10 + Math.random() * (pill.height - 20)
    // Sort delay softly by closeness to top-right corner so the window peels like a silk wave
    const cornerNorm = clamp(
      Math.hypot(sx - (from.x + from.width), sy - from.y) / Math.hypot(from.width, from.height),
      0,
      1
    )
    const delay = cornerNorm * 0.24 + Math.random() * 0.08
    const bend = (Math.random() - 0.5) * 140
    return {
      sx,
      sy,
      c1x: lerp(sx, pcx, 0.32) + bend * 0.5,
      c1y: sy - 50 - Math.random() * 110,
      c2x: lerp(sx, tx, 0.78) + bend * 0.25,
      c2y: pcy + (Math.random() - 0.35) * 90,
      tx,
      ty,
      px: sx,
      py: sy,
      r: 1.2 + Math.random() * 2.5,
      alpha: 0.42 + Math.random() * 0.48,
      rgb: palette[i % palette.length],
      delay,
      dur: 0.54 + Math.random() * 0.24,
      wobble: 4 + Math.random() * 10,
      phase: Math.random() * Math.PI * 2
    }
  })
}

function buildEvaporate(pill: OverlayRect, palette: Rgb[]): OrbParticle[] {
  return Array.from({ length: 150 }, (_, i) => {
    const sx = pill.x + 8 + Math.random() * (pill.width - 16)
    const sy = pill.y + 6 + Math.random() * (pill.height - 12)
    const drift = (Math.random() - 0.5) * 110
    const rise = 44 + Math.random() * 88
    return {
      sx,
      sy,
      c1x: sx + drift * 0.28,
      c1y: sy - rise * 0.32,
      c2x: sx + drift * 0.75,
      c2y: sy - rise * 0.78,
      tx: sx + drift,
      ty: sy - rise,
      px: sx,
      py: sy,
      r: 1.0 + Math.random() * 2.3,
      alpha: 0.48 + Math.random() * 0.44,
      rgb: palette[i % palette.length],
      delay: Math.random() * 0.22,
      dur: 0.58 + Math.random() * 0.28,
      wobble: 5 + Math.random() * 9,
      phase: Math.random() * Math.PI * 2
    }
  })
}

function buildReappear(pill: OverlayRect, palette: Rgb[]): OrbParticle[] {
  return Array.from({ length: 150 }, (_, i) => {
    const tx = pill.x + 12 + Math.random() * (pill.width - 24)
    const ty = pill.y + 8 + Math.random() * (pill.height - 16)
    const ang = Math.random() * Math.PI * 2
    const rad = 46 + Math.random() * 105
    const sx = tx + Math.cos(ang) * rad
    const sy = ty + Math.sin(ang) * rad * 0.58
    return {
      sx,
      sy,
      c1x: lerp(sx, tx, 0.35) + Math.sin(ang) * 26,
      c1y: lerp(sy, ty, 0.35) - 18,
      c2x: lerp(sx, tx, 0.75) - Math.sin(ang) * 14,
      c2y: lerp(sy, ty, 0.75) + 8,
      tx,
      ty,
      px: sx,
      py: sy,
      r: 1.0 + Math.random() * 2.2,
      alpha: 0.48 + Math.random() * 0.42,
      rgb: palette[i % palette.length],
      delay: Math.random() * 0.2,
      dur: 0.56 + Math.random() * 0.22,
      wobble: 3 + Math.random() * 6,
      phase: Math.random() * Math.PI * 2
    }
  })
}

function buildBloom(pill: OverlayRect, target: OverlayRect, palette: Rgb[]): OrbParticle[] {
  return Array.from({ length: 300 }, (_, i) => {
    const sx = pill.x + 14 + Math.random() * (pill.width - 28)
    const sy = pill.y + 10 + Math.random() * (pill.height - 20)
    const onEdge = i % 3 !== 0
    let tx: number
    let ty: number
    if (onEdge) {
      const edge = i % 4
      tx =
        edge < 2
          ? target.x + Math.random() * target.width
          : edge === 2
            ? target.x
            : target.x + target.width
      ty =
        edge >= 2
          ? target.y + Math.random() * target.height
          : edge === 0
            ? target.y
            : target.y + target.height
    } else {
      tx = target.x + Math.random() * target.width
      ty = target.y + Math.random() * target.height
    }
    const bend = (Math.random() - 0.5) * 140
    return {
      sx,
      sy,
      c1x: lerp(sx, tx, 0.28) + bend * 0.35,
      c1y: sy + 35 + Math.random() * 75,
      c2x: lerp(sx, tx, 0.72) + bend * 0.55,
      c2y: lerp(sy, ty, 0.72) - 45 + Math.random() * 90,
      tx,
      ty,
      px: sx,
      py: sy,
      r: 1.2 + Math.random() * 2.5,
      alpha: 0.45 + Math.random() * 0.46,
      rgb: palette[i % palette.length],
      delay: Math.random() * 0.24,
      dur: 0.54 + Math.random() * 0.26,
      wobble: 3 + Math.random() * 8,
      phase: Math.random() * Math.PI * 2
    }
  })
}

function computeHudRect(w: number, h: number, view: string): OverlayRect {
  if (view === 'stage') {
    const hw = Math.min(900, w * 0.9)
    const hh = Math.min(518, h * 0.75)
    return { x: (w - hw) * 0.5, y: (h - hh) * 0.5, width: hw, height: hh }
  }
  const hw = Math.min(1120, w * 0.92)
  const hh = Math.min(518, h * 0.68)
  return { x: (w - hw) * 0.5, y: (h - hh) * 0.5, width: hw, height: hh }
}

function buildDissolveSpace(src: OverlayRect, palette: Rgb[]): OrbParticle[] {
  const cx = src.x + src.width * 0.5
  const cy = src.y + src.height * 0.5
  return Array.from({ length: 300 }, (_, i) => {
    const onEdge = i % 3 !== 0
    let sx: number
    let sy: number
    if (onEdge) {
      const edge = i % 4
      sx =
        edge < 2
          ? src.x + Math.random() * src.width
          : edge === 2
            ? src.x + 8
            : src.x + src.width - 8
      sy =
        edge >= 2
          ? src.y + Math.random() * src.height
          : edge === 0
            ? src.y + 8
            : src.y + src.height - 8
    } else {
      sx = src.x + Math.random() * src.width
      sy = src.y + Math.random() * src.height
    }
    const ang = Math.atan2(sy - cy, sx - cx) + (Math.random() - 0.5) * 0.55
    const dist = 70 + Math.random() * 190
    const tx = sx + Math.cos(ang) * dist
    const ty = sy + Math.sin(ang) * dist - 28 - Math.random() * 48
    return {
      sx,
      sy,
      c1x: sx + Math.cos(ang) * dist * 0.36 + (Math.random() - 0.5) * 36,
      c1y: sy + Math.sin(ang) * dist * 0.28 - 18,
      c2x: sx + Math.cos(ang) * dist * 0.78,
      c2y: sy + Math.sin(ang) * dist * 0.68 - 32,
      tx,
      ty,
      px: sx,
      py: sy,
      r: 1.1 + Math.random() * 2.4,
      alpha: 0.45 + Math.random() * 0.45,
      rgb: palette[i % palette.length],
      delay: Math.random() * 0.2,
      dur: 0.58 + Math.random() * 0.28,
      wobble: 4 + Math.random() * 8,
      phase: Math.random() * Math.PI * 2
    }
  })
}

function buildRectMorph(
  src: OverlayRect,
  dst: OverlayRect,
  palette: Rgb[],
  expand: boolean
): OrbParticle[] {
  const scx = src.x + src.width * 0.5
  const scy = src.y + src.height * 0.5
  const dcx = dst.x + dst.width * 0.5
  const dcy = dst.y + dst.height * 0.5
  return Array.from({ length: 320 }, (_, i) => {
    const pickPoint = (rect: OverlayRect, edgeBias: boolean): [number, number] => {
      if (edgeBias) {
        const edge = i % 4
        return [
          edge < 2
            ? rect.x + Math.random() * rect.width
            : edge === 2
              ? rect.x + 6
              : rect.x + rect.width - 6,
          edge >= 2
            ? rect.y + Math.random() * rect.height
            : edge === 0
              ? rect.y + 6
              : rect.y + rect.height - 6
        ]
      }
      return [rect.x + Math.random() * rect.width, rect.y + Math.random() * rect.height]
    }
    const onEdge = i % 3 !== 0
    const [sx, sy] = pickPoint(src, onEdge)
    const [tx, ty] = pickPoint(dst, onEdge)
    const distNorm = clamp(
      Math.hypot(sx - scx, sy - scy) / Math.max(1, Math.hypot(src.width * 0.5, src.height * 0.5)),
      0,
      1
    )
    const delay = (expand ? distNorm : 1 - distNorm) * 0.22 + Math.random() * 0.08
    const bend = (Math.random() - 0.5) * 160
    const mx = lerp(scx, dcx, 0.5)
    const my = lerp(scy, dcy, 0.5)
    return {
      sx,
      sy,
      c1x: lerp(sx, mx, 0.45) + bend * 0.55,
      c1y: lerp(sy, my, 0.35) + (expand ? -40 : 30) + (Math.random() - 0.5) * 70,
      c2x: lerp(mx, tx, 0.55) - bend * 0.35,
      c2y: lerp(my, ty, 0.65) + (Math.random() - 0.5) * 80,
      tx,
      ty,
      px: sx,
      py: sy,
      r: 1.3 + Math.random() * 2.6,
      alpha: 0.46 + Math.random() * 0.46,
      rgb: palette[i % palette.length],
      delay,
      dur: 0.52 + Math.random() * 0.22,
      wobble: 4 + Math.random() * 9,
      phase: Math.random() * Math.PI * 2
    }
  })
}

export default function UpdateOverlay(): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pillRef = useRef<HTMLDivElement>(null)
  const pctRef = useRef<HTMLSpanElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const labelRef = useRef<HTMLSpanElement>(null)
  const [payload, setPayload] = useState<UpdateOverlayPayload | null>(null)
  const realPercentRef = useRef(0)
  const realReadyRef = useRef(false)
  const realErrorRef = useRef<string | null>(null)

  useEffect(() => {
    document.documentElement.dataset.updateOverlay = 'true'
    let cancelled = false
    let started = false

    const applyStart = (next: UpdateOverlayPayload): void => {
      if (cancelled || !next || started) return
      started = true
      realPercentRef.current = 0
      realReadyRef.current = false
      realErrorRef.current = null
      setPayload(next)
    }

    let unsubStart: (() => void) | null = null
    let unsubUpdate: (() => void) | null = null

    void invoke<UpdateOverlayPayload | null>('update_overlay_ready')
      .then((initial) => {
        if (initial) applyStart(initial)
      })
      .catch(() => {})

    const applyUpdateState = (st: UpdateState): void => {
      if (st.status === 'downloading') {
        const pct = st.total > 0 ? Math.min(99, (st.received / st.total) * 100) : 20
        realPercentRef.current = Math.max(realPercentRef.current, pct)
      } else if (st.status === 'ready') {
        realPercentRef.current = 100
        realReadyRef.current = true
      } else if (st.status === 'error') {
        realErrorRef.current = st.error ?? 'Не удалось обновить'
      }
    }

    void invoke<UpdateState>('update_get')
      .then((initialState) => {
        if (!cancelled && initialState) applyUpdateState(initialState)
      })
      .catch(() => {})

    void Promise.all([
      listen<UpdateOverlayPayload>('update:overlay-start', (ev) => {
        started = false
        applyStart(ev.payload)
      }),
      listen<UpdateState>('update:state', (ev) => {
        applyUpdateState(ev.payload)
      })
    ]).then(([offStart, offUpd]) => {
      if (cancelled) {
        offStart()
        offUpd()
        return
      }
      unsubStart = offStart
      unsubUpdate = offUpd
      if (!started) {
        void invoke<UpdateOverlayPayload | null>('update_overlay_ready')
          .then((initial) => {
            if (initial) applyStart(initial)
          })
          .catch(() => {})
      }
    })

    return () => {
      cancelled = true
      unsubStart?.()
      unsubUpdate?.()
    }
  }, [])

  useEffect(() => {
    if (!payload) return
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = window.innerWidth
    const h = window.innerHeight
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const palette = makePalette(payload.accent)
    const accentRgb = palette[0]
    const pillRect: OverlayRect = {
      x: w - PILL_W - Math.max(24, payload.safeRight + 22),
      y: Math.max(18, payload.safeTop + 14),
      width: PILL_W,
      height: PILL_H
    }
    const fromRect = payload.fromRect
    const screenRect: OverlayRect = { x: 0, y: 0, width: w, height: h }
    const hudRect = computeHudRect(w, h, payload.version)

    let curPhase: Phase =
      payload.mode === 'relaunch'
        ? 'reappear'
        : payload.mode === 'to-fullscreen' ||
            payload.mode === 'to-window' ||
            payload.mode === 'to-hud' ||
            payload.mode === 'from-hud' ||
            payload.mode === 'dissolve-space'
          ? payload.mode
          : 'dissolve'
    let phaseStart = performance.now()
    let particles: OrbParticle[] = []
    let dissolveNotified = false
    let mainHidden = false
    let mainShown = false
    let swapped = false
    let displayedPct = 0
    let lastPctInt = -1
    let raf = 0

    const setPillStyle = (opacity: number, scale: number, yOff: number, blurPx: number): void => {
      const el = pillRef.current
      if (!el) return
      el.style.opacity = opacity.toFixed(4)
      el.style.transform = `translate3d(0, ${yOff.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`
      el.style.filter = blurPx > 0.1 ? `blur(${blurPx.toFixed(2)}px)` : 'none'
    }

    const setProgress = (pct: number, text?: string): void => {
      const clamped = clamp(pct, 0, 100)
      if (barRef.current) {
        barRef.current.style.transform = `scaleX(${(clamped / 100).toFixed(4)})`
      }
      const rounded = Math.round(clamped)
      if (rounded !== lastPctInt && pctRef.current) {
        lastPctInt = rounded
        pctRef.current.textContent = `${rounded}%`
      }
      if (text !== undefined && labelRef.current && labelRef.current.textContent !== text) {
        labelRef.current.textContent = text
      }
    }

    const initParticles = (p: Phase): void => {
      if (p === 'dissolve') particles = buildToPill(fromRect, pillRect, palette)
      else if (p === 'evaporate') particles = buildEvaporate(pillRect, palette)
      else if (p === 'reappear') particles = buildReappear(pillRect, palette)
      else if (p === 'bloom') particles = buildBloom(pillRect, fromRect, palette)
      else if (p === 'to-fullscreen')
        particles = buildRectMorph(fromRect, screenRect, palette, true)
      else if (p === 'to-window') particles = buildRectMorph(screenRect, fromRect, palette, false)
      else if (p === 'to-hud') particles = buildRectMorph(fromRect, hudRect, palette, true)
      else if (p === 'from-hud') particles = buildRectMorph(hudRect, fromRect, palette, false)
      else if (p === 'dissolve-space') {
        const src = payload.version === 'ambient' ? screenRect : hudRect
        particles = buildDissolveSpace(src, palette)
      } else particles = []
    }

    const enterPhase = (next: Phase, now: number): void => {
      curPhase = next
      phaseStart = now
      initParticles(next)
    }

    setPillStyle(0, 0.78, -6, 10)
    setProgress(
      0,
      payload.mode === 'relaunch' ? `Готово · ${payload.version}` : `Обновление ${payload.version}`
    )
    initParticles(curPhase)

    const tick = (now: number): void => {
      const elapsed = now - phaseStart
      ctx.clearRect(0, 0, w, h)

      if (curPhase === 'dissolve') {
        const p = clamp(elapsed / DISSOLVE_MS, 0, 1)
        if (!dissolveNotified) {
          dissolveNotified = true
          // Trigger main window fade/blur right as the overlay draws its very first particles!
          void invoke('update_overlay_begin_dissolve').catch(() => {})
        }
        if (!mainHidden && p >= 0.46) {
          mainHidden = true
          void invoke('update_overlay_hide_main').catch(() => {})
        }

        // Pill condenses smoothly right out of the arriving particle stream
        const pillIn = smoothstep(0.48, 0.96, p)
        setPillStyle(
          pillIn,
          lerp(0.76, 1, easeOutQuint(pillIn)),
          lerp(-8, 0, pillIn),
          (1 - pillIn) * 10
        )

        for (const pt of particles) {
          const lt = clamp((p - pt.delay) / pt.dur, 0, 1)
          if (lt <= 0) continue
          const e = easeInOutCubic(lt)
          const wave = Math.sin(e * Math.PI) * pt.wobble * Math.sin(pt.phase + e * 5)
          const x = bezier3(pt.sx, pt.c1x, pt.c2x, pt.tx, e) + wave
          const y = bezier3(pt.sy, pt.c1y, pt.c2y, pt.ty, e) - Math.sin(e * Math.PI) * 8
          const fadeIn = smoothstep(0, 0.14, lt)
          const fadeOut = 1 - smoothstep(0.72, 1.0, lt)
          const radius = pt.r * lerp(1.1, 0.58, e)
          drawDroplet(ctx, pt, x, y, radius, pt.alpha * fadeIn * fadeOut, true)
          pt.px = x
          pt.py = y
        }

        if (p >= 1) {
          setPillStyle(1, 1, 0, 0)
          enterPhase('downloading', now)
        }
      } else if (curPhase === 'downloading') {
        const breath = 1 + Math.sin(elapsed * 0.0032) * 0.006
        setPillStyle(1, breath, 0, 0)
        if (realErrorRef.current) {
          setProgress(displayedPct, realErrorRef.current)
          if (elapsed > 2600) {
            ctx.clearRect(0, 0, w, h)
            setPillStyle(0, 0.85, -8, 10)
            setPayload(null)
            void invoke('update_overlay_show_main', { version: '' }).catch(() => {})
            void invoke('update_overlay_close').catch(() => {})
            return
          }
        } else {
          displayedPct += (realPercentRef.current - displayedPct) * 0.12
          if (realReadyRef.current) displayedPct = 100
          setProgress(
            displayedPct,
            realReadyRef.current ? `Готово · ${payload.version}` : `Обновление ${payload.version}`
          )
          if (realReadyRef.current && elapsed > 360) {
            enterPhase('evaporate', now)
          }
        }
      } else if (curPhase === 'evaporate') {
        const p = clamp(elapsed / EVAPORATE_MS, 0, 1)
        const pillOut = 1 - smoothstep(0.0, 0.56, p)
        setPillStyle(pillOut, lerp(0.88, 1, pillOut), lerp(-10, 0, pillOut), (1 - pillOut) * 11)

        for (const pt of particles) {
          const lt = clamp((p - pt.delay) / pt.dur, 0, 1)
          if (lt <= 0) continue
          const e = easeOutQuint(lt)
          const x =
            bezier3(pt.sx, pt.c1x, pt.c2x, pt.tx, e) + Math.sin(pt.phase + e * 4) * pt.wobble
          const y = bezier3(pt.sy, pt.c1y, pt.c2y, pt.ty, e)
          const fadeIn = smoothstep(0, 0.12, lt)
          const fadeOut = Math.pow(1 - lt, 1.55)
          drawDroplet(ctx, pt, x, y, pt.r * (1 - e * 0.48), pt.alpha * fadeIn * fadeOut, false)
          pt.px = x
          pt.py = y
        }

        if (p >= 1) {
          setPillStyle(0, 0.88, -10, 11)
          ctx.clearRect(0, 0, w, h)
          setPillStyle(0, 0.85, -8, 10)
          setPayload(null)
          void invoke('update_overlay_close').catch(() => {})
          return
        }
      } else if (curPhase === 'reappear') {
        const p = clamp(elapsed / REAPPEAR_MS, 0, 1)
        const pillIn = smoothstep(0.32, 0.94, p)
        setPillStyle(
          pillIn,
          lerp(0.82, 1, easeOutQuint(pillIn)),
          lerp(-8, 0, pillIn),
          (1 - pillIn) * 10
        )

        for (const pt of particles) {
          const lt = clamp((p - pt.delay) / pt.dur, 0, 1)
          if (lt <= 0) continue
          const e = easeOutQuint(lt)
          const x = bezier3(pt.sx, pt.c1x, pt.c2x, pt.tx, e)
          const y = bezier3(pt.sy, pt.c1y, pt.c2y, pt.ty, e)
          const fadeIn = smoothstep(0, 0.16, lt)
          const fadeOut = 1 - smoothstep(0.7, 1.0, lt)
          drawDroplet(ctx, pt, x, y, pt.r * lerp(0.85, 0.65, e), pt.alpha * fadeIn * fadeOut, true)
          pt.px = x
          pt.py = y
        }

        if (p >= 1) {
          setPillStyle(1, 1, 0, 0)
          enterPhase('bloom', now)
        }
      } else if (curPhase === 'bloom') {
        const p = clamp(elapsed / BLOOM_MS, 0, 1)
        // Pill dissolves directly into the outgoing stream
        const pillOut = 1 - smoothstep(0.0, 0.44, p)
        setPillStyle(pillOut, lerp(0.84, 1, pillOut), lerp(-6, 0, pillOut), (1 - pillOut) * 10)

        for (const pt of particles) {
          const lt = clamp((p - pt.delay) / pt.dur, 0, 1)
          if (lt <= 0) continue
          const e = easeInOutCubic(lt)
          const x = bezier3(pt.sx, pt.c1x, pt.c2x, pt.tx, e)
          const y = bezier3(pt.sy, pt.c1y, pt.c2y, pt.ty, e)
          const fadeIn = smoothstep(0, 0.12, lt)
          const fadeOut = 1 - smoothstep(0.68, 1.0, lt)
          drawDroplet(ctx, pt, x, y, pt.r * lerp(0.72, 1.18, e), pt.alpha * fadeIn * fadeOut, true)
          pt.px = x
          pt.py = y
        }

        // Translucent expanding window silhouette that crossfades into the real window
        const boxT = easeOutQuint(clamp((p - 0.16) / 0.72, 0, 1))
        if (boxT > 0.01 && boxT < 0.99) {
          const bx = lerp(pillRect.x + pillRect.width * 0.5, fromRect.x, boxT)
          const by = lerp(pillRect.y + pillRect.height * 0.5, fromRect.y, boxT)
          const bw = lerp(pillRect.width * 0.4, fromRect.width, boxT)
          const bh = lerp(pillRect.height * 0.4, fromRect.height, boxT)
          const outlineAlpha = (1 - smoothstep(0.55, 1.0, boxT)) * 0.55
          ctx.save()
          ctx.fillStyle = `rgba(10, 10, 14, ${(outlineAlpha * 0.42).toFixed(4)})`
          ctx.strokeStyle = `rgba(${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}, ${(outlineAlpha * 0.9).toFixed(4)})`
          ctx.lineWidth = 1.25
          ctx.beginPath()
          ctx.roundRect(bx, by, bw, bh, lerp(20, 14, boxT))
          ctx.fill()
          ctx.stroke()
          ctx.restore()
        }

        if (!mainShown && p >= 0.44) {
          mainShown = true
          void invoke('update_overlay_show_main', {
            version: payload.version
          }).catch(() => {})
        }

        if (p >= 1) {
          ctx.clearRect(0, 0, w, h)
          setPillStyle(0, 0.85, -8, 10)
          setPayload(null)
          void invoke('update_overlay_close').catch(() => {})
          return
        }
      } else if (
        curPhase === 'to-fullscreen' ||
        curPhase === 'to-window' ||
        curPhase === 'to-hud' ||
        curPhase === 'from-hud'
      ) {
        const expand = curPhase === 'to-fullscreen' || curPhase === 'to-hud'
        const isHudTarget = curPhase === 'to-hud' || curPhase === 'from-hud'
        const p = clamp(elapsed / MORPH_MS, 0, 1)
        setPillStyle(0, 0.8, 0, 0)

        if (!dissolveNotified) {
          dissolveNotified = true
          if (expand) {
            void invoke('update_overlay_begin_dissolve').catch(() => {})
          } else {
            void invoke('transition_begin_hud_exit').catch(() => {})
          }
        }

        if (!swapped && p >= 0.4) {
          swapped = true
          if (expand) {
            void invoke('transition_swap_to_hud').catch(() => {})
          } else {
            void invoke('transition_swap_to_main').catch(() => {})
          }
        }

        const otherRect = isHudTarget ? hudRect : screenRect
        const src = expand ? fromRect : otherRect
        const dst = expand ? otherRect : fromRect
        const boxT = easeInOutCubic(clamp(p / 0.88, 0, 1))
        const bx = lerp(src.x, dst.x, boxT)
        const by = lerp(src.y, dst.y, boxT)
        const bw = lerp(src.width, dst.width, boxT)
        const bh = lerp(src.height, dst.height, boxT)
        const outlineAlpha = Math.sin(p * Math.PI) * (isHudTarget ? 0.78 : 0.62)
        if (outlineAlpha > 0.01) {
          const fromR = expand ? 18 : isHudTarget ? 24 : 0
          const toR = expand ? (isHudTarget ? 24 : 0) : 18
          ctx.save()
          ctx.fillStyle = `rgba(10, 10, 14, ${(outlineAlpha * 0.34).toFixed(4)})`
          ctx.strokeStyle = `rgba(${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}, ${(outlineAlpha * 0.9).toFixed(4)})`
          ctx.lineWidth = isHudTarget ? 1.8 : 1.4
          ctx.beginPath()
          ctx.roundRect(bx, by, bw, bh, lerp(fromR, toR, boxT))
          ctx.fill()
          ctx.stroke()
          ctx.restore()
        }

        for (const pt of particles) {
          const lt = clamp((p - pt.delay) / pt.dur, 0, 1)
          if (lt <= 0) continue
          const e = easeInOutCubic(lt)
          const wave = Math.sin(e * Math.PI) * pt.wobble * Math.sin(pt.phase + e * 4.5)
          const x = bezier3(pt.sx, pt.c1x, pt.c2x, pt.tx, e) + wave
          const y = bezier3(pt.sy, pt.c1y, pt.c2y, pt.ty, e)
          const fadeIn = smoothstep(0, 0.14, lt)
          const fadeOut = 1 - smoothstep(0.68, 1.0, lt)
          const radius = pt.r * (expand ? lerp(1.15, 0.65, e) : lerp(0.8, 1.15, e))
          drawDroplet(ctx, pt, x, y, radius, pt.alpha * fadeIn * fadeOut, true)
          pt.px = x
          pt.py = y
        }

        if (p >= 1) {
          ctx.clearRect(0, 0, w, h)
          setPillStyle(0, 0.85, -8, 10)
          setPayload(null)
          void invoke('update_overlay_close').catch(() => {})
          return
        }
      } else if (curPhase === 'dissolve-space') {
        const p = clamp(elapsed / 780, 0, 1)
        setPillStyle(0, 0.8, 0, 0)

        if (!dissolveNotified) {
          dissolveNotified = true
          void invoke('transition_begin_hud_exit').catch(() => {})
        }

        for (const pt of particles) {
          const lt = clamp((p - pt.delay) / pt.dur, 0, 1)
          if (lt <= 0) continue
          const e = easeOutQuint(lt)
          const wave = Math.sin(e * Math.PI) * pt.wobble * Math.sin(pt.phase + e * 3.5)
          const x = bezier3(pt.sx, pt.c1x, pt.c2x, pt.tx, e) + wave
          const y = bezier3(pt.sy, pt.c1y, pt.c2y, pt.ty, e)
          const fadeIn = smoothstep(0, 0.12, lt)
          const fadeOut = Math.pow(1 - lt, 1.5)
          drawDroplet(ctx, pt, x, y, pt.r * lerp(1.0, 0.35, e), pt.alpha * fadeIn * fadeOut, false)
          pt.px = x
          pt.py = y
        }

        if (p >= 1) {
          ctx.clearRect(0, 0, w, h)
          setPillStyle(0, 0.85, -8, 10)
          setPayload(null)
          void invoke('update_overlay_close').catch(() => {})
          return
        }
      }

      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [payload])

  const accent = payload?.accent ?? [255, 132, 112]
  const pillStyle = {
    '--upd-r': accent[0],
    '--upd-g': accent[1],
    '--upd-b': accent[2],
    top: payload ? Math.max(18, payload.safeTop + 14) : 32,
    right: payload ? Math.max(24, payload.safeRight + 22) : 24,
    width: PILL_W,
    height: PILL_H
  } as CSSProperties

  return (
    <div className="upd-overlay-root" aria-hidden="true">
      <canvas ref={canvasRef} className="upd-overlay-canvas" />
      <div ref={pillRef} className="upd-pill" style={pillStyle}>
        <div className="upd-pill-sheen" />
        <div className="upd-pill-logo">
          <Logo size={20} animated />
        </div>
        <div className="upd-pill-body">
          <div className="upd-pill-row">
            <span className="upd-pill-brand">trashee</span>
            <span ref={pctRef} className="upd-pill-pct">
              0%
            </span>
          </div>
          <div className="upd-pill-row sub">
            <span ref={labelRef} className="upd-pill-title">
              Обновление…
            </span>
          </div>
          <div className="upd-pill-bar">
            <div ref={barRef} className="upd-pill-bar-fill" />
          </div>
        </div>
      </div>
    </div>
  )
}
