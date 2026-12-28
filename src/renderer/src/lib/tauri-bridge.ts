import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Api, MiniApi } from '../../../shared/api'
import type {
  MiniCommand,
  MiniConfig,
  MiniLook,
  MiniTrack,
  NotchGeometry
} from '../../../shared/mini'
import type {
  Account,
  CacheInfo,
  Collection,
  CollectionRef,
  DeviceCode,
  Lyrics,
  LyricsQuery,
  OfflineState,
  Pin,
  PlaylistInfo,
  Quality,
  Restore,
  SearchResults,
  Track,
  WaveBatch,
  WaveEvent
} from '../../../shared/types'
import type { PresenceInfo } from '../../../shared/discord'
import type {
  DeviceRef,
  DeviceStatus,
  Handoff,
  NowPlaying,
  SyncCommand,
  SyncStatus
} from '../../../shared/sync'
import type { AppInfo, UpdateState } from '../../../shared/update'
import type {
  SpeakerProfile,
  VoiceConfig,
  VoiceEvent,
  VoiceModelKind,
  VoiceModels,
  VoiceModelState
} from '../../../shared/voice'
import type { DspSettings } from '../../../shared/dsp'
import type {
  WhisperLanguage,
  WhisperProgressEvent,
  WhisperStatus,
  WhisperTier
} from '../../../shared/whisper'

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export interface FallbackStatus {
  trackId: string
  phase: 'searching' | 'downloading' | 'done'
}

export interface RustAudioState {
  playing: boolean
  loading: boolean
  position: number
  duration: number
  volume: number
  speed: number
  trackId: string | null
  error: string | null
  isBypassed: boolean
  endedSeq: number
}

export interface RustQueueSnapshot {
  queue: Track[]
  index: number
  shuffle: boolean
  repeat: 'off' | 'all' | 'one'
  wave: { sessionId: string; batchId: string } | null
  account: Account | null
}

function detectPlatform(): NodeJS.Platform {
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes('windows')) return 'win32'
  if (ua.includes('mac')) return 'darwin'
  return 'linux'
}

function onTauriEvent<T>(name: string, cb: (payload: T) => void): () => void {
  let unlisten: (() => void) | null = null
  let cancelled = false
  void listen<T>(name, (ev) => {
    if (!cancelled) cb(ev.payload)
  }).then((fn) => {
    if (cancelled) fn()
    else unlisten = fn
  })
  return () => {
    cancelled = true
    unlisten?.()
  }
}

export const rustAuth = {
  submitToken: (tokenOrUrl: string): Promise<Account> =>
    invoke('auth_submit_token', { tokenOrUrl }),
  oauthUrl: (): Promise<string> => invoke('auth_oauth_url')
}

export const rustHud = {
  toggle: (): Promise<void> => invoke('hud_toggle'),
  show: (): Promise<void> => invoke('hud_show'),
  hide: (): Promise<void> => invoke('hud_hide'),
  ready: (): Promise<void> => invoke('hud_ready'),
  openFromMain: (): Promise<void> => invoke('hud_open_from_main'),
  openMain: (): Promise<void> => invoke('hud_open_main'),
  getHotkey: (): Promise<string> => invoke('hud_get_hotkey'),
  setHotkey: (hotkey: string): Promise<string> => invoke('hud_set_hotkey', { hotkey }),
  onOpen: (cb: () => void): (() => void) => onTauriEvent<void>('hud:open', cb),
  onClose: (cb: () => void): (() => void) => onTauriEvent<void>('hud:close', cb)
}

export const rustWindow = {
  minimize: (): Promise<void> => invoke('window_minimize'),
  toggleMaximize: (): Promise<boolean> => invoke('window_toggle_maximize'),
  isMaximized: (): Promise<boolean> => invoke('window_is_maximized'),
  close: (): Promise<void> => invoke('window_close')
}

export const rustSystem = {
  autostartGet: (): Promise<boolean> => invoke('autostart_get'),
  autostartSet: (enabled: boolean): Promise<void> => invoke('autostart_set', { enabled })
}

export interface StatsSummary {
  totalPlays: number
  totalSec: number
  skips: number
  topTracks: { track: Track; plays: number; totalSec: number }[]
  topArtists: { name: string; plays: number; totalSec: number }[]
  recent: { track: Track; playedSec: number; skipped: boolean; timestampMs: number; hour: number }[]
  hourly: number[]
}

export interface ResumeState {
  queue: Track[]
  index: number
  position: number
  savedAtMs: number
}

