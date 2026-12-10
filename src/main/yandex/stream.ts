import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { YandexMusic } from './client'
import { decryptFrom } from './decrypt'
import {
  serveFile,
  type StreamSource,
  type TrackCache,
  type Cached as DiskCached
} from './cache.ts'
import type { FileInfo, Quality } from '../../shared/types'
import { fallbackManager } from '../audio/fallback'

const INFO_TTL_MS = 10 * 60 * 1000

const fallbackDir = (): string => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('electron')
    return join(app.getPath('userData'), 'cache', 'fallback')
  } catch {
    return join(process.cwd(), 'cache', 'fallback')
  }
}

const MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  'he-aac': 'audio/aac',
  flac: 'audio/flac',
  'aac-mp4': 'audio/mp4',
  'he-aac-mp4': 'audio/mp4',
  'flac-mp4': 'audio/mp4',
  opus: 'audio/webm',
  webm: 'audio/webm',
  mp4: 'audio/mp4'
}

interface Cached {
  info: FileInfo
  expires: number
}

export class TrackStreamer {
  private cache = new Map<string, Cached>()
  private files: TrackCache | null = null
  private inFlightFallback = new Map<string, Promise<DiskCached | null>>()
  quality: Quality = 'hq'
  private readonly fetchFn: typeof fetch

  constructor(
    private readonly getApi: () => YandexMusic | null,
    fetchFn?: typeof fetch
  ) {
    this.fetchFn = fetchFn ?? globalThis.fetch
  }

  private async getOrDownloadFallback(
    trackId: string,
    artist: string,
    title: string,
    targetDurationMs?: number,
    forceUncensored = false
  ): Promise<DiskCached | null> {
    const dir = fallbackDir()
    // 1. Check if already cached on disk
    const cachedCandidate = ['webm', 'm4a', 'mp3', 'opus', 'aac']
      .map((ext) => ({ ext, file: join(dir, `${trackId}.${ext}`) }))
      .find((c) => existsSync(c.file))

    if (cachedCandidate) {
      try {
        const size = statSync(cachedCandidate.file).size
        if (size > 10000) return { ...cachedCandidate, size, place: 'stream' }
      } catch {
        // Re-download if read fails
      }
    }

    // 2. Check if already in flight
    let downloadPromise = this.inFlightFallback.get(trackId)
    if (!downloadPromise) {
      downloadPromise = (async () => {
        const fallback = await fallbackManager.resolveFallback(
          trackId,
          artist,
          title,
          targetDurationMs,
          forceUncensored
        )
        if (!fallback?.url) return null

        mkdirSync(dir, { recursive: true })
        const ext = fallback.codec === 'opus' ? 'webm' : fallback.codec === 'aac' ? 'm4a' : 'mp3'
        const targetFile = join(dir, `${trackId}.${ext}`)
        const tmpFile = join(dir, `${trackId}.tmp`)

        const headers: Record<string, string> = {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
        if (fallback.url.includes('hitmotop')) {
          headers['Referer'] = 'https://rus.hitmotop.com/'
        }

        const res = await this.fetchFn(fallback.url, { headers })
        if (!res.ok && res.status !== 206) {
          throw new Error(`Fallback fetch failed: ${res.status}`)
        }
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length < 10000) {
          throw new Error(`Fallback file too small: ${buf.length}`)
        }
        writeFileSync(tmpFile, buf)
        renameSync(tmpFile, targetFile)
        return { file: targetFile, size: buf.length, ext, place: 'stream' as const }
      })()
      this.inFlightFallback.set(trackId, downloadPromise)
    }

    try {
      return await downloadPromise
    } finally {
      this.inFlightFallback.delete(trackId)
    }
  }

  /** Tracks found on disk are played from there instead of the network. */
  attachFiles(files: TrackCache): void {
    this.files = files
  }

  /** A fresh download link of a track in the given quality, for the disk cache. */
  async sourceFor(trackId: string, quality: string): Promise<StreamSource> {
    const api = this.getApi()
    if (!api) throw new Error('Не выполнен вход')
    let info: FileInfo
    try {
      info = await api.fileInfo(trackId, quality as Quality, 'raw')
    } catch {
      info = await api.fileInfo(trackId, quality as Quality, 'encraw')
    }
    return { url: info.url, codec: info.codec, transport: info.transport, key: info.key }
  }

