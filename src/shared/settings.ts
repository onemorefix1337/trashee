import type { Quality } from './types'
import type { SpeakerStrictness } from './voice'
import type { WhisperLanguage, WhisperTier } from './whisper'

export type MotionLevel = 'full' | 'reduced' | 'off'
export type VisualizerStyle = 'bars' | 'wave' | 'radial' | 'minimal'
export type GlassStyle = 'soft' | 'crystal' | 'solid'
export type AmbientTheme = 'stage' | 'vinyl' | 'cassette' | 'clock'
export type SidebarDock = 'left' | 'right' | 'top' | 'bottom'
export type SidebarNavId = 'player' | 'search' | 'library' | 'stats'

export const SIDEBAR_NAV_IDS: SidebarNavId[] = ['player', 'search', 'library', 'stats']

export interface Settings {
  quality: Quality
  motion: MotionLevel
  visualizer: boolean
  /** Tint the interface with the colors of the cover. */
  dynamicColors: boolean
  sidebarCollapsed: boolean
  sidebarDock: SidebarDock
  sidebarDetached: boolean
  sidebarOrder: SidebarNavId[]
  sidebarHidden: SidebarNavId[]
  /** Closing the window hides it and keeps playing; null means the default of the platform. */
  closeToTray: boolean | null
  /** Show what is playing as the user's Discord status. */
  discord: boolean
  /** Listen to the microphone for spoken commands: "trashee, дальше". */
  voice: boolean
  /** 0..100: how quiet a voice still counts, and how unsure a word may be. */
  voiceSensitivity: number
  /** Only "trashee, …" counts, a bare "дальше" does not. */
  voiceRequireWake: boolean
  /** The system's own noise suppression on the microphone. */
  voiceNoiseSuppression: boolean
  /** Act only on commands said in the voice that was recorded (beta). */
  voiceSpeakerCheck: boolean
  voiceSpeakerStrictness: SpeakerStrictness
  /** Let the phone find this computer on the home network: handing over playback and remote control. */
  sync: boolean
  /** Download the next track in the queue while the current one is still playing. */
  prefetchNext: boolean
  speed: number
  eqPreset: string
  /** One gain in dB for each of EQ_BANDS. */
  eqGains: number[]
  visualizerStyle: VisualizerStyle
  glassStyle: GlassStyle
  ambientTheme: AmbientTheme
  keepAwakeAmbient: boolean
  uiSounds: boolean
  uiSoundsVolume: number
  quietAutostart: boolean
  soundscape: 'off' | 'pad' | 'rain' | 'vinyl' | 'cassette'
  cacheLimitMb: number
  waveMood: string
  waveDiversity: string
  waveLanguage: string
  /** Local Whisper transcription preset: weak / strong / very strong PC. */
  whisperTier: WhisperTier
  /** Whisper language hint ("auto" detects per track). */
  whisperLanguage: WhisperLanguage
  /** Automatically run local Whisper when online sources have no synced lyrics. */
  whisperAuto: boolean
}

export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
export const EQ_LIMIT_DB = 12
export const SPEEDS = [0.75, 1, 1.25, 1.5, 2]

export const EQ_PRESETS: { id: string; label: string; gains: number[] }[] = [
  { id: 'flat', label: 'Плоский', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'bass', label: 'Бас', gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { id: 'vocal', label: 'Вокал', gains: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1] },
  { id: 'treble', label: 'Высокие', gains: [0, 0, 0, 0, 0, 1, 3, 4, 5, 6] },
  { id: 'rock', label: 'Рок', gains: [4, 3, 2, -1, -2, -1, 2, 3, 4, 4] },
  { id: 'electronic', label: 'Электроника', gains: [5, 4, 1, 0, -2, 2, 1, 1, 4, 5] },
  { id: 'acoustic', label: 'Акустика', gains: [3, 3, 2, 1, 1, 1, 2, 2, 3, 2] }
]

