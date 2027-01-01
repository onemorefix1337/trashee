import { useSyncExternalStore } from 'react'
import type { Track, WaveBatch, WaveEvent } from '../../../shared/types'
import { EQ_BANDS } from '../../../shared/settings'
import { fadeLevel } from '../../../shared/sleep'
import {
  insertedAt,
  jumpedTo,
  startRun,
  stepBack,
  stepForward,
  type ShuffleRun
} from '../../../shared/shuffle'
import { artistNames, publicCoverUrl } from '../lib/cover'
import { isTauri, rustAudio, rustScrobble, rustStats, rustWaveTuned } from '../lib/tauri-bridge'
import { playUiSound } from '../lib/ui-sounds'
import { getSettings } from './settings'
import { showToast } from './toast'

type Repeat = 'off' | 'all' | 'one'

export interface PlayerState {
  queue: Track[]
  index: number
  history: Track[]
  playing: boolean
  loading: boolean
  position: number
  duration: number
  volume: number
  shuffle: boolean
  repeat: Repeat
  wave: { sessionId: string; batchId: string } | null
  likedIds: Set<string>
  error: string | null
  /** Counts seeks, so whoever shows the position elsewhere (Discord) knows to refresh it. */
  seeks: number
  isBypassed: boolean
}

// The next track is fetched in the background from the middle of the current one at the latest.
const PREFETCH_LAST_SECONDS = 45

const MAX_CONSECUTIVE_ERRORS = 3
const WAVE_REFILL_AT = 2
const HISTORY_KEY = 'trashee.history.v1'
const MAX_HISTORY = 50

const readHistory = (): Track[] => {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is Track => {
        if (!item || typeof item !== 'object') return false
        const candidate = item as Partial<Track>
        return typeof candidate.id === 'string' && typeof candidate.title === 'string'
      })
      .slice(0, MAX_HISTORY)
  } catch {
    return []
  }
}

const persistHistory = (history: Track[]): void => {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history))
  } catch {
    /* history just will not be remembered */
  }
}

const readVolume = (): number => {
  try {
    const saved = Number(localStorage.getItem('trashee.volume'))
    return Number.isFinite(saved) && saved > 0 ? Math.min(saved, 1) : 0.8
  } catch {
    return 0.8
  }
}

const audio = new Audio()
audio.preload = 'auto'
// Must be set before the first src: Web Audio only passes sound of media it may inspect (CORS).
audio.crossOrigin = 'anonymous'
audio.volume = readVolume()

let audioContext: AudioContext | null = null
let analyser: AnalyserNode | null = null
let equalizer: BiquadFilterNode[] = []
let equalizerGains: number[] = EQ_BANDS.map(() => 0)

/**
 * Routes the player through the equalizer and an analyser (once): audio -> 10 filters -> analyser -> speakers.
 * Returns null when Web Audio is unavailable.
 */
export function getAnalyser(): AnalyserNode | null {
  if (isTauri) return null
  if (analyser) {
    if (audioContext?.state === 'suspended') void audioContext.resume()
    return analyser
  }
  try {
    const context = new AudioContext()
    const source = context.createMediaElementSource(audio)
    const filters = EQ_BANDS.map((frequency, band) => {
      const filter = context.createBiquadFilter()
      filter.type = band === 0 ? 'lowshelf' : band === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'
      filter.frequency.value = frequency
      filter.Q.value = 1
      filter.gain.value = equalizerGains[band] ?? 0
      return filter
    })
    const node = context.createAnalyser()
    node.fftSize = 1024
    node.smoothingTimeConstant = 0.8
    const chain: AudioNode[] = [source, ...filters, node, context.destination]
    for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1])
    audioContext = context
    equalizer = filters
    analyser = node
    if (context.state === 'suspended') void context.resume()
    return node
  } catch {
    return null
  }
}

/** Gains in dB for each of EQ_BANDS; applied right away, or when the audio graph is first built. */
export function setEqualizer(gains: number[]): void {
  equalizerGains = gains
  if (isTauri) {
    void rustAudio.setEq(gains)
    return
  }
  equalizer.forEach((filter, band) => {
    filter.gain.setTargetAtTime(gains[band] ?? 0, audioContext?.currentTime ?? 0, 0.03)
  })
}

export function setSpeed(rate: number): void {
  // Loading a new src resets playbackRate to defaultPlaybackRate, so both are set.
  audio.defaultPlaybackRate = rate
  audio.playbackRate = rate
  if (isTauri) void rustAudio.setSpeed(rate)
}

