import type { Lyrics, Track } from '../../../shared/types'

const cache = new Map<string, Lyrics>()
const pending = new Map<string, Promise<Lyrics>>()
const listeners = new Set<(id: string) => void>()

const notify = (id: string): void => {
  for (const listener of listeners) listener(id)
}

/** Subscribe to live lyrics cache updates (for example when Whisper finishes a track or streams lines). */
export function subscribeLyrics(listener: (id: string) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Lyrics that were already fetched in this session. */
export const cachedLyrics = (id: string): Lyrics | undefined => cache.get(id)

/** Replace cached lyrics for a track and notify active panels. */
export function setCachedLyrics(id: string, lyrics: Lyrics): void {
  cache.set(id, lyrics)
  if (cache.size > 100) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  notify(id)
}

/** Drop cached lyrics (all or single track). */
export function clearCachedLyrics(id?: string): void {
  if (id) {
    cache.delete(id)
    notify(id)
  } else {
    cache.clear()
    notify('*')
  }
}

/** Lyrics of a track, from the cache or from the main process; everyone asking at once shares one fetch. */
export function loadLyrics(track: Track): Promise<Lyrics> {
  const known = cache.get(track.id)
  if (known) return Promise.resolve(known)
  const running = pending.get(track.id)
  if (running) return running
  const job = window.api
    .lyrics({
      id: track.id,
      title: track.title,
      artists: track.artists.map((artist) => artist.name),
      album: track.albums[0]?.title,
      durationSec: track.durationMs / 1000
    })
    .then((lyrics) => {
      setCachedLyrics(track.id, lyrics)
      return lyrics
    })
    .finally(() => pending.delete(track.id))
  pending.set(track.id, job)
  return job
}
