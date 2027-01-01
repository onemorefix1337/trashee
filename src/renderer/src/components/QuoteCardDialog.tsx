import { useEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import type { Track } from '../../../shared/types'
import { artistNames, coverUrl, dominantColor, type Rgb } from '../lib/cover'
import { playUiSound } from '../lib/ui-sounds'
import { showToast } from '../store/toast'

type Template = 'glass' | 'minimal' | 'vinyl' | 'poster' | 'neon' | 'paper' | 'polaroid'
type Ratio = 'wide' | 'square' | 'portrait' | 'story'
type QuoteFont = 'sans' | 'serif' | 'mono'

const TEMPLATES: { id: Template; label: string }[] = [
  { id: 'glass', label: 'Стекло' },
  { id: 'minimal', label: 'Минимал' },
  { id: 'vinyl', label: 'Винил' },
  { id: 'poster', label: 'Постер' },
  { id: 'neon', label: 'Неон' },
  { id: 'paper', label: 'Газета' },
  { id: 'polaroid', label: 'Полароид' }
]

const RATIOS: { id: Ratio; label: string; w: number; h: number }[] = [
  { id: 'wide', label: '3:2', w: 720, h: 480 },
  { id: 'square', label: '1:1', w: 680, h: 680 },
  { id: 'portrait', label: '4:5', w: 600, h: 750 },
  { id: 'story', label: '9:16', w: 540, h: 960 }
]

const FONT_FAMILIES: Record<QuoteFont, string> = {
  sans: '-apple-system, BlinkMacSystemFont, Inter, sans-serif',
  serif: "'New York', Georgia, 'Times New Roman', serif",
  mono: "'SF Mono', 'JetBrains Mono', ui-monospace, Menlo, monospace"
}

interface FrameAnim {
  glowPulse: number
  textAlpha: number
  textOffsetY: number
  discAngle: number
}

const STATIC_ANIM: FrameAnim = {
  glowPulse: 1,
  textAlpha: 1,
  textOffsetY: 0,
  discAngle: 0
}

function drawQuoteFrame(
  c: CanvasRenderingContext2D,
  w: number,
  h: number,
  track: Track,
  template: Template,
  ratio: Ratio,
  font: QuoteFont,
  picked: number[],
  lines: string[],
  img?: HTMLImageElement,
  rgb?: Rgb | null,
  anim: FrameAnim = STATIC_ANIM
): void {
  const family = FONT_FAMILIES[font]
  const isLight = template === 'paper' || template === 'polaroid'
  const fg = isLight ? '#141418' : '#ffffff'
  const fgMuted = isLight ? 'rgba(20,20,24,0.62)' : 'rgba(255,255,255,0.64)'

  c.clearRect(0, 0, w, h)
  const [ar, ag, ab] = rgb ?? [168, 108, 255]
  const dark = (f: number): string =>
    `rgb(${Math.round(ar * f)}, ${Math.round(ag * f)}, ${Math.round(ab * f)})`

  if (template === 'paper') {
    c.fillStyle = '#f3efe6'
    c.fillRect(0, 0, w, h)
  } else if (template === 'polaroid') {
    c.fillStyle = '#121216'
    c.fillRect(0, 0, w, h)
  } else if (template === 'poster') {
    const g = c.createLinearGradient(0, 0, w, h)
    g.addColorStop(0, `rgb(${ar}, ${ag}, ${ab})`)
    g.addColorStop(1, dark(0.28))
    c.fillStyle = g
    c.fillRect(0, 0, w, h)
  } else if (template === 'neon') {
    c.fillStyle = '#06050c'
    c.fillRect(0, 0, w, h)
    const glow = c.createRadialGradient(
      w * 0.5,
      h * 0.45,
      20,
      w * 0.5,
      h * 0.45,
      w * (0.72 * (0.92 + 0.08 * anim.glowPulse))
    )
    glow.addColorStop(0, `rgba(${ar}, ${ag}, ${ab}, ${Math.min(0.72, 0.48 * anim.glowPulse)})`)
    glow.addColorStop(1, 'rgba(6,5,12,0)')
    c.fillStyle = glow
    c.fillRect(0, 0, w, h)
  } else {
    const grad = c.createLinearGradient(0, 0, w, h)
    if (template === 'minimal') {
      grad.addColorStop(0, dark(0.16))
      grad.addColorStop(0.55, '#0e0e13')
      grad.addColorStop(1, '#08080b')
    } else if (template === 'vinyl') {
      grad.addColorStop(0, dark(0.28))
      grad.addColorStop(0.55, dark(0.12))
      grad.addColorStop(1, '#07070a')
    } else {
      grad.addColorStop(0, dark(0.42))
      grad.addColorStop(0.55, dark(0.18))
      grad.addColorStop(1, '#08080c')
    }
    c.fillStyle = grad
    c.fillRect(0, 0, w, h)
  }

  if (!isLight && template !== 'neon') {
    const bloomRadius = w * (0.72 * (0.9 + 0.12 * anim.glowPulse))
    const baseAlpha = template === 'minimal' ? 0.14 : 0.26
    const bloom = c.createRadialGradient(w * 0.28, h * 0.3, 10, w * 0.28, h * 0.3, bloomRadius)
    bloom.addColorStop(
      0,
      `rgba(${ar}, ${ag}, ${ab}, ${Math.min(0.55, baseAlpha * anim.glowPulse)})`
    )
    bloom.addColorStop(1, `rgba(${ar}, ${ag}, ${ab}, 0)`)
    c.fillStyle = bloom
    c.fillRect(0, 0, w, h)
  }

  const pad = ratio === 'story' ? 48 : 40
  const cardX = pad
  const cardY = pad
  const cardW = w - pad * 2
  const cardH = h - pad * 2

  if (template === 'polaroid') {
    c.fillStyle = '#faf8f4'
    c.beginPath()
    c.roundRect(cardX, cardY, cardW, cardH, 12)
    c.fill()
  } else if (template === 'paper') {
    c.strokeStyle = 'rgba(20,20,24,0.22)'
    c.lineWidth = 2
    c.strokeRect(cardX, cardY, cardW, cardH)
  } else if (template === 'neon') {
    c.fillStyle = 'rgba(10,10,18,0.68)'
    c.strokeStyle = `rgba(${ar}, ${ag}, ${ab}, ${Math.min(1, 0.85 * anim.glowPulse)})`
    c.lineWidth = 2.5
    c.beginPath()
    c.roundRect(cardX, cardY, cardW, cardH, 24)
    c.fill()
    c.stroke()
  } else {
    c.fillStyle = template === 'glass' ? 'rgba(255,255,255,0.065)' : 'rgba(255,255,255,0.04)'
    c.strokeStyle = `rgba(${Math.min(255, ar + 60)}, ${Math.min(255, ag + 60)}, ${Math.min(255, ab + 60)}, 0.24)`
    c.lineWidth = 1.5
    c.beginPath()
    c.roundRect(cardX, cardY, cardW, cardH, 28)
    c.fill()
    c.stroke()
  }

  const artSize = ratio === 'story' ? 104 : 72
  if (template === 'vinyl') {
    const cx = cardX + cardW - 110
    const cy = h / 2
    c.save()
    c.beginPath()
    c.roundRect(cardX, cardY, cardW, cardH, 28)
    c.clip()
    c.translate(cx, cy)
    c.rotate(anim.discAngle)
    const discGrad = c.createRadialGradient(-28, -28, 12, 0, 0, 108)
    discGrad.addColorStop(0, '#2a2635')
    discGrad.addColorStop(0.55, '#111016')
    discGrad.addColorStop(1, '#060609')
    c.fillStyle = discGrad
    c.beginPath()
    c.arc(0, 0, 104, 0, Math.PI * 2)
    c.fill()
    c.strokeStyle = 'rgba(255,255,255,0.08)'
    c.lineWidth = 1
    for (const r of [88, 76, 64, 52]) {
      c.beginPath()
      c.arc(0, 0, r, 0, Math.PI * 2)
      c.stroke()
    }
    if (img) {
      c.save()
      c.beginPath()
      c.arc(0, 0, 31, 0, Math.PI * 2)
      c.clip()
      c.drawImage(img, -31, -31, 62, 62)
      c.restore()
    }
    c.fillStyle = '#09090d'
    c.beginPath()
    c.arc(0, 0, 7, 0, Math.PI * 2)
    c.fill()
    c.restore()
  }

  if (img) {
    c.save()
    c.beginPath()
    c.roundRect(cardX + 32, cardY + 32, artSize, artSize, template === 'paper' ? 4 : 16)
    c.clip()
    c.drawImage(img, cardX + 32, cardY + 32, artSize, artSize)
    c.restore()
  }

  const textLeft = cardX + 32 + artSize + 18
  c.fillStyle = fg
  c.font = `700 ${ratio === 'story' ? 28 : 22}px ${family}`
  c.fillText(track.title.slice(0, 32), textLeft, cardY + 32 + artSize * 0.44)
  c.fillStyle = fgMuted
  c.font = `500 ${ratio === 'story' ? 20 : 16}px ${family}`
  c.fillText(artistNames(track).slice(0, 36), textLeft, cardY + 32 + artSize * 0.78)

  const quote = [...picked]
    .sort((a, b) => a - b)
    .map((i) => lines[i])
    .filter(Boolean)
    .join('\n')
  const fontSize = ratio === 'story' ? 36 : ratio === 'wide' ? 30 : 34
  const lineHeight = Math.round(fontSize * 1.32)
  const maxTextWidth = template === 'vinyl' ? cardW - 260 : cardW - 64
  const quoteLines = wrapText(c, quote || track.title, maxTextWidth, fontSize, family).slice(0, 7)
  c.save()
  c.globalAlpha = anim.textAlpha
  c.fillStyle = fg
  c.font = `700 ${fontSize}px ${family}`
  const areaTop = cardY + 32 + artSize + 24
  const areaBottom = cardY + cardH - 48
  const blockH = quoteLines.length * lineHeight
  const startY =
    areaTop + Math.max(0, (areaBottom - areaTop - blockH) / 2) + fontSize * 0.85 + anim.textOffsetY
  quoteLines.forEach((line, idx) => {
    c.fillText(line, cardX + 32, startY + idx * lineHeight)
  })
  c.restore()

  c.fillStyle = fgMuted
  c.font = `600 14px ${family}`
  c.fillText('trashee', cardX + 32, cardY + cardH - 24)
}

export default function QuoteCardDialog({
  open,
  track,
  lines,
  onClose
}: {
  open: boolean
  track: Track | null
  lines: string[]
  onClose: () => void
}): JSX.Element {
  const [template, setTemplate] = useState<Template>('glass')
  const [ratio, setRatio] = useState<Ratio>('wide')
  const [font, setFont] = useState<QuoteFont>('sans')
  const [picked, setPicked] = useState<number[]>([0])
  const [recording, setRecording] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const loadedImgRef = useRef<HTMLImageElement | undefined>(undefined)
  const loadedRgbRef = useRef<Rgb | null>(null)
  const recorderCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!open) {
      recorderCleanupRef.current?.()
      recorderCleanupRef.current = null
      queueMicrotask(() => setRecording(false))
      return
    }
    queueMicrotask(() => setPicked(lines.length > 0 ? [0] : []))
  }, [open, lines])

  useEffect(() => {
    return () => {
      recorderCleanupRef.current?.()
      recorderCleanupRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!open || !track || !canvasRef.current) return
    const canvas = canvasRef.current
    const dim = RATIOS.find((r) => r.id === ratio) ?? RATIOS[0]
    const w = dim.w
    const h = dim.h
    canvas.width = w
    canvas.height = h
    const c = canvas.getContext('2d')
    if (!c) return

    loadedImgRef.current = undefined
    loadedRgbRef.current = null
    drawQuoteFrame(c, w, h, track, template, ratio, font, picked, lines)

    const url = coverUrl(track, '400x400')
    if (url) {
      let alive = true
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        if (!alive) return
        loadedImgRef.current = img
        drawQuoteFrame(
          c,
          w,
          h,
          track,
          template,
          ratio,
          font,
          picked,
          lines,
          loadedImgRef.current,
          loadedRgbRef.current
        )
      }
      img.src = url
      void dominantColor(url).then((rgb) => {
        if (!alive) return
        loadedRgbRef.current = rgb
        drawQuoteFrame(
          c,
          w,
          h,
          track,
          template,
          ratio,
          font,
          picked,
          lines,
          loadedImgRef.current,
          loadedRgbRef.current
        )
      })
      return () => {
        alive = false
      }
    }
    return undefined
  }, [open, track, template, ratio, font, picked, lines])

  const savePng = (): void => {
    const canvas = canvasRef.current
    if (!canvas || !track) return
    const link = document.createElement('a')
    link.download = `${track.title.replace(/[^\p{L}\p{N} -]/gu, '')}-quote.png`
    link.href = canvas.toDataURL('image/png')
    link.click()
    playUiSound('confirm')
    showToast('Карточка сохранена (PNG)')
  }

  const copyPng = async (): Promise<void> => {
    const canvas = canvasRef.current
    if (!canvas || !navigator.clipboard || typeof ClipboardItem === 'undefined') {
      savePng()
      return
    }
    canvas.toBlob(async (blob) => {
      if (!blob) return
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
        playUiSound('confirm')
        showToast('Карточка скопирована в буфер')
      } catch {
        savePng()
      }
    }, 'image/png')
  }

  const saveWebm = (): void => {
    if (!track || recording) return
    if (typeof MediaRecorder === 'undefined') {
      showToast('Браузер не поддерживает запись WebM')
      return
    }
    const dim = RATIOS.find((r) => r.id === ratio) ?? RATIOS[0]
    const offscreen = document.createElement('canvas')
    offscreen.width = dim.w
    offscreen.height = dim.h
    if (typeof offscreen.captureStream !== 'function') {
      showToast('Браузер не поддерживает запись видео с canvas')
      return
    }
    const ctx = offscreen.getContext('2d')
    if (!ctx) return

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : MediaRecorder.isTypeSupported('video/webm')
        ? 'video/webm'
        : ''
    if (!mimeType) {
      showToast('Браузер не поддерживает формат WebM')
      return
    }

    const stream = offscreen.captureStream(30)
    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 })
    } catch {
      stream.getTracks().forEach((t) => t.stop())
      showToast('Не удалось запустить запись WebM')
      return
    }

    const chunks: BlobPart[] = []
    let cancelled = false
    let rafId = 0

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data)
    }
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop())
      recorderCleanupRef.current = null
      setRecording(false)
      if (cancelled || chunks.length === 0) return
      const blob = new Blob(chunks, { type: mimeType })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.download = 'trashee-quote.webm'
      link.href = url
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      playUiSound('confirm')
      showToast('Видео сохранено (WebM)')
    }

    recorderCleanupRef.current = () => {
      cancelled = true
      if (rafId) cancelAnimationFrame(rafId)
      if (recorder.state !== 'inactive') recorder.stop()
      stream.getTracks().forEach((t) => t.stop())
    }

    const img = loadedImgRef.current
    const rgb = loadedRgbRef.current
    const durationMs = 4000
    const start = performance.now()
    setRecording(true)

    drawQuoteFrame(ctx, dim.w, dim.h, track, template, ratio, font, picked, lines, img, rgb, {
      glowPulse: 0.8,
      textAlpha: 0,
      textOffsetY: 14,
      discAngle: 0
    })
    recorder.start()

    const tick = (now: number): void => {
      if (cancelled) return
      const elapsed = now - start
      const fadeProgress = Math.min(1, elapsed / 1100)
      const eased = 1 - Math.pow(1 - fadeProgress, 3)
      drawQuoteFrame(ctx, dim.w, dim.h, track, template, ratio, font, picked, lines, img, rgb, {
        glowPulse: 0.8 + 0.35 * Math.sin(elapsed * 0.003),
        textAlpha: eased,
        textOffsetY: (1 - eased) * 14,
        discAngle: (elapsed / durationMs) * Math.PI * 0.5
      })
      if (elapsed >= durationMs) {
        if (recorder.state !== 'inactive') recorder.stop()
        return
      }
      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
  }

  const toggleLine = (i: number): void => {
    setPicked((prev) => {
      if (prev.includes(i)) return prev.filter((x) => x !== i)
      if (prev.length >= 4) return [...prev.slice(1), i]
      return [...prev, i]
    })
  }

  if (typeof document === 'undefined') return <></>

  return createPortal(
    <AnimatePresence>
      {open && track && (
        <motion.div
          className="cmdk-backdrop quote-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            className="quote-dialog"
            initial={{ opacity: 0, scale: 0.95, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="quote-head" style={{ flexWrap: 'wrap', gap: 10 }}>
              <strong>Карточка со строчкой</strong>
              <div className="eq-presets" style={{ flexWrap: 'wrap' }}>
                {TEMPLATES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`chip${template === t.id ? ' on' : ''}`}
                    onClick={() => setTemplate(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="eq-presets" style={{ flexWrap: 'wrap' }}>
                {RATIOS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className={`chip${ratio === r.id ? ' on' : ''}`}
                    onClick={() => setRatio(r.id)}
                  >
                    {r.label}
                  </button>
                ))}
                {(['sans', 'serif', 'mono'] as QuoteFont[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`chip${font === f ? ' on' : ''}`}
                    onClick={() => setFont(f)}
                  >
                    {f === 'sans' ? 'Sans' : f === 'serif' ? 'Serif' : 'Mono'}
                  </button>
                ))}
              </div>
            </div>
            <div className="quote-body">
              <canvas ref={canvasRef} className="quote-canvas" />
              <div className="quote-lines">
                {lines.slice(0, 40).map((l, i) => (
                  <button
                    key={`${i}-${l}`}
                    type="button"
                    className={`quote-line-btn${picked.includes(i) ? ' on' : ''}`}
                    onClick={() => toggleLine(i)}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <div className="quote-foot">
              <button type="button" className="chip" onClick={onClose}>
                Закрыть
              </button>
              <button type="button" className="chip" onClick={saveWebm} disabled={recording}>
                {recording ? 'Запись…' : 'Видео (WebM)'}
              </button>
              <button type="button" className="chip" onClick={() => void copyPng()}>
                Копировать PNG
              </button>
              <button type="button" className="chip on" onClick={savePng}>
                Сохранить PNG
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  )
}

function wrapText(
  c: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fontSize: number,
  family: string
): string[] {
  c.font = `700 ${fontSize}px ${family}`
  const out: string[] = []
  for (const para of text.split('\n')) {
    const words = para.split(' ')
    let line = ''
    for (const w of words) {
      const test = line ? `${line} ${w}` : w
      if (c.measureText(test).width > maxWidth && line) {
        out.push(line)
        line = w
      } else {
        line = test
      }
    }
    if (line) out.push(line)
  }
  return out
}