  private async info(trackId: string): Promise<FileInfo> {
    const key = `${trackId}:${this.quality}`
    const hit = this.cache.get(key)
    if (hit && hit.expires > Date.now()) return hit.info

    const api = this.getApi()
    if (!api) throw new Error('Не выполнен вход')
    let info: FileInfo
    try {
      info = await api.fileInfo(trackId, this.quality, 'raw')
    } catch {
      info = await api.fileInfo(trackId, this.quality, 'encraw')
    }
    this.cache.set(key, { info, expires: Date.now() + INFO_TTL_MS })
    if (this.cache.size > 200) {
      const oldest = this.cache.keys().next().value
      if (oldest !== undefined) this.cache.delete(oldest)
    }
    return info
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const trackId = url.pathname.replace(/^\//, '')
    const artist = url.searchParams.get('artist') ?? ''
    const title = url.searchParams.get('title') ?? ''
    const targetDurationMs = Number(url.searchParams.get('durationMs')) || undefined

    const range = request.headers.get('range')
    const onDisk = this.files?.find(trackId, this.quality)
    if (onDisk) return serveFile(onDisk, range, request.signal)

    // Check if user requested or configured uncensored original version
    const isExplicitWanted =
      fallbackManager.isUncensoredTrack(trackId) ||
      (fallbackManager.getAlwaysPreferUncensored() &&
        fallbackManager.isLikelyCensored(artist, title))

    if (isExplicitWanted && artist && title) {
      try {
        const cached = await this.getOrDownloadFallback(
          trackId,
          artist,
          title,
          targetDurationMs,
          true
        )
        if (cached) return serveFile(cached, range, request.signal)
      } catch (err) {
        console.warn('[TrackStreamer] Uncensored fallback attempt failed, trying Yandex:', err)
      }
    }

    try {
      const info = await this.info(trackId)
      const upstream = await this.fetchFn(info.url, {
        headers: range ? { Range: range } : {},
        signal: request.signal
      })
      if (!upstream.ok && upstream.status !== 206) {
        this.cache.delete(`${trackId}:${this.quality}`)
        throw new Error(`Upstream returned ${upstream.status}`)
      }

      // The renderer reads the audio through Web Audio (visualizer, later the equalizer), which is silent for
      // media it may not inspect. With this privileged scheme Electron 44 lets it through even without the
      // header (checked in a headless test), so this is insurance in case that changes.
      const headers = new Headers({
        'Content-Type': MIME[info.codec] ?? 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges'
      })
      for (const name of ['content-length', 'content-range']) {
        const value = upstream.headers.get(name)
        if (value) headers.set(name, value)
      }

      let body: ReadableStream<Uint8Array> | null = upstream.body
      if (info.transport === 'encraw' && info.key && body) {
        const start = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0)
        body = body.pipeThrough(decryptFrom(info.key, start))
      }
      return new Response(body, { status: upstream.status, headers })
    } catch (error) {
      // Automatic RKN & geo-block fallback: if Yandex fails, attempt fallback
      if (artist && title) {
        try {
          const cached = await this.getOrDownloadFallback(
            trackId,
            artist,
            title,
            targetDurationMs,
            false
          )
          if (cached) return serveFile(cached, range, request.signal)
        } catch (fbErr) {
          console.error('[TrackStreamer] RKN Fallback failed:', fbErr)
        }
      }
      return new Response(String(error), { status: 502 })
    }
  }
}

/** Fetches a cover through the main process so the renderer can read its pixels (dominant color). */
export async function coverResponse(
  request: Request,
  saved?: (uri: string, size: string) => { file: string; type: string } | null,
  fetchFn?: typeof fetch
): Promise<Response> {
  const url = new URL(request.url)
  const uri = decodeURIComponent(url.pathname.replace(/^\//, ''))
  const size = url.searchParams.get('size') ?? '400x400'
  // Covers saved with an offline collection are used first, so they show up without a connection too.
  const local = saved?.(uri, size)
  if (local) {
    return new Response(readFileSync(local.file), {
      headers: {
        'Content-Type': local.type,
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'max-age=86400'
      }
    })
  }
  const fetcher = fetchFn ?? globalThis.fetch
  const upstream = await fetcher(`https://${uri.replace('%%', size)}`, { signal: request.signal })
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'image/jpeg',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'max-age=86400'
    }
  })
}
