import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Ytdl } from '@distube/ytdl-core'
import { setGlobalDispatcher, ProxyAgent } from 'undici'

export interface FallbackAudioStream {
  url: string
  codec: string
  bitrate: number
  durationMs?: number
  videoId: string
  isUncensored: boolean
}

interface StoredMapping {
  videoId: string
  url?: string
  expiresAt?: number
  artist: string
  title: string
  isUncensored: boolean
}

/** Pre-populated list of tracks known to be muted or censored by RKN/distributors in Yandex Music */
const KNOWN_CENSORED_PATTERNS = [
  { artist: /хаски/i, title: /(панелька|пуля-дура|иуда|черным-черно)/i },
  {
    artist: /oxxxymiron|оксимирон/i,
    title: /(последний звонок|город под подошвой|красота и уродство|онтология|мы все умрем)/i
  },
  { artist: /лсп/i, title: /(монетка|безумие|номера|тело)/i },
  { artist: /noize mc/i, title: /(чайлдфри|все как у людей|кооператив лебединое озеро|выдыхай)/i },
  { artist: /порнофильмы/i, title: /.*/i },
  { artist: /кишлак|апфс/i, title: /.*/i },
  { artist: /три дня дождя/i, title: /(демоны|где ты|отпусти)/i },
  { artist: /платина/i, title: /.*/i },
  { artist: /моргенштерн|morgenshtern/i, title: /.*/i },
  { artist: /face/i, title: /.*/i }
]

