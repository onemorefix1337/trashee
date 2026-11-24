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
   * Searches YouTube Music for the original/explicit track audio stream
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
        codec: 'mp4',
        bitrate: 128,
        videoId: cached.videoId,
        isUncensored: cached.isUncensored
      }
    }

    try {
      let videoId = cached?.videoId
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