let state: PlayerState = {
  queue: [],
  index: -1,
  history: readHistory(),
  playing: false,
  loading: false,
  position: 0,
  duration: 0,
  volume: audio.volume,
  shuffle: false,
  repeat: 'off',
  wave: null,
  likedIds: new Set(),
  error: null,
  seeks: 0,
  isBypassed: false
}

const listeners = new Set<() => void>()
let consecutiveErrors = 0
let refilling = false

let syncingFromRust = false

function set(patch: Partial<PlayerState>): void {
  state = { ...state, ...patch }
  listeners.forEach((listener) => listener())
  if (
    isTauri &&
    !syncingFromRust &&
    ('queue' in patch ||
      'index' in patch ||
      'shuffle' in patch ||
      'repeat' in patch ||
      'wave' in patch)
  ) {
    void rustAudio.syncQueue({
      queue: state.queue,
      index: state.index,
      shuffle: state.shuffle,
      repeat: state.repeat,
      wave: state.wave
    })
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function usePlayer<T>(select: (state: PlayerState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state))
}

export const getPlayerState = (): PlayerState => state

export const currentTrack = (s: PlayerState): Track | undefined => s.queue[s.index]

function pushHistory(track: Track): void {
  if (state.history[0]?.id === track.id) return
  const nextHistory = [track, ...state.history].slice(0, MAX_HISTORY)
  persistHistory(nextHistory)
  set({ history: nextHistory })
}

export function clearHistory(): void {
  try {
    localStorage.removeItem(HISTORY_KEY)
  } catch {
    /* ignore */
  }
  set({ history: [] })
}

export function playFromHistory(index: number): void {
  if (index < 0 || index >= state.history.length) return
  playTracks(state.history, index)
}

/** The plan of the shuffled pass in progress. It belongs to one queue, and is made again when the queue is replaced. */
let shuffleRun: { queue: Track[]; run: ShuffleRun } | null = null

const isShuffling = (): boolean => state.shuffle && !state.wave && state.queue.length > 1

function currentRun(): ShuffleRun {
  if (!shuffleRun || shuffleRun.queue !== state.queue) {
    shuffleRun = { queue: state.queue, run: startRun(state.queue.length, state.index) }
  }
  return shuffleRun.run
}

/* ---------- wave (Моя волна) ---------- */

function waveFeedback(type: WaveEvent, track?: Track, playedSeconds?: number): void {
  if (!state.wave) return
  window.api
    .waveFeedback(state.wave.sessionId, state.wave.batchId, type, track?.id, playedSeconds)
    .catch(() => undefined)
}

async function refillWave(): Promise<void> {
  const { wave } = state
  const track = currentTrack(state)
  if (!wave || !track || refilling) return
  refilling = true
  try {
    const batch = await window.api.waveNext(wave.sessionId, track.id)
    if (state.wave?.sessionId !== wave.sessionId) return
    const known = new Set(state.queue.map((t) => t.id))
    const fresh = batch.tracks.filter((t) => t.available && !known.has(t.id))
    set({
      queue: [...state.queue, ...fresh],
      wave: { sessionId: wave.sessionId, batchId: batch.batchId }
    })
  } catch {
    /* the next track change will retry */
  } finally {
    refilling = false
  }
}

/* ---------- OS media session (media keys, Now Playing, MPRIS, SMTC) ---------- */

function publishMetadata(track: Track): void {
  if (!('mediaSession' in navigator)) return
  const art = publicCoverUrl(track)
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: artistNames(track),
    album: track.albums[0]?.title ?? '',
    artwork: art ? [{ src: art, sizes: '400x400', type: 'image/jpeg' }] : []
  })
}

function publishPosition(): void {
  if (!('mediaSession' in navigator) || !Number.isFinite(audio.duration)) return
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      position: Math.min(audio.currentTime, audio.duration),
      playbackRate: audio.playbackRate
    })
  } catch {
    /* position state is optional */
  }
}

if ('mediaSession' in navigator) {
  const session = navigator.mediaSession
  session.setActionHandler('play', () => void resume())
  session.setActionHandler('pause', () => pause())
  session.setActionHandler('previoustrack', () => void previous())
  session.setActionHandler('nexttrack', () => void next())
  session.setActionHandler('seekto', (details) => {
    if (details.seekTime !== undefined && details.seekTime !== null) seek(details.seekTime)
  })
  session.setActionHandler('seekbackward', (details) =>
    seek(audio.currentTime - (details.seekOffset ?? 10))
  )
  session.setActionHandler('seekforward', (details) =>
    seek(audio.currentTime + (details.seekOffset ?? 10))
  )
}