function cleanTrackString(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function matchesTrack(
  candArtist: string,
  candTitle: string,
  targetArtist: string,
  targetTitle: string
): boolean {
  const cA = cleanTrackString(candArtist)
  const cT = cleanTrackString(candTitle)
  const tA = cleanTrackString(targetArtist)
  const tT = cleanTrackString(targetTitle)

  const titleMatch = cT.includes(tT) || tT.includes(cT)
  const artistMatch = cA.includes(tA) || tA.includes(cA)
  return titleMatch && (artistMatch || cA.length === 0)
}

function parseDurationStr(str?: string): number | undefined {
  if (!str) return undefined
  const parts = str.split(':').map(Number)
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000
  return undefined
}

export class AudioFallbackManager {
  private ytdl = new Ytdl()
  private cachePath: string
  private mappings: Record<string, StoredMapping> = {}
  private alwaysPreferUncensored = false
  private activeProxyUrl: string | null = null

  constructor(customPath?: string) {
    if (customPath) {
      this.cachePath = customPath
    } else {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { app } = require('electron')
        this.cachePath = join(app.getPath('userData'), 'uncensored_map.json')
      } catch {
        this.cachePath = join(process.cwd(), 'uncensored_map.json')
      }
    }
    this.load()
  }

  setProxy(proxyUrl: string | null): void {
    this.activeProxyUrl = proxyUrl
    if (proxyUrl) {
      try {
        const dispatcher = new ProxyAgent(proxyUrl)
        setGlobalDispatcher(dispatcher)
        this.ytdl = new Ytdl({
          fetch: (input, init) => fetch(input, { ...init, dispatcher })
        })
      } catch (err) {
        console.error('[AudioFallback] Failed to set proxy dispatcher:', err)
      }
    } else {
      this.ytdl = new Ytdl()
    }
  }

  getProxy(): string | null {
    return this.activeProxyUrl
  }

  private load(): void {
    try {
      if (existsSync(this.cachePath)) {
        this.mappings = JSON.parse(readFileSync(this.cachePath, 'utf-8'))
        // Evict slow or dead googlevideo links so they re-resolve to fast direct MP3 streams
        for (const [id, m] of Object.entries(this.mappings)) {
          if (m.url && m.url.includes('googlevideo.com')) {
            delete this.mappings[id]
          }
        }
      }
    } catch {
      this.mappings = {}
    }
  }

  private save(): void {
    try {
      writeFileSync(this.cachePath, JSON.stringify(this.mappings, null, 2), 'utf-8')
    } catch {
      // Ignore write errors in development or read-only directories
    }
  }

  setAlwaysPreferUncensored(enabled: boolean): void {
    this.alwaysPreferUncensored = enabled
  }

  getAlwaysPreferUncensored(): boolean {
    return this.alwaysPreferUncensored
  }

  isUncensoredTrack(trackId: string): boolean {
    return !!this.mappings[trackId]?.isUncensored
  }

  isLikelyCensored(artist: string, title: string): boolean {
    if (this.alwaysPreferUncensored) return true
    return KNOWN_CENSORED_PATTERNS.some((p) => p.artist.test(artist) && p.title.test(title))
  }

  /**
   * Fast direct MP3 resolver from high-speed aggregators (320kbps, direct Russian CDN, no TSPU degradation)
   */
  private async searchDirectAudio(
    artist: string,
    title: string,
    targetDurationMs?: number
  ): Promise<{ url: string; durationMs?: number } | null> {
    try {
      const q = encodeURIComponent(`${artist} ${title}`)
      const res = await fetch(`https://rus.hitmotop.com/search?q=${q}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        signal: AbortSignal.timeout(5000)
      })
      if (!res.ok) return null
      const html = await res.text()
      const items = html.split('<li class="tracks__item')
      for (let i = 1; i < items.length; i++) {
        const item = items[i]
        const metaMatch = item.match(/data-musmeta='([^']+)'/)
        if (!metaMatch) continue
        try {
          const meta = JSON.parse(metaMatch[1])
          if (!meta.url) continue

          const durMatch = item.match(/<div class="track__fulltime">([0-9:]+)<\/div>/)
          const durMs = durMatch ? parseDurationStr(durMatch[1]) : undefined

          if (!matchesTrack(meta.artist, meta.title, artist, title)) continue

          if (targetDurationMs && durMs && Math.abs(durMs - targetDurationMs) > 15000) {
            continue
          }

          let fullUrl = meta.url
          if (fullUrl.startsWith('/')) fullUrl = `https://rus.hitmotop.com${fullUrl}`
          return {
            url: fullUrl,
            durationMs: durMs
          }
        } catch {
          // Continue to next item
        }
      }
    } catch (err) {
      console.warn('[AudioFallback] Direct audio search failed, will try alternative:', err)
    }
    return null
  }

  /**
   * Searches for original/uncensored/unblocked track audio stream.
   * Priority: Direct 320kbps MP3 CDN -> YouTube Music / Ytdl.
   */
  async resolveFallback(
    trackId: string,
    artist: string,
    title: string,
    targetDurationMs?: number,
    forceUncensored = false
  ): Promise<FallbackAudioStream | null> {
    const cached = this.mappings[trackId]
    if (cached?.url && cached.expiresAt && cached.expiresAt > Date.now()) {
      return {
        url: cached.url,
        codec: cached.url.endsWith('.mp3') || cached.videoId.startsWith('direct_') ? 'mp3' : 'mp4',
        bitrate: 320,
        videoId: cached.videoId,
        isUncensored: cached.isUncensored
      }
    }

    // 1. Try high-speed direct MP3 CDN first (instant download, 320kbps, unaffected by YouTube TSPU blocks)
    try {
      const direct = await this.searchDirectAudio(artist, title, targetDurationMs)
      if (direct?.url) {
        const expiresAt = Date.now() + 24 * 60 * 60 * 1000
        this.mappings[trackId] = {
          videoId: `direct_${trackId}`,
          url: direct.url,
          expiresAt,
          artist,
          title,
          isUncensored: forceUncensored || this.isLikelyCensored(artist, title)
        }
        this.save()

        return {
          url: direct.url,
          codec: 'mp3',
          bitrate: 320,
          durationMs: direct.durationMs,
          videoId: `direct_${trackId}`,
          isUncensored: this.mappings[trackId].isUncensored
        }
      }
    } catch (err) {
      console.warn('[AudioFallback] Fast direct MP3 fallback failed, falling back to YouTube:', err)
    }

    try {
      let videoId =
        cached?.videoId && !cached.videoId.startsWith('direct_') ? cached.videoId : undefined
      if (!videoId) {
        // Query YouTube Music for the exact explicit track
        const queries = [
          `${artist} ${title} explicit original audio`,
          `${artist} ${title} audio`,
          `${artist} - ${title}`
        ]

        for (const query of queries) {
          try {
            const res = await fetch('https://music.youtube.com/youtubei/v1/search', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20240101.01.00' } },
                query
              }),
              signal: AbortSignal.timeout(6000)
            })

            if (!res.ok) continue
            const data = await res.json()
            const text = JSON.stringify(data)
            const match = text.match(/"videoId":"([^"]+)"/)
            if (match && match[1]) {
              videoId = match[1]
              break
            }
          } catch {
            // Try next query
          }
        }
      }

      if (!videoId) return null

      // Get direct audio stream URL via ytdl
      const info = await this.ytdl.getInfo(videoId)
      const formats = info.formats.filter(
        (f) => f.mimeType && f.mimeType.includes('audio') && f.url
      )
      // Pick best audio bitrate
      formats.sort((a, b) => (b.audioBitrate ?? 0) - (a.audioBitrate ?? 0))
      const chosen = formats[0]
      if (!chosen?.url) return null

      const codec = chosen.mimeType?.includes('opus')
        ? 'opus'
        : chosen.mimeType?.includes('mp4')
          ? 'aac'
          : 'mp3'
      const durationMs = Number(info.videoDetails.lengthSeconds) * 1000
      if (targetDurationMs && Math.abs(durationMs - targetDurationMs) > 15000) {
        console.warn(
          `[AudioFallback] Duration difference for ${artist} - ${title}: ${durationMs} vs ${targetDurationMs}`
        )
      }

      // Cache mapping for 5 hours (Google video playback URLs typically last 6 hours)
      const expiresAt = Date.now() + 5 * 60 * 60 * 1000
      this.mappings[trackId] = {
        videoId,
        url: chosen.url,
        expiresAt,
        artist,
        title,
        isUncensored: forceUncensored || this.isLikelyCensored(artist, title)
      }
      this.save()

      return {
        url: chosen.url,
        codec,
        bitrate: chosen.audioBitrate ?? 128,
        durationMs,
        videoId,
        isUncensored: this.mappings[trackId].isUncensored
      }
    } catch (err) {
      console.error('[AudioFallback] Failed to resolve stream for', artist, title, err)
      return null
    }
  }

  /**
   * Manually flags a track to be replaced with its original uncensored version
   */
  async markAsUncensored(trackId: string, artist: string, title: string): Promise<boolean> {
    delete this.mappings[trackId] // clear expired or standard stream
    const resolved = await this.resolveFallback(trackId, artist, title, undefined, true)
    return !!resolved
  }
}

export const fallbackManager = new AudioFallbackManager()
