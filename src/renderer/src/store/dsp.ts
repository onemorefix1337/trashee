import { useSyncExternalStore } from 'react'
import { DEFAULT_DSP, sanitizeDsp, type DspSettings } from '../../../shared/dsp'
import { isTauri, rustDsp } from '../lib/tauri-bridge'

const STORAGE_KEY = 'trashee.dsp'
const listeners = new Set<() => void>()

function loadLocal(): DspSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return sanitizeDsp(JSON.parse(raw))
  } catch {
    /* ignore */
  }
  return DEFAULT_DSP
}

let state: DspSettings = loadLocal()

function notify(): void {
  listeners.forEach((l) => l())
}

if (isTauri) {
  void rustDsp
    .get()
    .then((remote) => {
      state = sanitizeDsp(remote)
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        /* ignore */
      }
      notify()
    })
    .catch(() => {})
}

export function getDsp(): DspSettings {
  return state
}

export function updateDsp(patch: Partial<DspSettings>): void {
  state = sanitizeDsp({ ...state, ...patch })
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    /* ignore */
  }
  if (isTauri) {
    void rustDsp.set(state).catch(() => {})
  }
  notify()
}

export function replaceDsp(next: DspSettings): void {
  state = sanitizeDsp(next)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    /* ignore */
  }
  if (isTauri) {
    void rustDsp.set(state).catch(() => {})
  }
  notify()
}

export function useDsp<T>(select: (s: DspSettings) => T): T {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => select(state)
  )
}