/* ---------- playback ---------- */

let prefetchedFor: string | null = null

/** Asks the main process to download the next track while this one plays, so it starts without waiting. */
function maybePrefetch(): void {
  if (!getSettings().prefetchNext) return
  const upcoming = isShuffling()
    ? state.queue[currentRun().upcoming[0]]
    : state.queue[state.index + 1]
  if (!upcoming || !upcoming.available || upcoming.id === prefetchedFor) return
  const left = state.duration - state.position
  if (left <= PREFETCH_LAST_SECONDS || state.position >= state.duration / 2) {
    prefetchedFor = upcoming.id
    void window.api.prefetch(upcoming.id).catch(() => undefined)
  }
}

function loadCurrent(): void {
  const track = currentTrack(state)
  if (!track) return
  pushHistory(track)
  prefetchedFor = null
  set({ position: 0, duration: track.durationMs / 1000, error: null })
  const artist = track.artists?.map((a) => a.name).join(', ') ?? ''
  const isRknBlocked = track.available === false
  void window.api.isUncensored(track.id).then((isUnc) => {
    set({ isBypassed: isUnc || isRknBlocked })
  })
  if (isTauri) {
    void rustAudio
      .syncQueue({
        queue: state.queue,
        index: state.index,
        shuffle: state.shuffle,
        repeat: state.repeat,
        wave: state.wave
      })
      .then(() => rustAudio.playIndex(state.index))
    publishMetadata(track)
    waveFeedback('trackStarted', track)
    if (state.wave && state.queue.length - state.index <= WAVE_REFILL_AT) void refillWave()
    return
  }
  const params = new URLSearchParams({
    artist,
    title: track.title,
    durationMs: String(track.durationMs ?? 0)
  })
  audio.src = `trashee-media://track/${track.id}?${params.toString()}`
  getAnalyser()
  audio.play().catch(onPlayRejected)
  publishMetadata(track)
  waveFeedback('trackStarted', track)
  if (state.wave && state.queue.length - state.index <= WAVE_REFILL_AT) void refillWave()
}

function onPlayRejected(error: unknown): void {
  if (error instanceof DOMException && error.name === 'AbortError') return
  handleFailure()
}

function handleFailure(): void {
  consecutiveErrors += 1
  set({ playing: false, loading: false, error: 'Не удалось воспроизвести трек' })
  if (consecutiveErrors < MAX_CONSECUTIVE_ERRORS) setTimeout(() => void next(false), 800)
}

/** Searches and replaces the track with its original uncensored explicit version. */
export async function replaceWithUncensored(target?: Track): Promise<boolean> {
  const track = target ?? currentTrack(state)
  if (!track) return false
  const artist = track.artists?.map((a) => a.name).join(', ') ?? ''
  showToast('Ищем оригинал без цензуры…')
  const success = await window.api.markUncensored(track.id, artist, track.title)
  if (!success) {
    showToast('Не удалось найти оригинал без цензуры')
    return false
  }
  showToast('Оригинал без цензуры найден и активирован')
  set({ isBypassed: true })
  if (currentTrack(state)?.id === track.id) {
    if (isTauri) {
      void rustAudio.playIndex(state.index)
      return true
    }
    const curTime = audio.currentTime
    const wasPlaying = !audio.paused
    const params = new URLSearchParams({
      artist,
      title: track.title,
      durationMs: String(track.durationMs ?? 0),
      t: String(Date.now())
    })
    audio.src = `trashee-media://track/${track.id}?${params.toString()}`
    audio.currentTime = curTime
    if (wasPlaying) void audio.play().catch(onPlayRejected)
  }
  return true
}

function jump(index: number): void {
  set({ index })
  loadCurrent()
}

export async function next(manual = true): Promise<void> {
  if (isTauri) {
    await rustAudio.next(manual)
    return
  }
  const { queue, index, repeat, wave } = state
  if (queue.length === 0) return
  if (manual) waveFeedback('skip', queue[index], audio.currentTime)

  let target = index + 1
  if (isShuffling()) {
    // Every track plays once before any plays again; at the end of the pass a new one begins if the queue repeats.
    const step = stepForward(currentRun(), index, queue.length, repeat !== 'off')
    shuffleRun = { queue, run: step.run }
    if (step.target === null) {
      audio.pause()
      audio.currentTime = 0
      set({ playing: false, position: 0 })
      return
    }
    target = step.target
  }
  if (target >= queue.length && wave) {
    await refillWave()
    if (target >= state.queue.length) return
  } else if (target >= queue.length) {
    if (repeat === 'off') {
      audio.pause()
      audio.currentTime = 0
      set({ playing: false, position: 0 })
      return
    }
    target = 0
  }
  jump(target)
}

