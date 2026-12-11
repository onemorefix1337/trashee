import type { PresenceInfo } from './discord'
import type { MiniAnchor, MiniCommand, MiniConfig, MiniLook, MiniTrack } from './mini'
import type { DeviceRef, DeviceStatus, Handoff, NowPlaying, SyncCommand, SyncStatus } from './sync'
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
  Track,
  WaveBatch,
  WaveEvent
} from './types'
import type { AppInfo, UpdateState } from './update'
import type {
  SpeakerProfile,
  VoiceConfig,
  VoiceEvent,
  VoiceModelKind,
  VoiceModels,
  VoiceModelState
} from './voice'

export interface Api {
  platform: NodeJS.Platform
  restoreSession: () => Promise<Restore>
  copy: (text: string) => Promise<void>
  openExternal: (url: string) => Promise<void>
  login: () => Promise<Account>
  cancelLogin: () => Promise<void>
  logout: () => Promise<void>
  onLoginCode: (callback: (code: DeviceCode) => void) => () => void

  search: (text: string) => Promise<Track[]>
  liked: () => Promise<Track[]>
  likedIds: () => Promise<string[]>
  setLike: (id: string, liked: boolean) => Promise<void>
  setDislike: (id: string, disliked: boolean) => Promise<void>
  lyrics: (query: LyricsQuery) => Promise<Lyrics>
  similar: (id: string) => Promise<Track[]>

  tracks: (ids: string[]) => Promise<Track[]>
  pins: () => Promise<Pin[]>
  playlists: () => Promise<PlaylistInfo[]>
  createPlaylist: (title: string) => Promise<PlaylistInfo>
  addToPlaylist: (kind: number, trackId: string, albumId?: number) => Promise<'added' | 'exists'>
  collection: (ref: CollectionRef) => Promise<Collection>
  setPin: (ref: CollectionRef, pinned: boolean) => Promise<void>

  waveStart: (seed?: string) => Promise<WaveBatch>
  waveNext: (sessionId: string, lastTrackId: string) => Promise<WaveBatch>
  waveFeedback: (
    sessionId: string,
    batchId: string,
    eventType: WaveEvent,
    trackId?: string,
    playedSeconds?: number
  ) => Promise<void>

  voiceModels: () => Promise<VoiceModels>
  voiceDownload: (kind: VoiceModelKind) => Promise<VoiceModelState>
  voiceCancelDownload: (kind: VoiceModelKind) => Promise<void>
  voiceRemoveModel: (kind: VoiceModelKind) => Promise<VoiceModels>
  onVoiceModels: (callback: (models: VoiceModels) => void) => () => void
  voiceListen: (on: boolean, config?: VoiceConfig) => Promise<{ ok: boolean; error?: string }>
  voiceConfig: (config: Partial<VoiceConfig>) => void
  onVoiceEvent: (callback: (event: VoiceEvent) => void) => () => void
  voiceProfile: () => Promise<SpeakerProfile | null>
  voiceSaveProfile: (profile: SpeakerProfile) => Promise<SpeakerProfile | null>
  voiceDeleteProfile: () => Promise<void>

  syncEnable: (on: boolean) => Promise<SyncStatus>
  syncStatus: () => Promise<SyncStatus | null>
  syncPair: () => Promise<{ code: string; expiresAt: number; addresses: string[] } | null>
  syncCancelPair: () => void
  syncForget: (deviceId: string) => void
  syncPublish: (nowPlaying: NowPlaying | null) => void
  syncCommand: (to: string, command: SyncCommand) => Promise<boolean>
  syncHandoff: (to: string, handoff: Handoff) => Promise<boolean>
  syncPullFrom: (from: string) => Promise<boolean>
  onSyncDevices: (callback: (devices: DeviceStatus[]) => void) => () => void
  onSyncCommand: (callback: (payload: { command: SyncCommand }) => void) => () => void
  onSyncHandoff: (callback: (payload: { from: DeviceRef; handoff: Handoff }) => void) => () => void
  onSyncPull: (callback: (payload: { from: DeviceRef }) => void) => () => void

  discordAvailable: () => Promise<boolean>
  setDiscord: (on: boolean) => void
  discordPresence: (info: PresenceInfo | null) => void
  setCloseToTray: (value: boolean) => void
  setQuality: (quality: Quality) => Promise<void>

  markUncensored: (trackId: string, artist: string, title: string) => Promise<boolean>
  isUncensored: (trackId: string) => Promise<boolean>
  setPreferUncensored: (enabled: boolean) => Promise<void>
  getPreferUncensored: () => Promise<boolean>

  zapretStatus: () => Promise<{
    enabled: boolean
    mode: 'local' | 'system'
    running: boolean
    port: number
    error?: string
  }>
  zapretStart: (mode: 'local' | 'system') => Promise<{ success: boolean; error?: string }>
  zapretStop: () => Promise<{ success: boolean; error?: string }>
  zapretSetMode: (mode: 'local' | 'system') => Promise<void>

  prefetch: (id: string) => Promise<void>
  cacheInfo: () => Promise<CacheInfo>
  clearStreamCache: () => Promise<void>
  offlineState: () => Promise<OfflineState>
  saveOffline: (target: 'liked' | CollectionRef) => Promise<void>
  cancelOffline: (key: string) => Promise<void>
  removeOffline: (key: string) => Promise<void>
  removeAllOffline: () => Promise<void>
  onOfflineState: (callback: (state: OfflineState) => void) => () => void
  downloadTrack: (track: { id: string; title: string; artists: string[] }) => Promise<string>
  reveal: (path: string) => Promise<void>

  miniState: (track: MiniTrack | null) => void
  miniToggle: () => Promise<void>
  miniConfig: () => Promise<MiniConfig & { visible: boolean }>
  miniSetLook: (look: Partial<MiniLook>) => Promise<void>
  onMiniLook: (callback: (look: MiniLook) => void) => () => void
  miniSetAnchor: (anchor: MiniAnchor) => Promise<void>
  onMiniVisible: (callback: (visible: boolean) => void) => () => void
  appInfo: () => Promise<AppInfo>
  update: {
    get: () => Promise<UpdateState>
    check: () => Promise<void>
    install: () => Promise<void>
    cancel: () => Promise<void>
    show: () => Promise<void>
    later: () => Promise<void>
    skip: () => Promise<void>
    dismiss: () => Promise<void>
    setAuto: (on: boolean) => Promise<void>
    openPage: () => Promise<void>
    reveal: () => Promise<void>
    openFile: () => Promise<void>
    quit: () => Promise<void>
    onState: (callback: (state: UpdateState) => void) => () => void
  }
  onMiniCommand: (callback: (command: MiniCommand) => void) => () => void
}

export interface MiniApi {
  command: (command: MiniCommand) => void
  close: () => void
  setLyrics: (open: boolean) => void
  hidden: () => void
  onState: (callback: (track: MiniTrack | null) => void) => () => void
  onLook: (callback: (look: MiniLook) => void) => () => void
  onShow: (callback: () => void) => () => void
  onHide: (callback: () => void) => () => void
}
