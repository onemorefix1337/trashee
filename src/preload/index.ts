import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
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
} from '../shared/types'
import type { MiniAnchor, MiniCommand, MiniLook, MiniTrack } from '../shared/mini'
import type { PresenceInfo } from '../shared/discord'
import type {
  DeviceRef,
  DeviceStatus,
  Handoff,
  NowPlaying,
  SyncCommand,
  SyncStatus
} from '../shared/sync'
import type { AppInfo, UpdateState } from '../shared/update'
import type {
  SpeakerProfile,
  VoiceConfig,
  VoiceEvent,
  VoiceModelKind,
  VoiceModels,
  VoiceModelState
} from '../shared/voice'

const api = {
  platform: process.platform,
  restoreSession: (): Promise<Restore> => ipcRenderer.invoke('auth:restore'),
  copy: (text: string): Promise<void> => ipcRenderer.invoke('app:copy', text),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('app:open-external', url),
  login: (): Promise<Account> => ipcRenderer.invoke('auth:login'),
  cancelLogin: (): Promise<void> => ipcRenderer.invoke('auth:cancel'),
  logout: (): Promise<void> => ipcRenderer.invoke('auth:logout'),
  onLoginCode: (callback: (code: DeviceCode) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, code: DeviceCode): void => callback(code)
    ipcRenderer.on('auth:code', handler)
    return () => ipcRenderer.removeListener('auth:code', handler)
  },

  search: (text: string): Promise<Track[]> => ipcRenderer.invoke('ym:search', text),
  liked: (): Promise<Track[]> => ipcRenderer.invoke('ym:liked'),
  likedIds: (): Promise<string[]> => ipcRenderer.invoke('ym:liked-ids'),
  setLike: (id: string, liked: boolean): Promise<void> =>
    ipcRenderer.invoke('ym:set-like', id, liked),
  setDislike: (id: string, disliked: boolean): Promise<void> =>
    ipcRenderer.invoke('ym:set-dislike', id, disliked),
  lyrics: (query: LyricsQuery): Promise<Lyrics> => ipcRenderer.invoke('ym:lyrics', query),
  similar: (id: string): Promise<Track[]> => ipcRenderer.invoke('ym:similar', id),

  tracks: (ids: string[]): Promise<Track[]> => ipcRenderer.invoke('ym:tracks', ids),
  pins: (): Promise<Pin[]> => ipcRenderer.invoke('ym:pins'),
  playlists: (): Promise<PlaylistInfo[]> => ipcRenderer.invoke('ym:playlists'),
  createPlaylist: (title: string): Promise<PlaylistInfo> =>
    ipcRenderer.invoke('ym:create-playlist', title),
  addToPlaylist: (kind: number, trackId: string, albumId?: number): Promise<'added' | 'exists'> =>
    ipcRenderer.invoke('ym:add-to-playlist', kind, trackId, albumId),
  collection: (ref: CollectionRef): Promise<Collection> => ipcRenderer.invoke('ym:collection', ref),
  setPin: (ref: CollectionRef, pinned: boolean): Promise<void> =>
    ipcRenderer.invoke('ym:set-pin', ref, pinned),

  waveStart: (seed?: string): Promise<WaveBatch> => ipcRenderer.invoke('ym:wave-start', seed),
  waveNext: (sessionId: string, lastTrackId: string): Promise<WaveBatch> =>
    ipcRenderer.invoke('ym:wave-next', sessionId, lastTrackId),
  waveFeedback: (
    sessionId: string,
    batchId: string,
    type: WaveEvent,
    trackId?: string,
    playedSeconds?: number
  ): Promise<void> =>
    ipcRenderer.invoke('ym:wave-feedback', sessionId, batchId, type, trackId, playedSeconds),

  voiceModels: (): Promise<VoiceModels> => ipcRenderer.invoke('voice:state'),
  voiceDownload: (kind: VoiceModelKind): Promise<VoiceModelState> =>
    ipcRenderer.invoke('voice:download', kind),
  voiceCancelDownload: (kind: VoiceModelKind): Promise<void> =>
    ipcRenderer.invoke('voice:cancel', kind),
  voiceRemoveModel: (kind: VoiceModelKind): Promise<VoiceModels> =>
    ipcRenderer.invoke('voice:remove', kind),
  onVoiceModels: (callback: (models: VoiceModels) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, models: VoiceModels): void => callback(models)
    ipcRenderer.on('voice:state', handler)
    return () => ipcRenderer.removeListener('voice:state', handler)
  },
  voiceListen: (on: boolean, config?: VoiceConfig): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('voice:listen', on, config),
  voiceConfig: (config: VoiceConfig): void => ipcRenderer.send('voice:config', config),
  onVoiceEvent: (callback: (event: VoiceEvent) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, event: VoiceEvent): void => callback(event)
    ipcRenderer.on('voice:event', handler)
    return () => ipcRenderer.removeListener('voice:event', handler)
  },
  voiceProfile: (): Promise<SpeakerProfile | null> => ipcRenderer.invoke('voice:profile'),
  voiceSaveProfile: (profile: SpeakerProfile): Promise<SpeakerProfile | null> =>
    ipcRenderer.invoke('voice:save-profile', profile),
  voiceDeleteProfile: (): Promise<void> => ipcRenderer.invoke('voice:delete-profile'),
  syncEnable: (on: boolean): Promise<SyncStatus> => ipcRenderer.invoke('sync:enable', on),
  syncStatus: (): Promise<SyncStatus | null> => ipcRenderer.invoke('sync:status'),
  syncPair: (): Promise<{ code: string; expiresAt: number; addresses: string[] } | null> =>
    ipcRenderer.invoke('sync:pair'),
  syncCancelPair: (): void => ipcRenderer.send('sync:cancel-pair'),
  syncForget: (id: string): void => ipcRenderer.send('sync:forget', id),
  syncPublish: (state: NowPlaying | null): void => ipcRenderer.send('sync:publish', state),
  syncCommand: (id: string, command: SyncCommand): Promise<boolean> =>
    ipcRenderer.invoke('sync:command', id, command),
  syncHandoff: (id: string, handoff: Handoff): Promise<boolean> =>
    ipcRenderer.invoke('sync:handoff', id, handoff),
  syncPullFrom: (id: string): Promise<boolean> => ipcRenderer.invoke('sync:pull-from', id),
  onSyncDevices: (callback: (devices: DeviceStatus[]) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, devices: DeviceStatus[]): void => callback(devices)
    ipcRenderer.on('sync:devices', handler)
    return () => ipcRenderer.removeListener('sync:devices', handler)
  },
  onSyncCommand: (
    callback: (event: { from: DeviceRef; command: SyncCommand }) => void
  ): (() => void) => {
    const handler = (_: IpcRendererEvent, event: { from: DeviceRef; command: SyncCommand }): void =>
      callback(event)
    ipcRenderer.on('sync:command', handler)
    return () => ipcRenderer.removeListener('sync:command', handler)
  },
  onSyncHandoff: (
    callback: (event: { from: DeviceRef; handoff: Handoff }) => void
  ): (() => void) => {
    const handler = (_: IpcRendererEvent, event: { from: DeviceRef; handoff: Handoff }): void =>
      callback(event)
    ipcRenderer.on('sync:handoff', handler)
    return () => ipcRenderer.removeListener('sync:handoff', handler)
  },
  onSyncPull: (callback: (event: { from: DeviceRef }) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, event: { from: DeviceRef }): void => callback(event)
    ipcRenderer.on('sync:pull', handler)
    return () => ipcRenderer.removeListener('sync:pull', handler)
  },
  discordAvailable: (): Promise<boolean> => ipcRenderer.invoke('discord:available'),
  setDiscord: (on: boolean): void => ipcRenderer.send('discord:enable', on),
  discordPresence: (info: PresenceInfo | null): void => ipcRenderer.send('discord:presence', info),
  setCloseToTray: (value: boolean): void => ipcRenderer.send('settings:set-close-to-tray', value),
  setQuality: (quality: Quality): Promise<void> =>
    ipcRenderer.invoke('settings:set-quality', quality),
  markUncensored: (trackId: string, artist: string, title: string): Promise<boolean> =>
    ipcRenderer.invoke('uncensored:mark', trackId, artist, title),
  isUncensored: (trackId: string): Promise<boolean> => ipcRenderer.invoke('uncensored:is', trackId),
  setPreferUncensored: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('uncensored:set-prefer', enabled),
  getPreferUncensored: (): Promise<boolean> => ipcRenderer.invoke('uncensored:get-prefer'),
  zapretStatus: (): Promise<{
    enabled: boolean
    mode: 'local' | 'system'
    running: boolean
    port: number
    error?: string
  }> => ipcRenderer.invoke('zapret:status'),
  zapretStart: (mode?: 'local' | 'system'): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('zapret:start', mode),
  zapretStop: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('zapret:stop'),
  zapretSetMode: (mode: 'local' | 'system'): Promise<void> =>
    ipcRenderer.invoke('zapret:set-mode', mode),

  prefetch: (id: string): Promise<void> => ipcRenderer.invoke('cache:prefetch', id),
  cacheInfo: (): Promise<CacheInfo> => ipcRenderer.invoke('cache:info'),
  clearStreamCache: (): Promise<void> => ipcRenderer.invoke('cache:clear-stream'),
  offlineState: (): Promise<OfflineState> => ipcRenderer.invoke('offline:state'),
  saveOffline: (target: 'liked' | CollectionRef): Promise<void> =>
    ipcRenderer.invoke('offline:save', target),
  cancelOffline: (key: string): Promise<void> => ipcRenderer.invoke('offline:cancel', key),
  removeOffline: (key: string): Promise<void> => ipcRenderer.invoke('offline:remove', key),
  removeAllOffline: (): Promise<void> => ipcRenderer.invoke('offline:remove-all'),
  onOfflineState: (callback: (state: OfflineState) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, state: OfflineState): void => callback(state)
    ipcRenderer.on('offline:state', handler)
    return () => ipcRenderer.removeListener('offline:state', handler)
  },
  downloadTrack: (track: { id: string; title: string; artists: string[] }): Promise<string> =>
    ipcRenderer.invoke('track:download', track),
  reveal: (path: string): Promise<void> => ipcRenderer.invoke('app:reveal', path),

  miniState: (track: MiniTrack | null): void => ipcRenderer.send('mini:state', track),
  miniToggle: (): Promise<void> => ipcRenderer.invoke('mini:toggle'),
  miniConfig: (): Promise<{ anchor: MiniAnchor; visible: boolean } & MiniLook> =>
    ipcRenderer.invoke('mini:config'),
  miniSetLook: (look: Partial<MiniLook>): Promise<void> =>
    ipcRenderer.invoke('mini:set-look', look),
  onMiniLook: (callback: (look: MiniLook) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, look: MiniLook): void => callback(look)
    ipcRenderer.on('mini:look', handler)
    return () => ipcRenderer.removeListener('mini:look', handler)
  },
  miniSetAnchor: (anchor: MiniAnchor): Promise<void> =>
    ipcRenderer.invoke('mini:set-anchor', anchor),
  onMiniVisible: (callback: (visible: boolean) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, visible: boolean): void => callback(visible)
    ipcRenderer.on('mini:visible', handler)
    return () => ipcRenderer.removeListener('mini:visible', handler)
  },
  appInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  update: {
    get: (): Promise<UpdateState> => ipcRenderer.invoke('update:get'),
    check: (): Promise<void> => ipcRenderer.invoke('update:check'),
    install: (): Promise<void> => ipcRenderer.invoke('update:install'),
    cancel: (): Promise<void> => ipcRenderer.invoke('update:cancel'),
    show: (): Promise<void> => ipcRenderer.invoke('update:show'),
    later: (): Promise<void> => ipcRenderer.invoke('update:later'),
    skip: (): Promise<void> => ipcRenderer.invoke('update:skip'),
    dismiss: (): Promise<void> => ipcRenderer.invoke('update:dismiss'),
    setAuto: (auto: boolean): Promise<void> => ipcRenderer.invoke('update:set-auto', auto),
    openPage: (): Promise<void> => ipcRenderer.invoke('update:open-page'),
    reveal: (): Promise<void> => ipcRenderer.invoke('update:reveal'),
    openFile: (): Promise<void> => ipcRenderer.invoke('update:open-file'),
    quit: (): Promise<void> => ipcRenderer.invoke('update:quit'),
    onState: (callback: (state: UpdateState) => void): (() => void) => {
      const handler = (_: IpcRendererEvent, state: UpdateState): void => callback(state)
      ipcRenderer.on('update:state', handler)
      return () => ipcRenderer.removeListener('update:state', handler)
    }
  },
  onMiniCommand: (callback: (command: MiniCommand) => void): (() => void) => {
    const handler = (_: IpcRendererEvent, command: MiniCommand): void => callback(command)
    ipcRenderer.on('mini:command', handler)
    return () => ipcRenderer.removeListener('mini:command', handler)
  }
}

export type Api = typeof api

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
