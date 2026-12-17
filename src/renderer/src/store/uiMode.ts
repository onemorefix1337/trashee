import { useSyncExternalStore } from 'react'

export type UiMode = 'classic' | 'hud'

const KEY = 'trashee.uiMode'
export const HUD_REQUESTED_VIEW_KEY = 'trashee.hudRequestedView'

function loadMode(): UiMode {
  try {
    return localStorage.getItem(KEY) === 'hud' ? 'hud' : 'classic'
  } catch {
    return 'classic'
  }
}

let mode: UiMode = loadMode()
const listeners = new Set<() => void>()

export function useUiMode(): UiMode {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => mode
  )
}

export function setUiMode(next: UiMode): void {
  if (mode === next) return
  mode = next
  listeners.forEach((l) => l())
  try {
    localStorage.setItem(KEY, next)
  } catch {
    /* ignore storage errors */
  }
}

export function toggleUiMode(): void {
  setUiMode(mode === 'hud' ? 'classic' : 'hud')
}
