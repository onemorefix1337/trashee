import { useSyncExternalStore } from 'react'
import {
  WHISPER_TIERS,
  type WhisperProgressEvent,
  type WhisperStatus,
  type WhisperTier
} from '../../../shared/whisper'
import type { Lyrics, Track } from '../../../shared/types'
import { clearCachedLyrics, setCachedLyrics } from '../lib/lyrics'
import { isTauri, rustWhisper } from '../lib/tauri-bridge'
import { getSettings } from './settings'
import { showToast } from './toast'

interface WhisperStoreState {
  status: WhisperStatus | null
  progress: WhisperProgressEvent | null
}

let state: WhisperStoreState = {
  status: null,
  progress: null
}

const listeners = new Set<() => void>()
let initialized = false

const emit = (): void => {
  for (const l of listeners) l()
}

const setState = (patch: Partial<WhisperStoreState>): void => {
  state = { ...state, ...patch }
  emit()
}

function tierLabel(tier: string): string {
  return WHISPER_TIERS.find((t) => t.id === tier)?.label ?? 'локально'
}

export function initWhisperStore(): void {
  if (initialized || !isTauri) return
  initialized = true
  void rustWhisper
    .status()
    .then((status) => setState({ status }))
    .catch(() => {})
  rustWhisper.onStatus((status) => setState({ status }))
  rustWhisper.onProgress((ev) => {
    setState({ progress: ev })
    if (ev.status === 'running' && ev.lines.length > 0) {
      setCachedLyrics(ev.trackId, {
        synced: ev.lines,
        text: null,
        source: { name: `Whisper · ${tierLabel(ev.tier)}` }
      })
    } else if (ev.status === 'done') {
      if (ev.lines.length > 0) {
        setCachedLyrics(ev.trackId, {
          synced: ev.lines,
          text: null,
          source: { name: `Whisper · ${tierLabel(ev.tier)}` }
        })
      }
      window.setTimeout(() => {
        if (state.progress?.trackId === ev.trackId && state.progress.status === 'done') {
          setState({ progress: null })
        }
      }, 1500)
    } else if (ev.status === 'cancelled' || ev.status === 'error') {
      if (ev.status === 'error' && ev.error) {
        showToast(ev.error)
      }
      window.setTimeout(() => {
        if (state.progress?.trackId === ev.trackId && state.progress.status === ev.status) {
          setState({ progress: null })
        }
      }, 2500)
    }
  })
}

export function useWhisper<T>(select: (s: WhisperStoreState) => T): T {
  if (!initialized) initWhisperStore()
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => select(state)
  )
}

export function getWhisperStatus(): WhisperStatus | null {
  return state.status
}

export async function refreshWhisperStatus(): Promise<WhisperStatus | null> {
  if (!isTauri) return null
  initWhisperStore()
  try {
    const status = await rustWhisper.status()
    setState({ status })
    return status
  } catch {
    return null
  }
}

export async function downloadWhisperModel(tier: WhisperTier): Promise<void> {
  if (!isTauri) return
  initWhisperStore()
  try {
    const status = await rustWhisper.downloadModel(tier)
    setState({ status })
    const m = status.models.find((item) => item.id === tier)
    if (m?.status === 'ready') {
      showToast(`Модель «${m.label}» готова`)
    } else if (m?.status === 'error' && m.error) {
      showToast(m.error)
    }
  } catch (e) {
    showToast(`Не удалось скачать модель: ${String(e)}`)
  }
}

export function cancelWhisperDownload(tier: WhisperTier): void {
  if (!isTauri) return
  void rustWhisper.cancelDownload(tier)
}

export async function removeWhisperModel(tier: WhisperTier): Promise<void> {
  if (!isTauri) return
  initWhisperStore()
  try {
    const status = await rustWhisper.removeModel(tier)
    setState({ status })
    showToast('Модель удалена')
  } catch (e) {
    showToast(`Ошибка удаления: ${String(e)}`)
  }
}

export async function transcribeWithWhisper(track: Track, force = true): Promise<Lyrics | null> {
  if (!isTauri) return null
  initWhisperStore()
  const settings = getSettings()
  const st = state.status ?? (await refreshWhisperStatus())
  if (!st?.cliAvailable) {
    showToast('Не найден whisper-cli (на macOS: brew install whisper-cpp)')
    return null
  }
  const model = st.models.find((m) => m.id === settings.whisperTier)
  if (model?.status !== 'ready') {
    showToast(`Сначала скачай модель «${tierLabel(settings.whisperTier)}» в Настройках`)
    return null
  }
  try {
    const lyrics = await rustWhisper.transcribe({
      trackId: track.id,
      tier: settings.whisperTier,
      language: settings.whisperLanguage,
      durationSec: (track.durationMs || 0) / 1000,
      force
    })
    setCachedLyrics(track.id, lyrics)
    return lyrics
  } catch (e) {
    const msg = String(e)
    if (!msg.includes('Отменено')) {
      showToast(msg)
    }
    return null
  }
}

export function cancelWhisperTranscription(): void {
  if (!isTauri) return
  void rustWhisper.cancel()
}

export async function clearWhisperCache(trackId?: string): Promise<void> {
  if (!isTauri) return
  await rustWhisper.clearCache(trackId)
  if (trackId) clearCachedLyrics(trackId)
  showToast('Кеш распознанных текстов очищен')
}
