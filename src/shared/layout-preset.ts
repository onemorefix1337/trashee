import type { Settings } from './settings'

export const LAYOUT_CODE_PREFIX = 'trashee-ui1:'

export const LAYOUT_KEYS = [
  'sidebarDock',
  'sidebarDetached',
  'sidebarCollapsed',
  'sidebarOrder',
  'sidebarHidden',
  'accentMode',
  'fixedAccent',
  'bgMode',
  'glassStyle',
  'glassOpacity',
  'glassBlurPx',
  'uiRadius',
  'glassBorder',
  'uiFont',
  'listDensity',
  'coverAnim',
  'visualizer',
  'visualizerStyle',
  'ambientTheme',
  'lyricsSize',
  'lyricsAlign',
  'lyricsStyle',
  'playerHiddenActions',
  'uiSoundPack',
  'appIconTheme',
  'notchHoverDelayMs',
  'notchShowArt',
  'notchShowSpectrum',
  'notchShowTimer',
  'notchShowLike',
  'weatherMode',
  'newYearTheme'
] as const

export type LayoutPresetPatch = Partial<Pick<Settings, (typeof LAYOUT_KEYS)[number]>>

export interface LayoutPreset {
  id: string
  label: string
  description: string
  patch: LayoutPresetPatch
}

export const BUILTIN_LAYOUT_PRESETS: LayoutPreset[] = [
  {
    id: 'newyear',
    label: 'Новый год',
    description: 'Тёплая гирлянда, снегопад, хвойно-золотое настроение.',
    patch: {
      bgMode: 'ambient',
      accentMode: 'fixed',
      fixedAccent: '#f5b963',
      glassStyle: 'crystal',
      glassOpacity: 0.72,
      glassBlurPx: 26,
      glassBorder: 1,
      uiRadius: 'rounded',
      coverAnim: 'tilt',
      newYearTheme: true,
      weatherMode: 'snow'
    }
  },
  {
    id: 'minimal',
    label: 'Минимализм',
    description: 'OLED-фон, компактные строки, минимум кнопок и мягкое стекло.',
    patch: {
      bgMode: 'oled',
      glassStyle: 'solid',
      glassOpacity: 0.92,
      glassBlurPx: 12,
      glassBorder: 0.5,
      uiRadius: 'rounded',
      listDensity: 'compact',
      coverAnim: 'static',
      visualizer: false,
      lyricsAlign: 'center',
      lyricsStyle: 'karaoke',
      playerHiddenActions: ['dislike', 'sleep', 'devices'],
      sidebarCollapsed: true,
      sidebarDetached: true
    }
  },
  {
    id: 'studio',
    label: 'Студия',
    description: 'Моноширинный шрифт, острые углы, полный спектр и все контролы.',
    patch: {
      bgMode: 'ambient',
      uiFont: 'mono',
      uiRadius: 'sharp',
      glassStyle: 'crystal',
      glassOpacity: 0.68,
      glassBlurPx: 20,
      glassBorder: 1.2,
      listDensity: 'compact',
      coverAnim: 'bass',
      visualizer: true,
      visualizerStyle: 'bars',
      lyricsAlign: 'left',
      lyricsStyle: 'karaoke',
      playerHiddenActions: [],
      sidebarCollapsed: false,
      sidebarDetached: false
    }
  },
  {
    id: 'cinema',
    label: 'Кино',
    description: 'Размытая обложка, жидкий градиент, крупный караоке-текст по центру.',
    patch: {
      bgMode: 'blur',
      accentMode: 'duotone',
      glassStyle: 'soft',
      glassOpacity: 0.56,
      glassBlurPx: 32,
      glassBorder: 0.8,
      uiRadius: 'pill',
      listDensity: 'comfortable',
      coverAnim: 'tilt',
      visualizer: true,
      visualizerStyle: 'wave',
      lyricsSize: 'lg',
      lyricsAlign: 'center',
      lyricsStyle: 'blur',
      playerHiddenActions: ['devices'],
      sidebarCollapsed: true,
      sidebarDetached: true
    }
  },
  {
    id: 'onehand',
    label: 'Одной рукой',
    description: 'Парящая панель снизу, крупные строки и быстрые действия.',
    patch: {
      sidebarDock: 'bottom',
      sidebarDetached: true,
      sidebarCollapsed: false,
      listDensity: 'comfortable',
      uiRadius: 'pill',
      glassOpacity: 0.78,
      glassBlurPx: 24,
      coverAnim: 'vinyl',
      lyricsSize: 'md',
      lyricsAlign: 'center',
      lyricsStyle: 'glow',
      playerHiddenActions: ['sleep', 'devices']
    }
  }
]

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes(input: string): Uint8Array {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/')
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4))
  const bin = atob(b64 + pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function encodeLayoutCode(settings: Settings): string {
  const patch: Record<string, unknown> = {}
  for (const key of LAYOUT_KEYS) {
    patch[key] = settings[key]
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, l: patch }))
  return `${LAYOUT_CODE_PREFIX}${bytesToBase64Url(bytes)}`
}

export function decodeLayoutCode(raw: string): LayoutPresetPatch | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    let parsed: Record<string, unknown>
    if (trimmed.startsWith(LAYOUT_CODE_PREFIX)) {
      const b64 = trimmed.slice(LAYOUT_CODE_PREFIX.length).trim()
      parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(b64))) as Record<
        string,
        unknown
      >
    } else {
      parsed = JSON.parse(trimmed) as Record<string, unknown>
    }
    const obj =
      parsed && typeof parsed.l === 'object' && parsed.l !== null
        ? (parsed.l as Record<string, unknown>)
        : parsed
    if (!obj || typeof obj !== 'object') return null
    const patch: Record<string, unknown> = {}
    let count = 0
    for (const key of LAYOUT_KEYS) {
      if (key in obj) {
        patch[key] = obj[key]
        count += 1
      }
    }
    return count > 0 ? (patch as LayoutPresetPatch) : null
  } catch {
    return null
  }
}