export const DEFAULT_SETTINGS: Settings = {
  quality: 'hq',
  motion: 'full',
  visualizer: true,
  dynamicColors: true,
  sidebarCollapsed: false,
  sidebarDock: 'left',
  sidebarDetached: true,
  sidebarOrder: ['player', 'search', 'library', 'stats'],
  sidebarHidden: [],
  closeToTray: null,
  discord: false,
  voice: false,
  voiceSensitivity: 50,
  voiceRequireWake: false,
  voiceNoiseSuppression: true,
  voiceSpeakerCheck: false,
  voiceSpeakerStrictness: 'normal',
  sync: false,
  prefetchNext: true,
  speed: 1,
  eqPreset: 'flat',
  eqGains: EQ_PRESETS[0].gains,
  visualizerStyle: 'bars',
  glassStyle: 'crystal',
  ambientTheme: 'stage',
  keepAwakeAmbient: true,
  uiSounds: true,
  uiSoundsVolume: 0.55,
  quietAutostart: false,
  soundscape: 'off',
  cacheLimitMb: 2048,
  waveMood: 'all',
  waveDiversity: 'default',
  waveLanguage: 'any',
  whisperTier: 'balanced',
  whisperLanguage: 'auto',
  whisperAuto: false
}

/** Whether closing the window keeps the player in the tray: the user's choice, else on everywhere but Linux, where a tray icon is not guaranteed. */
export function closeToTrayOn(setting: boolean | null, platform: string): boolean {
  return setting ?? platform !== 'linux'
}