export interface ScrobbleConfig {
  enabled: boolean
  listenbrainzToken: string
}

export const rustDsp = {
  get: (): Promise<DspSettings> => invoke('player_get_dsp'),
  set: (settings: DspSettings): Promise<DspSettings> => invoke('player_set_dsp', { settings })
}

export const rustCache = {
  getLimitMb: (): Promise<number> => invoke('cache_get_limit'),
  setLimitMb: (mb: number): Promise<number> => invoke('cache_set_limit', { mb })
}

export const rustChart = {
  fetch: (): Promise<Track[]> => invoke('ym_chart')
}

export const rustSearch = {
  all: (text: string): Promise<SearchResults> => invoke('ym_search_all', { text })
}

export const rustWaveTuned = {
  start: (opts: {
    seed?: string
    moodEnergy?: string
    diversity?: string
    language?: string
  }): Promise<WaveBatch> =>
    invoke('ym_wave_start_tuned', {
      seed: opts.seed,
      moodEnergy: opts.moodEnergy,
      diversity: opts.diversity,
      language: opts.language
    })
}

export const rustStats = {
  record: (track: Track, playedSec: number, skipped: boolean, hour: number): Promise<void> =>
    invoke('stats_record', { track, playedSec, skipped, hour }),
  summary: (days?: number): Promise<StatsSummary> => invoke('stats_summary', { days }),
  clear: (): Promise<void> => invoke('stats_clear'),
  saveResume: (resume: ResumeState): Promise<void> => invoke('resume_save', { resume }),
  loadResume: (): Promise<ResumeState | null> => invoke('resume_load')
}

export const rustScrobble = {
  getConfig: (): Promise<ScrobbleConfig> => invoke('scrobble_get_config'),
  setConfig: (config: ScrobbleConfig): Promise<void> => invoke('scrobble_set_config', { config }),
  submit: (artist: string, track: string, release?: string): Promise<boolean> =>
    invoke('scrobble_submit', { artist, track, release })
}

export const rustBackup = {
  exportAll: (appSettings: unknown): Promise<Record<string, unknown>> =>
    invoke('backup_export', { appSettings }),
  importAll: (payload: Record<string, unknown>): Promise<Record<string, unknown>> =>
    invoke('backup_import', { payload })
}

export const rustSyncRoom = {
  publish: (roomState: Record<string, unknown>): Promise<number> =>
    invoke('sync_room_publish', { roomState }),
  onRoom: (cb: (state: Record<string, unknown>) => void): (() => void) =>
    onTauriEvent<Record<string, unknown>>('sync:room', cb)
}

export const rustWhisper = {
  status: (): Promise<WhisperStatus> => invoke('whisper_status'),
  downloadModel: (tier: WhisperTier): Promise<WhisperStatus> =>
    invoke('whisper_download_model', { tier }),
  cancelDownload: (tier: WhisperTier): Promise<void> => invoke('whisper_cancel_download', { tier }),
  removeModel: (tier: WhisperTier): Promise<WhisperStatus> =>
    invoke('whisper_remove_model', { tier }),
  transcribe: (opts: {
    trackId: string
    tier: WhisperTier
    language: WhisperLanguage
    durationSec: number
    force?: boolean
  }): Promise<Lyrics> =>
    invoke('whisper_transcribe', {
      trackId: opts.trackId,
      tier: opts.tier,
      language: opts.language,
      durationSec: opts.durationSec,
      force: opts.force ?? false
    }),
  cancel: (): Promise<void> => invoke('whisper_cancel'),
  clearCache: (trackId?: string): Promise<void> =>
    invoke('whisper_clear_cache', { trackId: trackId ?? null }),
  onStatus: (cb: (status: WhisperStatus) => void): (() => void) =>
    onTauriEvent<WhisperStatus>('whisper:status', cb),
  onProgress: (cb: (event: WhisperProgressEvent) => void): (() => void) =>
    onTauriEvent<WhisperProgressEvent>('whisper:progress', cb)
}

export const rustPreview = {
  start: (trackId: string, durationMs: number): Promise<void> =>
    invoke('preview_start', { trackId, durationMs }),
  stop: (): Promise<void> => invoke('preview_stop')
}

