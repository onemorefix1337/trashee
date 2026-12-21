import { useSyncExternalStore } from 'react'
import { DEFAULT_SETTINGS, sanitizeSettings, type Settings } from '../../../shared/settings'

const KEY = 'trashee.settings'

function load(): Settings {
  try {
    return sanitizeSettings(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return DEFAULT_SETTINGS
  }
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

let settings = load()
const listeners = new Set<() => void>()

function applyExternalSettings(raw: unknown): void {
  const next = sanitizeSettings(raw)
  if (JSON.stringify(next) === JSON.stringify(settings)) return
  settings = next
  listeners.forEach((listener) => listener())
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === KEY && ev.newValue) {
      try {
        applyExternalSettings(JSON.parse(ev.newValue))
      } catch {
        /* ignore corrupt storage payload */
      }
    }
  })

  if (isTauri) {
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<Settings>('settings:changed', (ev) => {
          applyExternalSettings(ev.payload)
        })
      )
      .catch(() => {})
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useSettings<T>(select: (settings: Settings) => T): T {
  return useSyncExternalStore(subscribe, () => select(settings))
}

/** For code that is not a component: told whenever a setting changes. */
export function subscribeSettings(listener: () => void): () => void {
  return subscribe(listener)
}

export function getSettings(): Settings {
  return settings
}

export function reloadSettings(): void {
  applyExternalSettings(load())
}

export function updateSettings(patch: Partial<Settings>): void {
  settings = sanitizeSettings({ ...settings, ...patch })
  listeners.forEach((listener) => listener())
  try {
    localStorage.setItem(KEY, JSON.stringify(settings))
  } catch {
    /* settings just will not survive a restart */
  }
  if (isTauri) {
    void import('@tauri-apps/api/event')
      .then(({ emit }) => emit('settings:changed', settings))
      .catch(() => {})
  }
}