const QUALITIES: Quality[] = ['nq', 'hq', 'lossless']
const MOTIONS: MotionLevel[] = ['full', 'reduced', 'off']
const STRICTNESS: SpeakerStrictness[] = ['soft', 'normal', 'strict']
const VIS_STYLES: VisualizerStyle[] = ['bars', 'wave', 'radial', 'minimal']
const GLASS_STYLES: GlassStyle[] = ['soft', 'crystal', 'solid']
const AMBIENT_THEMES: AmbientTheme[] = ['stage', 'vinyl', 'cassette', 'clock']
const SIDEBAR_DOCKS: SidebarDock[] = ['left', 'right', 'top', 'bottom']
const SOUNDSCAPES = ['off', 'pad', 'rain', 'vinyl', 'cassette'] as const
const WHISPER_TIERS: WhisperTier[] = ['lite', 'balanced', 'ultra']
const WHISPER_LANGS: WhisperLanguage[] = ['auto', 'ru', 'en']

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/** Takes whatever was stored (possibly from an older version, possibly damaged) and returns valid settings. */
export function sanitizeSettings(raw: unknown): Settings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const bool = (key: keyof Settings, fallback: boolean): boolean =>
    typeof input[key] === 'boolean' ? (input[key] as boolean) : fallback

  const gains = Array.isArray(input.eqGains) ? input.eqGains : []
  const eqGains =
    gains.length === EQ_BANDS.length &&
    gains.every((gain) => typeof gain === 'number' && Number.isFinite(gain))
      ? (gains as number[]).map((gain) => clamp(gain, -EQ_LIMIT_DB, EQ_LIMIT_DB))
      : DEFAULT_SETTINGS.eqGains

  const speed = typeof input.speed === 'number' && Number.isFinite(input.speed) ? input.speed : 1

  return {
    quality: QUALITIES.includes(input.quality as Quality)
      ? (input.quality as Quality)
      : DEFAULT_SETTINGS.quality,
    motion: MOTIONS.includes(input.motion as MotionLevel)
      ? (input.motion as MotionLevel)
      : DEFAULT_SETTINGS.motion,
    visualizer: bool('visualizer', DEFAULT_SETTINGS.visualizer),
    dynamicColors: bool('dynamicColors', DEFAULT_SETTINGS.dynamicColors),
    sidebarCollapsed: bool('sidebarCollapsed', DEFAULT_SETTINGS.sidebarCollapsed),
    sidebarDock: SIDEBAR_DOCKS.includes(input.sidebarDock as SidebarDock)
      ? (input.sidebarDock as SidebarDock)
      : DEFAULT_SETTINGS.sidebarDock,
    sidebarDetached: bool('sidebarDetached', DEFAULT_SETTINGS.sidebarDetached),
    sidebarOrder: (() => {
      const seen = new Set<SidebarNavId>()
      const raw = Array.isArray(input.sidebarOrder) ? input.sidebarOrder : []
      for (const item of raw) {
        if (SIDEBAR_NAV_IDS.includes(item as SidebarNavId)) seen.add(item as SidebarNavId)
      }
      for (const id of SIDEBAR_NAV_IDS) seen.add(id)
      return [...seen]
    })(),
    sidebarHidden: (() => {
      const raw = Array.isArray(input.sidebarHidden) ? input.sidebarHidden : []
      const hidden = [
        ...new Set(
          raw.filter(
            (item): item is SidebarNavId =>
              SIDEBAR_NAV_IDS.includes(item as SidebarNavId) && item !== 'player'
          )
        )
      ]
      return hidden
    })(),
    closeToTray: typeof input.closeToTray === 'boolean' ? input.closeToTray : null,
    discord: bool('discord', DEFAULT_SETTINGS.discord),
    voice: bool('voice', DEFAULT_SETTINGS.voice),
    voiceSensitivity:
      typeof input.voiceSensitivity === 'number' && Number.isFinite(input.voiceSensitivity)
        ? clamp(Math.round(input.voiceSensitivity), 0, 100)
        : DEFAULT_SETTINGS.voiceSensitivity,
    voiceRequireWake: bool('voiceRequireWake', DEFAULT_SETTINGS.voiceRequireWake),
    voiceNoiseSuppression: bool('voiceNoiseSuppression', DEFAULT_SETTINGS.voiceNoiseSuppression),
    voiceSpeakerCheck: bool('voiceSpeakerCheck', DEFAULT_SETTINGS.voiceSpeakerCheck),
    voiceSpeakerStrictness: STRICTNESS.includes(input.voiceSpeakerStrictness as SpeakerStrictness)
      ? (input.voiceSpeakerStrictness as SpeakerStrictness)
      : DEFAULT_SETTINGS.voiceSpeakerStrictness,
    sync: bool('sync', DEFAULT_SETTINGS.sync),
    prefetchNext: bool('prefetchNext', DEFAULT_SETTINGS.prefetchNext),
    speed: clamp(speed, 0.5, 3),
    eqPreset: typeof input.eqPreset === 'string' ? input.eqPreset : DEFAULT_SETTINGS.eqPreset,
    eqGains,
    visualizerStyle: VIS_STYLES.includes(input.visualizerStyle as VisualizerStyle)
      ? (input.visualizerStyle as VisualizerStyle)
      : DEFAULT_SETTINGS.visualizerStyle,
    glassStyle: GLASS_STYLES.includes(input.glassStyle as GlassStyle)
      ? (input.glassStyle as GlassStyle)
      : DEFAULT_SETTINGS.glassStyle,
    ambientTheme: AMBIENT_THEMES.includes(input.ambientTheme as AmbientTheme)
      ? (input.ambientTheme as AmbientTheme)
      : DEFAULT_SETTINGS.ambientTheme,
    keepAwakeAmbient: bool('keepAwakeAmbient', DEFAULT_SETTINGS.keepAwakeAmbient),
    uiSounds: bool('uiSounds', DEFAULT_SETTINGS.uiSounds),
    uiSoundsVolume:
      typeof input.uiSoundsVolume === 'number' && Number.isFinite(input.uiSoundsVolume)
        ? clamp(input.uiSoundsVolume, 0, 1)
        : DEFAULT_SETTINGS.uiSoundsVolume,
    quietAutostart: bool('quietAutostart', DEFAULT_SETTINGS.quietAutostart),
    soundscape: SOUNDSCAPES.includes(input.soundscape as (typeof SOUNDSCAPES)[number])
      ? (input.soundscape as (typeof SOUNDSCAPES)[number])
      : DEFAULT_SETTINGS.soundscape,
    cacheLimitMb:
      typeof input.cacheLimitMb === 'number' && Number.isFinite(input.cacheLimitMb)
        ? clamp(Math.round(input.cacheLimitMb), 128, 16_384)
        : DEFAULT_SETTINGS.cacheLimitMb,
    waveMood: typeof input.waveMood === 'string' ? input.waveMood : DEFAULT_SETTINGS.waveMood,
    waveDiversity:
      typeof input.waveDiversity === 'string'
        ? input.waveDiversity
        : DEFAULT_SETTINGS.waveDiversity,
    waveLanguage:
      typeof input.waveLanguage === 'string' ? input.waveLanguage : DEFAULT_SETTINGS.waveLanguage,
    whisperTier: WHISPER_TIERS.includes(input.whisperTier as WhisperTier)
      ? (input.whisperTier as WhisperTier)
      : DEFAULT_SETTINGS.whisperTier,
    whisperLanguage: WHISPER_LANGS.includes(input.whisperLanguage as WhisperLanguage)
      ? (input.whisperLanguage as WhisperLanguage)
      : DEFAULT_SETTINGS.whisperLanguage,
    whisperAuto: bool('whisperAuto', DEFAULT_SETTINGS.whisperAuto)
  }
}