export const rustAudio = {
  syncQueue: (snapshot: Omit<RustQueueSnapshot, 'account'>): Promise<void> =>
    invoke('player_sync_queue', snapshot),
  getSnapshot: (): Promise<RustQueueSnapshot> => invoke('player_get_snapshot'),
  getState: (): Promise<RustAudioState> => invoke('player_get_state'),
  playIndex: (index: number): Promise<void> => invoke('player_play_index', { index }),
  pause: (): Promise<void> => invoke('player_pause'),
  resume: (): Promise<void> => invoke('player_resume'),
  stop: (): Promise<void> => invoke('player_stop'),
  next: (manual: boolean): Promise<void> => invoke('player_next', { manual }),
  prev: (): Promise<void> => invoke('player_prev'),
  seek: (seconds: number): Promise<void> => invoke('player_seek', { seconds }),
  setVolume: (volume: number): Promise<void> => invoke('player_set_volume', { volume }),
  setSpeed: (speed: number): Promise<void> => invoke('player_set_speed', { speed }),
  setEq: (gains: number[]): Promise<void> => invoke('player_set_eq', { gains }),
  setVisualizerActive: (active: boolean): Promise<void> =>
    invoke('player_set_visualizer_active', { active }),
  onState: (cb: (st: RustAudioState) => void): (() => void) =>
    onTauriEvent<RustAudioState>('player:state', cb),
  onPosition: (cb: (pos: number) => void): (() => void) =>
    onTauriEvent<number>('player:position', cb),
  onIndex: (cb: (idx: number) => void): (() => void) => onTauriEvent<number>('player:index', cb),
  onSnapshot: (cb: (snap: RustQueueSnapshot) => void): (() => void) =>
    onTauriEvent<RustQueueSnapshot>('player:snapshot', cb),
  onSpectrum: (cb: (bars: number[]) => void): (() => void) =>
    onTauriEvent<number[]>('player:spectrum', cb),
  onLike: (cb: (ev: { id: string; liked: boolean }) => void): (() => void) =>
    onTauriEvent<{ id: string; liked: boolean }>('player:like', cb),
  onFallbackStatus: (cb: (ev: FallbackStatus) => void): (() => void) =>
    onTauriEvent<FallbackStatus>('player:fallback-status', cb)
}