export async function previous(): Promise<void> {
  if (isTauri) {
    await rustAudio.prev()
    return
  }
  if (audio.currentTime > 3) {
    seek(0)
    return
  }
  if (isShuffling()) {
    // Going back goes to the track that was heard before, not to the one above it in the list.
    const step = stepBack(currentRun(), state.index)
    if (step.target === null) {
      seek(0)
      return
    }
    shuffleRun = { queue: state.queue, run: step.run }
    jump(step.target)
    return
  }
  if (state.index <= 0) {
    seek(0)
    return
  }
  jump(state.index - 1)
}

export async function resume(): Promise<void> {
  if (!currentTrack(state)) return
  if (isTauri) {
    await rustAudio.resume()
    return
  }
  await audio.play().catch(onPlayRejected)
}

export function pause(): void {
  if (isTauri) {
    void rustAudio.pause()
    return
  }
  audio.pause()
}

export function toggle(): void {
  if (isTauri) {
    if (state.playing) pause()
    else void resume()
    return
  }
  if (audio.paused) void resume()
  else pause()
}

export function seek(seconds: number): void {
  if (isTauri) {
    const clamped = Math.max(0, Math.min(seconds, state.duration || Infinity))
    set({ position: clamped, seeks: state.seeks + 1 })
    void rustAudio.seek(clamped)
    return
  }
  const limit = Number.isFinite(audio.duration) ? audio.duration : state.duration
  audio.currentTime = Math.max(0, Math.min(seconds, limit))
  set({ position: audio.currentTime })
  publishPosition()
}

export function seekBy(delta: number): void {
  const base = isTauri ? state.position : audio.currentTime
  seek(base + delta)
}

export function likeCurrent(): void {
  const track = currentTrack(state)
  if (track) void toggleLike(track)
}

export function setVolume(volume: number): void {
  audio.volume = volume
  set({ volume })
  if (isTauri) void rustAudio.setVolume(volume)
  try {
    localStorage.setItem('trashee.volume', String(volume))
  } catch {
    /* volume just will not be remembered */
  }
}

/** How often the volume is lowered during a fade; fine enough that the steps cannot be heard. */
const FADE_STEP_MS = 200
let fadeTimer: ReturnType<typeof setInterval> | null = null

/** Puts the volume back where the user left it and stops a fade that is under way. */
export function cancelFade(): void {
  if (fadeTimer === null) return
  clearInterval(fadeTimer)
  fadeTimer = null
  audio.volume = state.volume
  if (isTauri) void rustAudio.setVolume(state.volume)
}

/** Lowers the sound to silence over `ms`, pauses, and puts the volume back for the next time. */
export function fadeOutAndPause(ms: number): void {
  cancelFade()
  const startedAt = performance.now()
  const from = isTauri ? state.volume : audio.volume
  fadeTimer = setInterval(() => {
    const elapsed = performance.now() - startedAt
    const nextVol = from * fadeLevel(elapsed, ms)
    audio.volume = nextVol
    if (isTauri) void rustAudio.setVolume(nextVol)
    if (elapsed < ms) return
    pause()
    cancelFade()
  }, FADE_STEP_MS)
}

let stopAfterTrack: (() => void) | null = null

/** Makes the player stop instead of moving on when the current track ends; `done` is told when it has. Null takes it back. */
export function stopAfterCurrentTrack(done: (() => void) | null): void {
  stopAfterTrack = done
}

export function toggleShuffle(): void {
  shuffleRun = null
  set({ shuffle: !state.shuffle })
}

