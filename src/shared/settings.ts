import type { Quality } from './types'
import type { SpeakerStrictness } from './voice'
import type { WhisperLanguage, WhisperTier } from './whisper'

export type MotionLevel = 'full' | 'reduced' | 'off'
export type VisualizerStyle = 'bars' | 'wave' | 'radial' | 'minimal'
export type GlassStyle = 'soft' | 'crystal' | 'solid'
export type AmbientTheme = 'stage' | 'vinyl' | 'cassette' | 'clock'
export type SidebarDock = 'left' | 'right' | 'top' | 'bottom'
export type SidebarNavId = 'player' | 'search' | 'library' | 'stats'
export type AccentMode = 'cover' | 'fixed' | 'duotone'
export type BgMode = 'ambient' | 'oled' | 'blur' | 'liquid' | 'custom'
export type UiRadius = 'sharp' | 'rounded' | 'pill'
export type UiFont = 'system' | 'inter' | 'mono' | 'serif'
export type ListDensity = 'compact' | 'normal' | 'comfortable'
export type CoverAnim = 'static' | 'vinyl' | 'bass' | 'tilt'
export type LyricsSize = 'sm' | 'md' | 'lg'
export type LyricsAlign = 'left' | 'center'
export type LyricsStyle = 'karaoke' | 'glow' | 'blur'
export type PlayerActionId = 'like' | 'playlist' | 'dislike' | 'similar' | 'sleep' | 'devices'
export type UiSoundPack = 'glass' | 'vinyl' | 'cassette' | 'mech'
export type DoubleClickTrackAction = 'play' | 'queue' | 'like' | 'similar'
export type DoubleClickCoverAction = 'ambient' | 'toggle' | 'lyrics' | 'quote'
export type AppIconTheme = 'default' | 'oled' | 'gradient' | 'neon' | 'vinyl' | 'retro'
export type WeatherMode = 'auto' | 'off' | 'snow' | 'rain' | 'storm' | 'fog' | 'stars'
export type WeatherGeoConsent = 'pending' | 'granted' | 'denied'

export interface AudioDeviceProfile {
  label: string
  eqPreset: string
  eqGains: number[]
}