export function installTauriBridge(): void {
  if (!isTauri) return
  if (typeof (window as unknown as { api?: Api }).api !== 'undefined') return

  const api: Api = {
    platform: detectPlatform(),
    restoreSession: (): Promise<Restore> => invoke('auth_restore'),
    copy: (text: string): Promise<void> => invoke('app_copy', { text }),
    openExternal: (url: string): Promise<void> => invoke('app_open_external', { url }),
    login: (): Promise<Account> => invoke('auth_login'),
    cancelLogin: (): Promise<void> => invoke('auth_cancel'),
    logout: (): Promise<void> => invoke('auth_logout'),
    onLoginCode: (cb: (code: DeviceCode) => void) => onTauriEvent<DeviceCode>('auth:code', cb),

    search: (text: string): Promise<Track[]> => invoke('ym_search', { text }),
    liked: (): Promise<Track[]> => invoke('ym_liked'),
    likedIds: (): Promise<string[]> => invoke('ym_liked_ids'),
    setLike: (id: string, liked: boolean): Promise<void> => invoke('ym_set_like', { id, liked }),
    setDislike: (id: string, disliked: boolean): Promise<void> =>
      invoke('ym_set_dislike', { id, disliked }),
    lyrics: (query: LyricsQuery): Promise<Lyrics> => invoke('ym_lyrics', { query }),
    similar: (id: string): Promise<Track[]> => invoke('ym_similar', { id }),

    tracks: (ids: string[]): Promise<Track[]> => invoke('ym_tracks', { ids }),
    pins: (): Promise<Pin[]> => invoke('ym_pins'),
    playlists: (): Promise<PlaylistInfo[]> => invoke('ym_playlists'),
    createPlaylist: (title: string): Promise<PlaylistInfo> =>
      invoke('ym_create_playlist', { title }),
    addToPlaylist: (kind: number, trackId: string, albumId?: number) =>
      invoke('ym_add_to_playlist', { kind, trackId, albumId }),
    collection: (colRef: CollectionRef): Promise<Collection> => invoke('ym_collection', { colRef }),
    setPin: (colRef: CollectionRef, pinned: boolean): Promise<void> =>
      invoke('ym_set_pin', { colRef, pinned }),

    waveStart: (seed?: string): Promise<WaveBatch> => invoke('ym_wave_start', { seed }),
    waveNext: (sessionId: string, lastTrackId: string): Promise<WaveBatch> =>
      invoke('ym_wave_next', { sessionId, lastTrackId }),
    waveFeedback: (
      sessionId: string,
      batchId: string,
      eventType: WaveEvent,
      trackId?: string,
      playedSeconds?: number
    ): Promise<void> =>
      invoke('ym_wave_feedback', { sessionId, batchId, eventType, trackId, playedSeconds }),

    voiceModels: (): Promise<VoiceModels> => invoke('voice_models_get'),
    voiceDownload: (kind: VoiceModelKind): Promise<VoiceModelState> =>
      invoke('voice_download', { kind }),
    voiceCancelDownload: (kind: VoiceModelKind): Promise<void> =>
      invoke('voice_cancel_download', { kind }),
    voiceRemoveModel: (kind: VoiceModelKind): Promise<VoiceModels> =>
      invoke('voice_remove_model', { kind }),
    onVoiceModels: (cb: (models: VoiceModels) => void): (() => void) =>
      onTauriEvent<VoiceModels>('voice:models', cb),
    voiceListen: (on: boolean, config?: VoiceConfig): Promise<{ ok: boolean; error?: string }> =>
      invoke('voice_listen', { on, config: config ?? null }),
    voiceConfig: (config: Partial<VoiceConfig>): void => {
      void invoke('voice_config_set', { config })
    },
    onVoiceEvent: (cb: (event: VoiceEvent) => void): (() => void) =>
      onTauriEvent<VoiceEvent>('voice:event', cb),
    voiceProfile: (): Promise<SpeakerProfile | null> => invoke('voice_profile_get'),
    voiceSaveProfile: (profile: SpeakerProfile): Promise<SpeakerProfile | null> =>
      invoke('voice_profile_save', { profile }),
    voiceDeleteProfile: (): Promise<void> => invoke('voice_profile_delete'),

    syncEnable: (on: boolean): Promise<SyncStatus> => invoke('sync_enable', { on }),
    syncStatus: (): Promise<SyncStatus | null> => invoke('sync_status'),
    syncPair: (): Promise<{
      code: string
      expiresAt: number
      addresses: string[]
      qrPayload?: string
    } | null> => invoke('sync_pair'),
    syncCancelPair: (): void => {
      void invoke('sync_cancel_pair')
    },
    syncForget: (deviceId: string): void => {
      void invoke('sync_forget', { deviceId })
    },
    syncPublish: (nowPlaying: NowPlaying | null): void => {
      void invoke('sync_publish', { nowPlaying })
    },
    syncCommand: (to: string, command: SyncCommand): Promise<boolean> =>
      invoke('sync_command', { to, command }),
    syncHandoff: (to: string, handoff: Handoff): Promise<boolean> =>
      invoke('sync_handoff', { to, handoff }),
    syncPullFrom: (from: string): Promise<boolean> => invoke('sync_pull_from', { from }),
    onSyncDevices: (cb: (devices: DeviceStatus[]) => void): (() => void) =>
      onTauriEvent<DeviceStatus[]>('sync:devices', cb),
    onSyncCommand: (cb: (payload: { command: SyncCommand }) => void): (() => void) =>
      onTauriEvent<{ command: SyncCommand }>('sync:command', cb),
    onSyncHandoff: (cb: (payload: { from: DeviceRef; handoff: Handoff }) => void): (() => void) =>
      onTauriEvent<{ from: DeviceRef; handoff: Handoff }>('sync:handoff', cb),
    onSyncPull: (cb: (payload: { from: DeviceRef }) => void): (() => void) =>
      onTauriEvent<{ from: DeviceRef }>('sync:pull', cb),

    discordAvailable: (): Promise<boolean> => invoke('discord_available'),
    setDiscord: (on: boolean): void => {
      void invoke('discord_enable', { on })
    },
    discordPresence: (info: PresenceInfo | null): void => {
      void invoke('discord_presence', { info })
    },
    setCloseToTray: (value: boolean): void => {
      void invoke('settings_set_close_to_tray', { value })
    },
    setQuality: (quality: Quality): Promise<void> => invoke('settings_set_quality', { quality }),

    markUncensored: (trackId: string, artist: string, title: string): Promise<boolean> =>
      invoke('uncensored_mark', { trackId, artist, title }),
    isUncensored: (trackId: string): Promise<boolean> => invoke('uncensored_is', { trackId }),
    setPreferUncensored: (enabled: boolean): Promise<void> =>
      invoke('uncensored_set_prefer', { enabled }),
    getPreferUncensored: (): Promise<boolean> => invoke('uncensored_get_prefer'),

    prefetch: (id: string): Promise<void> => invoke('cache_prefetch', { id }),
    cacheInfo: (): Promise<CacheInfo> => invoke('cache_info'),
    clearStreamCache: (): Promise<void> => invoke('cache_clear_stream'),
    offlineState: (): Promise<OfflineState> => invoke('offline_state'),
    saveOffline: (target: 'liked' | CollectionRef): Promise<void> =>
      invoke('offline_save', { target }),
    cancelOffline: (key: string): Promise<void> => invoke('offline_cancel', { key }),
    removeOffline: (key: string): Promise<void> => invoke('offline_remove', { key }),
    removeAllOffline: (): Promise<void> => invoke('offline_remove_all'),
    onOfflineState: (cb: (state: OfflineState) => void) =>
      onTauriEvent<OfflineState>('offline:state', cb),
    downloadTrack: (track: { id: string; title: string; artists: string[] }): Promise<string> =>
      invoke('track_download', track),
    reveal: (path: string): Promise<void> => invoke('app_reveal', { path }),

    miniState: (track: MiniTrack | null): void => {
      void invoke('mini_state', { track })
    },
    miniToggle: (): Promise<void> => invoke('mini_toggle'),
    miniConfig: (): Promise<MiniConfig & { visible: boolean }> => invoke('mini_config'),
    miniSetLook: (patch: Partial<MiniLook>): Promise<void> => invoke('mini_set_look', { patch }),
    onMiniLook: (cb: (look: MiniLook) => void) => onTauriEvent<MiniLook>('mini:look', cb),
    miniSetAnchor: (anchor): Promise<void> => invoke('mini_set_anchor', { anchor }),
    onMiniVisible: (cb: (visible: boolean) => void) => onTauriEvent<boolean>('mini:visible', cb),
    appInfo: (): Promise<AppInfo> => invoke('app_info'),
    update: {
      get: (): Promise<UpdateState> => invoke('update_get'),
      check: (): Promise<void> => invoke('update_check', { manual: true }),
      install: (): Promise<void> => invoke('update_install'),
      cancel: (): Promise<void> => invoke('update_cancel'),
      show: (): Promise<void> => invoke('update_show'),
      later: (): Promise<void> => invoke('update_later'),
      skip: (): Promise<void> => invoke('update_skip'),
      dismiss: (): Promise<void> => invoke('update_dismiss'),
      setAuto: (auto: boolean): Promise<void> => invoke('update_set_auto', { auto }),
      openPage: (): Promise<void> => invoke('update_open_page'),
      reveal: (): Promise<void> => invoke('update_reveal'),
      openFile: (): Promise<void> => invoke('update_open_file'),
      quit: (): Promise<void> => invoke('update_quit'),
      onState: (cb: (st: UpdateState) => void) => onTauriEvent<UpdateState>('update:state', cb)
    },
    onMiniCommand: (cb: (cmd: MiniCommand) => void) => onTauriEvent<MiniCommand>('mini:command', cb)
  }

  ;(window as unknown as { api: Api }).api = api
}