export function cycleRepeat(): void {
  set({ repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off' })
}

/* ---------- replacing the queue, and taking it back ---------- */

interface QueueSnapshot {
  queue: Track[]
  index: number
  wave: PlayerState['wave']
  position: number
}

let previousQueue: QueueSnapshot | null = null
/** The last Моя волна that was replaced by something else. Unlike [previousQueue] it survives later replacements. */
let lastWave: QueueSnapshot | null = null

/** Keeps the queue that is about to be replaced, and offers to bring it back when it was worth keeping. */
function rememberQueue(): void {
  if (state.index < 0 || state.queue.length === 0) return
  previousQueue = {
    queue: state.queue,
    index: state.index,
    wave: state.wave,
    position: isTauri ? state.position : audio.currentTime
  }
  if (state.wave) lastWave = previousQueue
  const worthKeeping = state.wave !== null || state.queue.length - state.index > 1
  if (worthKeeping) {
    showToast(state.wave ? 'Волна заменена' : 'Очередь заменена', {
      label: 'Вернуть',
      run: restoreQueue
    })
  }
}

/** Brings back the queue that was replaced last, at the second where it was left. */
function restoreQueue(): void {
  const snapshot = previousQueue
  if (!snapshot) return
  previousQueue = null
  applySnapshot(snapshot)
}

function applySnapshot(snapshot: QueueSnapshot): void {
  consecutiveErrors = 0
  if (snapshot.wave) lastWave = null
  set({ queue: snapshot.queue, index: snapshot.index, wave: snapshot.wave })
  loadCurrent()
  const resumeAt = snapshot.position
  if (isTauri) {
    if (resumeAt > 0) setTimeout(() => seek(resumeAt), 350)
    return
  }
  // The position can only be applied once the length of the file is known.
  audio.addEventListener(
    'loadedmetadata',
    () => {
      audio.currentTime = resumeAt
    },
    { once: true }
  )
}

/**
 * Back to Моя волна from whatever else is playing: the wave that was replaced comes back where it was left, on
 * the same track and second. With no such wave to bring back, a new one starts. The queue left behind can be
 * brought back too, from the same "Вернуть" as always.
 */
export async function returnToWave(): Promise<void> {
  if (state.wave) return
  const snapshot = lastWave
  if (!snapshot) return startWave()
  rememberQueue()
  applySnapshot(snapshot)
}

/** Starts a queue taken over from another device: at this track, this many seconds in, playing or paused. */
export function playQueueAt(
  tracks: Track[],
  startIndex: number,
  startSeconds: number,
  autoplay: boolean
): void {
  const playable = tracks.filter((track) => track.available)
  const start = playable.indexOf(tracks[startIndex])
  if (playable.length === 0 || start < 0) return
  consecutiveErrors = 0
  rememberQueue()
  set({ queue: playable, wave: null })
  jump(start)
  if (isTauri) {
    if (startSeconds > 0) setTimeout(() => seek(startSeconds), 350)
    if (!autoplay) pause()
    return
  }
  audio.addEventListener(
    'loadedmetadata',
    () => {
      audio.currentTime = startSeconds
    },
    { once: true }
  )
  if (!autoplay) audio.pause()
}

export function playTracks(tracks: Track[], startIndex = 0): void {
  const playable = tracks.filter((track) => track.available)
  const start = playable.indexOf(tracks[startIndex])
  if (playable.length === 0 || start < 0) return
  consecutiveErrors = 0
  rememberQueue()
  set({ queue: playable, wave: null })
  jump(start)
}

async function fetchWaveBatch(seed?: string): Promise<WaveBatch> {
  const s = getSettings()
  const hasTuning =
    isTauri && (s.waveMood !== 'all' || s.waveDiversity !== 'default' || s.waveLanguage !== 'any')
  if (hasTuning) {
    try {
      return await rustWaveTuned.start({
        seed,
        moodEnergy: s.waveMood !== 'all' ? s.waveMood : undefined,
        diversity: s.waveDiversity !== 'default' ? s.waveDiversity : undefined,
        language: s.waveLanguage !== 'any' ? s.waveLanguage : undefined
      })
    } catch {
      /* fall through to standard wave start */
    }
  }
  return window.api.waveStart(seed)
}

export async function startWave(seed?: string): Promise<void> {
  set({ loading: true, error: null })
  try {
    const batch = await fetchWaveBatch(seed)
    const tracks = batch.tracks.filter((track) => track.available)
    if (tracks.length === 0) throw new Error('empty wave')
    consecutiveErrors = 0
    rememberQueue()
    set({
      queue: tracks,
      wave: { sessionId: batch.sessionId, batchId: batch.batchId },
      loading: false
    })
    waveFeedback('radioStarted')
    jump(0)
  } catch {
    set({ loading: false, error: 'Не удалось запустить Мою волну' })
  }
}

/** Starts wave seeded by the track, queuing it right after the current track so it finishes first. */
export async function startWaveAfterCurrent(seed?: string): Promise<void> {
  const current = currentTrack(state)
  if (!current || state.index < 0) {
    return startWave(seed)
  }
  set({ loading: true, error: null })
  try {
    const batch = await fetchWaveBatch(seed)
    const tracks = batch.tracks.filter((track) => track.available && track.id !== current.id)
    if (tracks.length === 0) throw new Error('empty wave')
    consecutiveErrors = 0
    set({
      queue: [...state.queue.slice(0, state.index + 1), ...tracks],
      wave: { sessionId: batch.sessionId, batchId: batch.batchId },
      loading: false
    })
    waveFeedback('radioStarted')
    showToast('Моя волна начнётся после текущего трека')
  } catch {
    set({ loading: false, error: 'Не удалось запустить Мою волну' })
  }
}

/** Puts tracks right after the current one and leaves the rest of the queue as it was. */
export function enqueueNext(tracks: Track[]): void {
  const playable = tracks.filter((track) => track.available)
  if (state.index < 0) {
    playTracks(playable)
    return
  }
  const upcoming = new Set(state.queue.slice(state.index + 1).map((track) => track.id))
  const currentId = currentTrack(state)?.id
  const fresh = playable.filter((track) => track.id !== currentId && !upcoming.has(track.id))
  if (fresh.length === 0) {
    showToast('Эти треки уже в очереди')
    return
  }
  const before = state.queue
  set({
    queue: [
      ...state.queue.slice(0, state.index + 1),
      ...fresh,
      ...state.queue.slice(state.index + 1)
    ]
  })
  if (shuffleRun && shuffleRun.queue === before) {
    shuffleRun = {
      queue: state.queue,
      run: insertedAt(shuffleRun.run, state.index + 1, fresh.length)
    }
  }
  showToast(`Добавлено в очередь: ${fresh.length}`)
}

/** "Not for me": tells Yandex, skips the track, and offers to take it back. */
export async function dislikeCurrent(): Promise<void> {
  const track = currentTrack(state)
  if (!track) return
  const played = isTauri ? state.position : audio.currentTime
  try {
    await window.api.setDislike(track.id, true)
  } catch {
    showToast('Не удалось отметить «Не нравится»')
    return
  }
  waveFeedback('dislike', track, played)
  playUiSound('dislike')
  showToast('Больше не покажем такое', {
    label: 'Отменить',
    run: () => void window.api.setDislike(track.id, false).catch(() => undefined)
  })
  // The dislike already told the radio everything a skip would, so skip quietly.
  await next(false)
}

export async function dislikeTrack(track: Track): Promise<void> {
  const current = state.queue[state.index]
  if (current && current.id === track.id) {
    return dislikeCurrent()
  }
  try {
    await window.api.setDislike(track.id, true)
    if (state.likedIds.has(track.id)) {
      const ids = new Set(state.likedIds)
      ids.delete(track.id)
      set({ likedIds: ids })
    }
    showToast(`Больше не рекомендовать «${track.title}»`)
  } catch {
    showToast('Не удалось поставить дизлайк')
  }
}

export function jumpTo(index: number): void {
  if (index < 0 || index >= state.queue.length) return
  if (isShuffling()) {
    shuffleRun = { queue: state.queue, run: jumpedTo(currentRun(), state.index, index) }
  }
  jump(index)
}

export function clearUpcoming(): void {
  if (state.index < 0 || state.index >= state.queue.length - 1) return
  shuffleRun = null
  set({ queue: state.queue.slice(0, state.index + 1) })
}

export function removeFromQueue(absIndex: number): void {
  if (absIndex <= state.index || absIndex >= state.queue.length) return
  const nextQueue = state.queue.slice()
  nextQueue.splice(absIndex, 1)
  shuffleRun = null
  set({ queue: nextQueue })
}

export function moveInQueue(fromAbs: number, toAbs: number): void {
  if (
    fromAbs <= state.index ||
    toAbs <= state.index ||
    fromAbs >= state.queue.length ||
    toAbs >= state.queue.length ||
    fromAbs === toAbs
  ) {
    return
  }
  const nextQueue = state.queue.slice()
  const [moved] = nextQueue.splice(fromAbs, 1)
  nextQueue.splice(toAbs, 0, moved)
  shuffleRun = null
  set({ queue: nextQueue })
}

/* ---------- likes ---------- */

export async function loadLikedIds(): Promise<void> {
  try {
    set({ likedIds: new Set(await window.api.likedIds()) })
  } catch {
    /* likes just will not be highlighted */
  }
}

export function saveResumeNow(): void {
  if (!isTauri || state.queue.length === 0 || state.index < 0) return
  lastResumeSave = Date.now()
  void rustStats
    .saveResume({
      queue: state.queue.slice(0, 120),
      index: state.index,
      position: state.position,
      savedAtMs: lastResumeSave
    })
    .catch(() => {})
}

export async function restoreResume(
  overridePosition?: number,
  fadeInMs?: number
): Promise<boolean> {
  if (!isTauri) return false
  const resetFadeGain = async (): Promise<void> => {
    if (!fadeInMs || fadeInMs <= 0) return
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('audio_fade_in', { ms: 0 })
    } catch {
      /* ignore */
    }
  }
  try {
    const saved = await rustStats.loadResume()
    if (!saved || saved.queue.length === 0 || saved.index < 0) {
      await resetFadeGain()
      return false
    }
    const safeIndex = Math.min(saved.queue.length - 1, Math.max(0, saved.index))
    const track = saved.queue[safeIndex]
    const targetPos =
      overridePosition !== undefined && overridePosition > 0 ? overridePosition : saved.position

    // Update UI without firing an unawaited duplicate syncQueue race before playIndex.
    syncingFromRust = true
    set({
      queue: saved.queue,
      index: safeIndex,
      position: targetPos,
      duration: track?.durationMs ? track.durationMs / 1000 : state.duration,
      wave: null,
      loading: true,
      error: null
    })
    syncingFromRust = false

    // Wait for Rust to receive the full queue BEFORE requesting playIndex (fixes cold-start race on Windows/macOS).
    await rustAudio.syncQueue({
      queue: saved.queue,
      index: safeIndex,
      shuffle: state.shuffle,
      repeat: state.repeat,
      wave: null
    })
    if (track) publishMetadata(track)
    await rustAudio.playIndex(safeIndex)

    const applySeekAndFade = async (): Promise<void> => {
      if (targetPos > 2) {
        // Wait until audio stream is actually loaded & playing (up to 8s on cold network).
        const start = Date.now()
        while (Date.now() - start < 8000) {
          if (state.playing && !state.loading) break
          if (!state.loading && state.error) break
          await new Promise((r) => window.setTimeout(r, 120))
        }
        if (state.playing) {
          await rustAudio.seek(targetPos).catch(() => {})
        }
      }
      if (fadeInMs && fadeInMs > 0) {
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('audio_fade_in', { ms: fadeInMs }).catch(() => {})
      }
    }

    if (fadeInMs && fadeInMs > 0) {
      void applySeekAndFade()
      return true
    }
    void applySeekAndFade()
    playUiSound('confirm')
    return true
  } catch {
    await resetFadeGain()
    return false
  }
}

let statsLastTrack: {
  track: Track
  startedAt: number
  playedSec: number
  scrobbled: boolean
} | null = null
let lastResumeSave = 0

function trackStatsTick(
  cur: Track | undefined,
  playing: boolean,
  position: number,
  duration: number
): void {
  if (!isTauri) return
  if (statsLastTrack && statsLastTrack.track.id !== cur?.id) {
    const prev = statsLastTrack
    const skipped = prev.playedSec < Math.min(25, (prev.track.durationMs / 1000) * 0.35)
    void rustStats
      .record(prev.track, prev.playedSec, skipped, new Date(prev.startedAt).getHours())
      .catch(() => {})
    statsLastTrack = null
  }
  if (!cur) return
  if (!statsLastTrack) {
    statsLastTrack = { track: cur, startedAt: Date.now(), playedSec: 0, scrobbled: false }
  }
  if (playing) {
    statsLastTrack.playedSec = Math.max(statsLastTrack.playedSec, position)
    const threshold = Math.min(240, Math.max(30, (duration || cur.durationMs / 1000) * 0.5))
    if (!statsLastTrack.scrobbled && statsLastTrack.playedSec >= threshold) {
      statsLastTrack.scrobbled = true
      void rustScrobble
        .submit(cur.artists.map((a) => a.name).join(', '), cur.title, cur.albums[0]?.title)
        .catch(() => {})
    }
  }
  const now = Date.now()
  if (playing && state.queue.length > 0 && state.index >= 0 && now - lastResumeSave > 15_000) {
    lastResumeSave = now
    void rustStats
      .saveResume({
        queue: state.queue.slice(0, 120),
        index: state.index,
        position,
        savedAtMs: now
      })
      .catch(() => {})
  }
}

export async function toggleLike(track: Track): Promise<void> {
  const liked = !state.likedIds.has(track.id)
  const apply = (value: boolean): void => {
    const ids = new Set(state.likedIds)
    if (value) ids.add(track.id)
    else ids.delete(track.id)
    set({ likedIds: ids })
  }
  apply(liked)
  if (liked) playUiSound('like')
  try {
    await window.api.setLike(track.id, liked)
  } catch {
    apply(!liked)
  }
}

export function resetPlayer(): void {
  if (isTauri) {
    void rustAudio.stop()
  } else {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  previousQueue = null
  lastWave = null
  set({
    queue: [],
    index: -1,
    playing: false,
    wave: null,
    likedIds: new Set(),
    position: 0,
    duration: 0
  })
}

export function refreshPlayerFromRust(): void {
  if (!isTauri) return
  void Promise.all([rustAudio.getSnapshot(), rustAudio.getState()]).then(([snap, st]) => {
    const prevId = currentTrack(state)?.id
    syncingFromRust = true
    try {
      set({
        queue: snap.queue,
        index: snap.index,
        shuffle: snap.shuffle,
        repeat: snap.repeat,
        wave: snap.wave,
        playing: st.playing,
        loading: st.loading,
        position: st.position,
        duration: st.duration,
        volume: st.volume,
        error: st.error,
        isBypassed: st.isBypassed
      })
    } finally {
      syncingFromRust = false
    }
    const cur = currentTrack(state)
    if (cur && cur.id !== prevId) pushHistory(cur)
  })
}

if (isTauri) {
  const isHudWin =
    Boolean((window as unknown as { __TRASHEE_HUD__?: boolean }).__TRASHEE_HUD__) ||
    new URLSearchParams(window.location.search).get('hud') === '1'
  if (!isHudWin) {
    void rustAudio.setVolume(audio.volume)
  }
  refreshPlayerFromRust()

  rustAudio.onState((st) => {
    set({
      playing: st.playing,
      loading: st.loading,
      position: st.position,
      duration: st.duration,
      volume: st.volume,
      error: st.error,
      isBypassed: st.isBypassed
    })
  })
  rustAudio.onLike(({ id, liked }) => {
    const ids = new Set(state.likedIds)
    if (liked) ids.add(id)
    else ids.delete(id)
    set({ likedIds: ids })
  })
  rustAudio.onPosition((pos) => {
    set({ position: pos })
    trackStatsTick(currentTrack(state), state.playing, pos, state.duration)
    maybePrefetch()
  })
  rustAudio.onIndex((idx) => {
    const prevId = currentTrack(state)?.id
    syncingFromRust = true
    try {
      set({ index: idx, position: 0 })
    } finally {
      syncingFromRust = false
    }
    const cur = currentTrack(state)
    if (cur && cur.id !== prevId) pushHistory(cur)
  })
  rustAudio.onSnapshot((snap) => {
    const prevId = currentTrack(state)?.id
    syncingFromRust = true
    try {
      set({
        queue: snap.queue,
        index: snap.index,
        shuffle: snap.shuffle,
        repeat: snap.repeat,
        wave: snap.wave
      })
    } finally {
      syncingFromRust = false
    }
    const cur = currentTrack(state)
    if (cur && cur.id !== prevId) pushHistory(cur)
  })
}

/* ---------- audio element events (Electron fallback) ---------- */

if (!isTauri) {
  audio.addEventListener('play', () => set({ playing: true }))
  audio.addEventListener('pause', () => set({ playing: false }))
  audio.addEventListener('waiting', () => set({ loading: true }))
  audio.addEventListener('playing', () => {
    consecutiveErrors = 0
    set({ loading: false, playing: true })
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'
    publishPosition()
  })
  audio.addEventListener('pause', () => {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'
  })
  audio.addEventListener('durationchange', () => {
    if (Number.isFinite(audio.duration)) set({ duration: audio.duration })
  })
  audio.addEventListener('timeupdate', () => {
    set({ position: audio.currentTime })
    maybePrefetch()
  })
  audio.addEventListener('seeked', () => set({ seeks: state.seeks + 1 }))
  audio.addEventListener('error', handleFailure)
  audio.addEventListener('ended', () => {
    waveFeedback('trackFinished', currentTrack(state), audio.duration)
    if (stopAfterTrack) {
      const done = stopAfterTrack
      stopAfterTrack = null
      audio.pause()
      audio.currentTime = 0
      set({ position: 0 })
      done()
      return
    }
    if (state.repeat === 'one') {
      audio.currentTime = 0
      void audio.play()
    } else {
      void next(false)
    }
  })
}
