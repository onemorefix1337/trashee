import { useEffect, useRef, useState, type JSX } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { Track } from '../../../shared/types'
import { artistNames, coverUrl } from '../lib/cover'
import { playUiSound } from '../lib/ui-sounds'
import { showToast } from '../store/toast'

type Template = 'glass' | 'minimal' | 'vinyl' | 'story'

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
  const [picked, setPicked] = useState<number[]>([0])
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!open) return
    queueMicrotask(() => setPicked(lines.length > 0 ? [0] : []))
  }, [open, lines])

  useEffect(() => {
    if (!open || !track || !canvasRef.current) return
    const canvas = canvasRef.current
    const w = template === 'story' ? 540 : 720
    const h = template === 'story' ? 960 : 480
    canvas.width = w
    canvas.height = h
    const c = canvas.getContext('2d')
    if (!c) return

    const draw = (img?: HTMLImageElement): void => {
      c.clearRect(0, 0, w, h)
      const grad = c.createLinearGradient(0, 0, w, h)
      if (template === 'minimal') {
        grad.addColorStop(0, '#0d0d11')
        grad.addColorStop(1, '#191922')
      } else if (template === 'vinyl') {
        grad.addColorStop(0, '#181020')
        grad.addColorStop(1, '#09090d')
      } else {
        grad.addColorStop(0, '#27143e')
        grad.addColorStop(0.55, '#120d1f')
        grad.addColorStop(1, '#08080c')
      }
      c.fillStyle = grad
      c.fillRect(0, 0, w, h)

      const pad = template === 'story' ? 48 : 44
      const cardX = pad
      const cardY = pad
      const cardW = w - pad * 2
      const cardH = h - pad * 2

      c.fillStyle =
        template === 'glass' ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.03)'
      c.strokeStyle = 'rgba(255,255,255,0.14)'
      c.lineWidth = 1.5
      c.beginPath()
      c.roundRect(cardX, cardY, cardW, cardH, 28)
      c.fill()
      c.stroke()

      const artSize = template === 'story' ? 110 : 72
      if (template === 'vinyl') {
        const cx = w - pad - 86
        const cy = h / 2
        c.fillStyle = '#09090c'
        c.beginPath()
        c.arc(cx, cy, 98, 0, Math.PI * 2)
        c.fill()
        c.strokeStyle = 'rgba(255,255,255,0.1)'
        c.lineWidth = 1.2
        c.beginPath()
        c.arc(cx, cy, 66, 0, Math.PI * 2)
        c.stroke()
      }

      if (img) {
        c.save()
        c.beginPath()
        c.roundRect(cardX + 32, cardY + 32, artSize, artSize, 16)
        c.clip()
        c.drawImage(img, cardX + 32, cardY + 32, artSize, artSize)
        c.restore()
      }

      const textLeft = cardX + 32 + artSize + 18
      c.fillStyle = '#ffffff'
      c.font = `700 ${template === 'story' ? 28 : 22}px -apple-system, BlinkMacSystemFont, Inter, sans-serif`
      c.fillText(track.title.slice(0, 32), textLeft, cardY + 32 + artSize * 0.44)
      c.fillStyle = 'rgba(255,255,255,0.64)'
      c.font = `500 ${template === 'story' ? 20 : 16}px -apple-system, BlinkMacSystemFont, Inter, sans-serif`
      c.fillText(artistNames(track).slice(0, 36), textLeft, cardY + 32 + artSize * 0.78)

      const quote = picked
        .sort((a, b) => a - b)
        .map((i) => lines[i])
        .filter(Boolean)
        .join('\n')
      const quoteLines = wrapText(c, quote || track.title, cardW - 64, template === 'story' ? 36 : 30)
      c.fillStyle = '#ffffff'
      c.font = `700 ${template === 'story' ? 36 : 30}px -apple-system, BlinkMacSystemFont, Inter, sans-serif`
      const startY =
        template === 'story'
          ? cardY + cardH * 0.46 - (quoteLines.length * 46) / 2
          : cardY + 148
      quoteLines.slice(0, 6).forEach((line, idx) => {
        c.fillText(line, cardX + 32, startY + idx * (template === 'story' ? 48 : 40))
      })

      c.fillStyle = 'rgba(255,255,255,0.48)'
      c.font = '600 14px -apple-system, BlinkMacSystemFont, Inter, sans-serif'
      c.fillText('trashee', cardX + 32, cardY + cardH - 26)
    }

    draw()
    const url = coverUrl(track, '400x400')
    if (url) {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => draw(img)
      img.src = url
    }
  }, [open, track, template, picked, lines])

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

  const toggleLine = (i: number): void => {
    setPicked((prev) => {
      if (prev.includes(i)) return prev.filter((x) => x !== i)
      if (prev.length >= 4) return [...prev.slice(1), i]
      return [...prev, i]
    })
  }

  return (
    <AnimatePresence>
      {open && track && (
        <motion.div
          className="cmdk-backdrop"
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
            <div className="quote-head">
              <strong>Карточка со строчкой</strong>
              <div className="eq-presets">
                {(['glass', 'minimal', 'vinyl', 'story'] as Template[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`chip${template === t ? ' on' : ''}`}
                    onClick={() => setTemplate(t)}
                  >
                    {t === 'glass'
                      ? 'Стекло'
                      : t === 'minimal'
                        ? 'Минимал'
                        : t === 'vinyl'
                          ? 'Винил'
                          : 'Сторис'}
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
    </AnimatePresence>
  )
}

function wrapText(
  c: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fontSize: number
): string[] {
  c.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, Inter, sans-serif`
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
