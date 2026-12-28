import type { Track } from '../../../shared/types'
import { isTauri } from './tauri-bridge'

const isWindows = typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent)

/** Cover served through the main process (needed to read pixels for the dominant color). */
export function coverUrl(item: { coverUri?: string } | undefined, size = '400x400'): string | null {
  if (!item?.coverUri) return null
  const encoded = encodeURIComponent(item.coverUri)
  if (isTauri && isWindows) {
    return `http://trashee-media.localhost/cover/${encoded}?size=${size}`
  }
  return `trashee-media://cover/${encoded}?size=${size}`
}

/** Direct public cover URL, for the OS media session which cannot load custom schemes. */
export function publicCoverUrl(track: Track, size = '400x400'): string | null {
  return track.coverUri ? `https://${track.coverUri.replace('%%', size)}` : null
}

export type Rgb = [number, number, number]

const colorCache = new Map<string, Rgb | null>()

/** Saturation-weighted average color of the cover, used to tint the interface. */
export async function dominantColor(url: string): Promise<Rgb | null> {
  if (colorCache.has(url)) return colorCache.get(url) ?? null

  const color = await new Promise<Rgb | null>((resolve) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      const size = 24
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return resolve(null)
      context.drawImage(image, 0, 0, size, size)
      const { data } = context.getImageData(0, 0, size, size)

      let r = 0
      let g = 0
      let b = 0
      let weight = 0
      for (let i = 0; i < data.length; i += 4) {
        const max = Math.max(data[i], data[i + 1], data[i + 2])
        const min = Math.min(data[i], data[i + 1], data[i + 2])
        if (max < 40 || min > 225) continue
        const w = (max - min) / 255 + 0.05
        r += data[i] * w
        g += data[i + 1] * w
        b += data[i + 2] * w
        weight += w
      }
      resolve(
        weight > 0 ? [Math.round(r / weight), Math.round(g / weight), Math.round(b / weight)] : null
      )
    }
    image.onerror = () => resolve(null)
    image.src = url
  })

  colorCache.set(url, color)
  if (colorCache.size > 250) {
    const oldest = colorCache.keys().next().value
    if (oldest !== undefined) colorCache.delete(oldest)
  }
  return color
}

const duotoneCache = new Map<string, [Rgb, Rgb] | null>()

/** Extracts two contrasting dominant colors from the cover for duotone gradients and accents. */
export async function dominantPair(url: string): Promise<[Rgb, Rgb] | null> {
  if (duotoneCache.has(url)) return duotoneCache.get(url) ?? null
  const pair = await new Promise<[Rgb, Rgb] | null>((resolve) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      const size = 24
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return resolve(null)
      ctx.drawImage(image, 0, 0, size, size)
      const { data } = ctx.getImageData(0, 0, size, size)
      const buckets: Rgb[] = []
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i]
        const g = data[i + 1]
        const b = data[i + 2]
        const max = Math.max(r, g, b)
        const min = Math.min(r, g, b)
        if (max < 42 || min > 225) continue
        if (max - min > 24) buckets.push([r, g, b])
      }
      if (buckets.length === 0) return resolve(null)
      const first = buckets[0]
      let best = first
      let bestDist = -1
      for (const c of buckets) {
        const d = Math.hypot(c[0] - first[0], c[1] - first[1], c[2] - first[2])
        if (d > bestDist) {
          bestDist = d
          best = c
        }
      }
      if (bestDist < 36) {
        best = [
          Math.min(255, first[0] + 50),
          Math.max(0, first[1] - 25),
          Math.min(255, first[2] + 65)
        ]
      }
      resolve([first, best])
    }
    image.onerror = () => resolve(null)
    image.src = url
  })
  duotoneCache.set(url, pair)
  if (duotoneCache.size > 150) {
    const oldest = duotoneCache.keys().next().value
    if (oldest !== undefined) duotoneCache.delete(oldest)
  }
  return pair
}

export function hexToRgb(hex: string): Rgb | null {
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ]
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function artistNames(track: Track): string {
  return track.artists.map((artist) => artist.name).join(', ')
}

/** "1 трек", "2 трека", "5 треков", "21 трек" */
export function trackWord(count: number): string {
  const lastTwo = count % 100
  const last = count % 10
  const word =
    lastTwo >= 11 && lastTwo <= 14
      ? 'треков'
      : last === 1
        ? 'трек'
        : last >= 2 && last <= 4
          ? 'трека'
          : 'треков'
  return `${count} ${word}`
}