export const SIDEBAR_NAV_IDS: SidebarNavId[] = ['player', 'search', 'library', 'stats']
export const PLAYER_ACTION_IDS: PlayerActionId[] = [
  'like',
  'playlist',
  'dislike',
  'similar',
  'sleep',
  'devices'
]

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
  /** Advanced customization */
  accentMode: AccentMode
  fixedAccent: string
  bgMode: BgMode
  bgCustomUrl: string
  glassOpacity: number
  glassBlurPx: number
  uiRadius: UiRadius
  glassBorder: number
  uiFont: UiFont
  listDensity: ListDensity
  coverAnim: CoverAnim
  lyricsSize: LyricsSize
  lyricsAlign: LyricsAlign
  lyricsStyle: LyricsStyle
  lyricsOffsets: Record<string, number>
  playerHiddenActions: PlayerActionId[]
  uiSoundPack: UiSoundPack
  customStartupSound: string
  doubleClickTrackAction: DoubleClickTrackAction
  doubleClickCoverAction: DoubleClickCoverAction
  appIconTheme: AppIconTheme
  notchHoverDelayMs: number
  notchShowArt: boolean
  notchShowSpectrum: boolean
  notchShowTimer: boolean
  notchShowLike: boolean
  audioDeviceProfiles: Record<string, AudioDeviceProfile>
  /** Weather atmosphere overlay (defaults to 'auto' — live weather when geo consent is granted). */
  weatherMode: WeatherMode
  /** Whether the user allowed geolocation lookup for live weather. */
  weatherGeoConsent: WeatherGeoConsent
  /** Optional manual city override for Open-Meteo geocoding. */
  weatherCity: string
  /** Festive New Year theme: warm gold/ruby garland and gentle winter snowfall. */
  newYearTheme: boolean
  /** Play Yandex backgroundVideoUri behind Ambient when available and motion is enabled. */
  videoCovers: boolean
  /** Subtle time-of-day backdrop tint (morning/day/sunset/night). */
  autoDayNight: boolean
  /** Volume normalization preference. */
  normalizeVolume: boolean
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
  whisperAuto: false,
  accentMode: 'cover',
  fixedAccent: '#c084fc',
  bgMode: 'ambient',
  bgCustomUrl: '',
  glassOpacity: 0.72,
  glassBlurPx: 24,
  uiRadius: 'rounded',
  glassBorder: 1,
  uiFont: 'system',
  listDensity: 'normal',
  coverAnim: 'tilt',
  lyricsSize: 'md',
  lyricsAlign: 'left',
  lyricsStyle: 'karaoke',
  lyricsOffsets: {},
  playerHiddenActions: [],
  uiSoundPack: 'glass',
  customStartupSound: '',
  doubleClickTrackAction: 'play',
  doubleClickCoverAction: 'ambient',
  appIconTheme: 'default',
  notchHoverDelayMs: 120,
  notchShowArt: true,
  notchShowSpectrum: true,
  notchShowTimer: false,
  notchShowLike: true,
  audioDeviceProfiles: {},
  weatherMode: 'auto',
  weatherGeoConsent: 'pending',
  weatherCity: '',
  newYearTheme: false,
  videoCovers: true,
  autoDayNight: false,
  normalizeVolume: false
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
const ACCENT_MODES: AccentMode[] = ['cover', 'fixed', 'duotone']
const BG_MODES: BgMode[] = ['ambient', 'oled', 'blur', 'liquid', 'custom']
const UI_RADII: UiRadius[] = ['sharp', 'rounded', 'pill']
const UI_FONTS: UiFont[] = ['system', 'inter', 'mono', 'serif']
const LIST_DENSITIES: ListDensity[] = ['compact', 'normal', 'comfortable']
const COVER_ANIMS: CoverAnim[] = ['static', 'vinyl', 'bass', 'tilt']
const LYRICS_SIZES: LyricsSize[] = ['sm', 'md', 'lg']
const LYRICS_ALIGNS: LyricsAlign[] = ['left', 'center']
const LYRICS_STYLES: LyricsStyle[] = ['karaoke', 'glow', 'blur']
const UI_SOUND_PACKS: UiSoundPack[] = ['glass', 'vinyl', 'cassette', 'mech']
const DBL_TRACK_ACTIONS: DoubleClickTrackAction[] = ['play', 'queue', 'like', 'similar']
const DBL_COVER_ACTIONS: DoubleClickCoverAction[] = ['ambient', 'toggle', 'lyrics', 'quote']
const ICON_THEMES: AppIconTheme[] = ['default', 'oled', 'gradient', 'neon', 'vinyl', 'retro']
const WEATHER_MODES: WeatherMode[] = ['auto', 'off', 'snow', 'rain', 'storm', 'fog', 'stars']
const WEATHER_CONSENTS: WeatherGeoConsent[] = ['pending', 'granted', 'denied']
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const pickEnum = <T extends string>(list: T[], val: unknown, fallback: T): T =>
  list.includes(val as T) ? (val as T) : fallback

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
    whisperAuto: bool('whisperAuto', DEFAULT_SETTINGS.whisperAuto),
    accentMode: pickEnum(ACCENT_MODES, input.accentMode, DEFAULT_SETTINGS.accentMode),
    fixedAccent:
      typeof input.fixedAccent === 'string' && HEX_COLOR.test(input.fixedAccent.trim())
        ? input.fixedAccent.trim().toLowerCase()
        : DEFAULT_SETTINGS.fixedAccent,
    bgMode: pickEnum(BG_MODES, input.bgMode, DEFAULT_SETTINGS.bgMode),
    bgCustomUrl:
      typeof input.bgCustomUrl === 'string' && input.bgCustomUrl.length <= 2_500_000
        ? input.bgCustomUrl
        : DEFAULT_SETTINGS.bgCustomUrl,
    glassOpacity:
      typeof input.glassOpacity === 'number' && Number.isFinite(input.glassOpacity)
        ? clamp(Math.round(input.glassOpacity * 100) / 100, 0.2, 1)
        : DEFAULT_SETTINGS.glassOpacity,
    glassBlurPx:
      typeof input.glassBlurPx === 'number' && Number.isFinite(input.glassBlurPx)
        ? clamp(Math.round(input.glassBlurPx), 0, 40)
        : DEFAULT_SETTINGS.glassBlurPx,
    uiRadius: pickEnum(UI_RADII, input.uiRadius, DEFAULT_SETTINGS.uiRadius),
    glassBorder:
      typeof input.glassBorder === 'number' && Number.isFinite(input.glassBorder)
        ? clamp(Math.round(input.glassBorder * 10) / 10, 0, 2)
        : DEFAULT_SETTINGS.glassBorder,
    uiFont: pickEnum(UI_FONTS, input.uiFont, DEFAULT_SETTINGS.uiFont),
    listDensity: pickEnum(LIST_DENSITIES, input.listDensity, DEFAULT_SETTINGS.listDensity),
    coverAnim: pickEnum(COVER_ANIMS, input.coverAnim, DEFAULT_SETTINGS.coverAnim),
    lyricsSize: pickEnum(LYRICS_SIZES, input.lyricsSize, DEFAULT_SETTINGS.lyricsSize),
    lyricsAlign: pickEnum(LYRICS_ALIGNS, input.lyricsAlign, DEFAULT_SETTINGS.lyricsAlign),
    lyricsStyle: pickEnum(LYRICS_STYLES, input.lyricsStyle, DEFAULT_SETTINGS.lyricsStyle),
    lyricsOffsets: (() => {
      const out: Record<string, number> = {}
      if (input.lyricsOffsets && typeof input.lyricsOffsets === 'object') {
        const entries = Object.entries(input.lyricsOffsets as Record<string, unknown>).slice(-200)
        for (const [k, v] of entries) {
          if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) > 0.001) {
            out[k] = clamp(Math.round(v * 10) / 10, -10, 10)
          }
        }
      }
      return out
    })(),
    playerHiddenActions: Array.isArray(input.playerHiddenActions)
      ? [
          ...new Set(
            input.playerHiddenActions.filter((x): x is PlayerActionId =>
              PLAYER_ACTION_IDS.includes(x as PlayerActionId)
            )
          )
        ]
      : DEFAULT_SETTINGS.playerHiddenActions,
    uiSoundPack: pickEnum(UI_SOUND_PACKS, input.uiSoundPack, DEFAULT_SETTINGS.uiSoundPack),
    customStartupSound:
      typeof input.customStartupSound === 'string' && input.customStartupSound.length <= 2_500_000
        ? input.customStartupSound
        : DEFAULT_SETTINGS.customStartupSound,
    doubleClickTrackAction: pickEnum(
      DBL_TRACK_ACTIONS,
      input.doubleClickTrackAction,
      DEFAULT_SETTINGS.doubleClickTrackAction
    ),
    doubleClickCoverAction: pickEnum(
      DBL_COVER_ACTIONS,
      input.doubleClickCoverAction,
      DEFAULT_SETTINGS.doubleClickCoverAction
    ),
    appIconTheme: pickEnum(ICON_THEMES, input.appIconTheme, DEFAULT_SETTINGS.appIconTheme),
    notchHoverDelayMs:
      typeof input.notchHoverDelayMs === 'number' && Number.isFinite(input.notchHoverDelayMs)
        ? clamp(Math.round(input.notchHoverDelayMs), 0, 800)
        : DEFAULT_SETTINGS.notchHoverDelayMs,
    notchShowArt: bool('notchShowArt', DEFAULT_SETTINGS.notchShowArt),
    notchShowSpectrum: bool('notchShowSpectrum', DEFAULT_SETTINGS.notchShowSpectrum),
    notchShowTimer: bool('notchShowTimer', DEFAULT_SETTINGS.notchShowTimer),
    notchShowLike: bool('notchShowLike', DEFAULT_SETTINGS.notchShowLike),
    audioDeviceProfiles: (() => {
      const out: Record<string, AudioDeviceProfile> = {}
      if (input.audioDeviceProfiles && typeof input.audioDeviceProfiles === 'object') {
        for (const [key, val] of Object.entries(
          input.audioDeviceProfiles as Record<string, unknown>
        ).slice(0, 20)) {
          if (!val || typeof val !== 'object') continue
          const obj = val as Record<string, unknown>
          const rawGains = Array.isArray(obj.eqGains) ? obj.eqGains : []
          if (
            rawGains.length === EQ_BANDS.length &&
            rawGains.every((n) => typeof n === 'number' && Number.isFinite(n))
          ) {
            out[key] = {
              label: typeof obj.label === 'string' ? obj.label.slice(0, 48) : key,
              eqPreset: typeof obj.eqPreset === 'string' ? obj.eqPreset : 'custom',
              eqGains: (rawGains as number[]).map((g) => clamp(g, -EQ_LIMIT_DB, EQ_LIMIT_DB))
            }
          }
        }
      }
      return out
    })(),
    weatherMode: pickEnum(WEATHER_MODES, input.weatherMode, DEFAULT_SETTINGS.weatherMode),
    weatherGeoConsent: pickEnum(
      WEATHER_CONSENTS,
      input.weatherGeoConsent,
      DEFAULT_SETTINGS.weatherGeoConsent
    ),
    weatherCity:
      typeof input.weatherCity === 'string' ? input.weatherCity.trim().slice(0, 100) : '',
    newYearTheme: bool('newYearTheme', DEFAULT_SETTINGS.newYearTheme),
    videoCovers: bool('videoCovers', DEFAULT_SETTINGS.videoCovers),
    autoDayNight: bool('autoDayNight', DEFAULT_SETTINGS.autoDayNight),
    normalizeVolume: bool('normalizeVolume', DEFAULT_SETTINGS.normalizeVolume)
  }
}
