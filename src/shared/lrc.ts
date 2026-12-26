import type { LyricLine, Lyrics } from './types'

/** A stamp marks the start of a line, so whoever shows the current line leads it by this much. */
export const LYRIC_LEAD_SECONDS = 0.25

const TIMESTAMP = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
const OFFSET = /^\[offset:\s*([+-]?\d+)\s*\]/i

/**
 * Parses LRC: "[mm:ss.xx] line", several stamps per line for a repeated chorus, and the optional [offset:ms] tag.
 * Metadata tags ([ar:...], [ti:...]) and lines without a stamp are ignored. Lines come back sorted by time.
 */
export function parseLrc(source: string): LyricLine[] {
  const lines: LyricLine[] = []
  let offsetMs = 0

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue

    const offset = OFFSET.exec(line)
    if (offset) {
      offsetMs = Number(offset[1])
      continue
    }

    const stamps = [...line.matchAll(TIMESTAMP)]
    if (stamps.length === 0) continue
    const text = line.replace(TIMESTAMP, '').trim()
    for (const stamp of stamps) {
      const fraction = stamp[3] ? Number(`0.${stamp[3]}`) : 0
      lines.push({ time: Number(stamp[1]) * 60 + Number(stamp[2]) + fraction, text })
    }
  }

  // In LRC a positive offset makes the lyrics appear earlier.
  return lines
    .map((line) => ({ ...line, time: Math.max(0, line.time - offsetMs / 1000) }))
    .sort((a, b) => a.time - b.time)
}

/** Index of the line being sung at `position` seconds: the last one that has started, or -1 before the first. */
export function activeLine(lines: LyricLine[], position: number): number {
  let low = 0
  let high = lines.length - 1
  let found = -1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (lines[middle].time <= position) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found
}

/**
 * The one line the card shows under the controls: the line being sung when the lyrics are synced,
 * a short note when they are not or there are none, and nothing until they are known (or before the first line).
 */
export function miniLine(lyrics: Lyrics | null | undefined, position: number): string {
  if (!lyrics) return ''
  if (lyrics.synced) {
    const active = activeLine(lyrics.synced, position + LYRIC_LEAD_SECONDS)
    return active < 0 ? '' : lyrics.synced[active].text || '♪'
  }
  if (lyrics.text) return 'Текст без синхронизации'
  return lyrics.instrumental ? 'Инструментальный трек' : 'Для этого трека текста нет'
}

export interface KaraokeWordState {
  text: string
  /** 0 = unsung, 0..1 = singing now, 1 = sung. */
  progress: number
}

/**
 * Computes per-word karaoke fill progress for a lyric line at `position` seconds.
 * Uses exact Whisper word timestamps when present, and falls back to character-weighted
 * interpolation between `line.time` and `nextLineTime` for regular LRC lines.
 */
export function karaokeWords(
  line: LyricLine,
  nextLineTime: number | undefined,
  position: number
): KaraokeWordState[] {
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
  if (line.words && line.words.length > 0) {
    return line.words.map((w) => {
      const span = Math.max(0.06, w.end - w.time)
      return {
        text: w.text,
        progress: clamp01((position - w.time) / span)
      }
    })
  }

  const parts = line.text.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return []
  const rawDur =
    nextLineTime !== undefined && nextLineTime > line.time
      ? nextLineTime - line.time
      : Math.max(2.2, parts.length * 0.45)
  // Avoid stretching a short line over a long instrumental break.
  const estDur = Math.min(rawDur, Math.max(2.4, parts.length * 0.8))
  const totalWeight = parts.reduce((acc, p) => acc + Math.max(2, p.length), 0)
  let cursor = line.time
  return parts.map((text) => {
    const share = (Math.max(2, text.length) / totalWeight) * estDur
    const progress = clamp01((position - cursor) / Math.max(0.08, share))
    cursor += share
    return { text, progress }
  })
}