export function installTauriMiniBridge(): void {
  if (!isTauri) return
  if (typeof (window as unknown as { mini?: MiniApi }).mini !== 'undefined') return

  const noop = (): (() => void) => () => {}

  const mini: MiniApi = {
    command: (command: MiniCommand): void => {
      void invoke('mini_command', { command })
    },
    close: (): void => {
      void invoke('mini_toggle')
    },
    setLyrics: (lyrics: boolean): void => {
      void invoke('mini_set_look', { patch: { lyrics } })
    },
    hidden: (): void => {},
    onState: (cb: (track: MiniTrack | null) => void) => {
      void invoke<MiniTrack | null>('mini_last_track').then((t) => t && cb(t))
      return onTauriEvent<MiniTrack | null>('mini:state', cb)
    },
    onLook: (cb: (look: MiniLook) => void) => {
      void invoke<MiniConfig>('mini_config').then((cfg) =>
        cb({
          opacity: cfg.opacity,
          width: cfg.width,
          height: cfg.height,
          lyrics: cfg.lyrics,
          shape: cfg.shape
        })
      )
      return onTauriEvent<MiniLook>('mini:look', cb)
    },
    onShow: noop,
    onHide: noop,
    onNotchGeom: (cb: (geom: NotchGeometry) => void) => {
      void invoke<NotchGeometry>('mini_notch_geom').then((g) => g && cb(g))
      return onTauriEvent<NotchGeometry>('mini:notch-geom', cb)
    },
    onNotchHover: (cb: (hovered: boolean) => void) => onTauriEvent<boolean>('mini:notch-hover', cb)
  }

  ;(window as unknown as { mini: MiniApi }).mini = mini
}
