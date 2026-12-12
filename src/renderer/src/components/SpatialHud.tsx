import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type MouseEvent,
  type PointerEvent
} from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { Account, PlaylistInfo, Track } from '../../../shared/types'
import { artistNames, coverUrl, dominantColor, formatTime, type Rgb } from '../lib/cover'
import { rustHud } from '../lib/tauri-bridge'
import { navigate } from '../store/nav'
import { openPlaylistPicker } from '../store/picker'
import {
  currentTrack,
  cycleRepeat,
  jumpTo,
  next,
  playTracks,
  previous,
  seek,
  setVolume,
  startWave,
  toggle,
  toggleLike,
  toggleShuffle,
  usePlayer
} from '../store/player'
import { showToast } from '../store/toast'
import { setUiMode } from '../store/uiMode'
import HudSpectrum from './HudSpectrum'
import {
  GearIcon,
  HeartIcon,
  MoonIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PlusSquareIcon,
  PrevIcon,
  RepeatIcon,
  RepeatOneIcon,
  SearchIcon,
  ShuffleIcon,
  StageViewIcon,
  VolumeIcon,
  WaveIcon
} from './Icons'
import '../assets/hud.css'

const CLOCK_TICK_MS = 15_000
const SEARCH_DEBOUNCE_MS = 220
const DEFAULT_HUD_ACCENT: Rgb = [192, 132, 252]

const SPRING_PANEL = { type: 'spring', stiffness: 265, damping: 24, mass: 0.88 } as const
const SPRING_FAST = { type: 'spring', stiffness: 380, damping: 27 } as const

type HudView = 'browse' | 'stage'
type BrowseTab = 'liked' | 'playlists'
type StageTab = 'upnext' | 'liked' | 'playlists'

function formatClock(now: Date): { date: string; time: string } {
  const date = now.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  })
  const hh = String(now.getHours())
  const mm = String(now.getMinutes()).padStart(2, '0')
  return { date, time: `${hh}:${mm}` }
}

function HudEqBars({ active }: { active: boolean }): JSX.Element {
  return (
    <span className={`hud-eq${active ? ' playing' : ''}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

function updateGlassSpotlight(ev: PointerEvent<HTMLElement>): void {
  const el = ev.currentTarget
  const r = el.getBoundingClientRect()
  const x = ev.clientX - r.left
  const y = ev.clientY - r.top
  el.style.setProperty('--mx', `${x.toFixed(0)}px`)
  el.style.setProperty('--my', `${y.toFixed(0)}px`)
}

export interface SpatialHudProps {
  account: Account
  overlay?: boolean
  hotkey?: string
  onRequestClose?: () => void
}

export default function SpatialHud({
  account,
  overlay = false,
  hotkey = 'Alt+Space',
  onRequestClose
}: SpatialHudProps): JSX.Element {
  const track = usePlayer(currentTrack)
  const queue = usePlayer((s) => s.queue)
  const index = usePlayer((s) => s.index)
  const playing = usePlayer((s) => s.playing)
  const position = usePlayer((s) => s.position)
  const duration = usePlayer((s) => s.duration)
  const volume = usePlayer((s) => s.volume)
  const shuffle = usePlayer((s) => s.shuffle)
  const repeat = usePlayer((s) => s.repeat)
  const likedIds = usePlayer((s) => s.likedIds)
  const wave = usePlayer((s) => s.wave)

  const [view, setView] = useState<HudView>('browse')
  const [browseTab, setBrowseTab] = useState<BrowseTab>('liked')
  const [stageTab, setStageTab] = useState<StageTab>('upnext')
  const [now, setNow] = useState(() => new Date())
  const [query, setQuery] = useState('')
  const [liked, setLiked] = useState<Track[]>([])
  const [playlists, setPlaylists] = useState<PlaylistInfo[]>([])
  const [results, setResults] = useState<Track[]>([])
  const [searching, setSearching] = useState(false)
  const [accentRgb, setAccentRgb] = useState<Rgb>(DEFAULT_HUD_ACCENT)
  const rootRef = useRef<HTMLDivElement>(null)
  const prevVolumeRef = useRef(1)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    if (!overlay || view !== 'browse') return
    const timer = setTimeout(() => searchInputRef.current?.focus(), 70)
    return () => clearTimeout(timer)
  }, [overlay, view])

  useEffect(() => {
    const url = coverUrl(track, '200x200')
    let stale = false
    if (!url) {
      queueMicrotask(() => {
        if (!stale) setAccentRgb(DEFAULT_HUD_ACCENT)
      })
      return () => {
        stale = true
      }
    }
    void dominantColor(url).then((rgb) => {
      if (!stale) setAccentRgb(rgb ?? DEFAULT_HUD_ACCENT)
    })
    return () => {
      stale = true
    }
  }, [track])

  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      const target = ev.target as HTMLElement | null
      const typing = Boolean(target && /^(INPUT|TEXTAREA)$/.test(target.tagName))
      if (ev.key === 'Tab') {
        ev.preventDefault()
        setView((prev) => (prev === 'browse' ? 'stage' : 'browse'))
      } else if (!typing && ev.code === 'Space') {
        ev.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    let stale = false
    void window.api
      .liked()
      .then((items) => {
        if (!stale) setLiked(items)
      })
      .catch(() => {})
    void window.api
      .playlists()
      .then((items) => {
        if (!stale) setPlaylists(items)
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [account.uid])

  useEffect(() => {
    const q = query.trim()
    if (!q) return
    let cancelled = false
    const timer = setTimeout(() => {
      void window.api
        .search(q)
        .then((items) => {
          if (!cancelled) {
            setResults(items)
            setSearching(false)
          }
        })
        .catch(() => {
          if (!cancelled) setSearching(false)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  const updateQuery = (val: string): void => {
    setQuery(val)
    if (!val.trim()) {
      setResults([])
      setSearching(false)
    } else {
      setSearching(true)
    }
  }

  const playPlaylist = (pl: PlaylistInfo): void => {
    void window.api
      .collection(pl.ref)
      .then((col) => {
        if (col.tracks.length === 0) {
          showToast(`В плейлисте «${pl.title}» нет треков`)
          return
        }
        playTracks(col.tracks, 0)
        showToast(`Играет «${pl.title}»`)
      })
      .catch(() => showToast(`Не удалось открыть «${pl.title}»`))
  }

  const displayedTracks = useMemo(() => {
    const source = query.trim() ? results : liked
    return source.slice(0, 12)
  }, [query, results, liked])

  const artists = useMemo(() => {
    const seen = new Map<number, { id: number; name: string; cover: string | null }>()
    for (const item of displayedTracks) {
      const c = coverUrl(item, '200x200')
      for (const a of item.artists) {
        if (!seen.has(a.id)) {
          seen.set(a.id, { id: a.id, name: a.name, cover: c })
        }
        if (seen.size >= 6) break
      }
      if (seen.size >= 6) break
    }
    return Array.from(seen.values())
  }, [displayedTracks])

  const railList = queue.length > 0 ? queue : liked.slice(0, 20)
  const railUsingQueue = queue.length > 0
  const upNextList =
    railUsingQueue && index >= 0 && index + 1 < queue.length ? queue.slice(index) : railList
  const stageList = stageTab === 'upnext' ? upNextList : liked.slice(0, 30)

  const backdropCover = coverUrl(track ?? railList[0], '400x400')
  const heroCover = coverUrl(track ?? railList[0], '400x400')
  const { date, time } = formatClock(now)
  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0
  const isLiked = track ? likedIds.has(track.id) : false

  const handleScrub = (ev: MouseEvent<HTMLDivElement>): void => {
    if (!duration || duration <= 0) return
    const rect = ev.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width))
    seek(ratio * duration)
  }

  const toggleMute = (): void => {
    if (volume > 0) {
      prevVolumeRef.current = volume
      setVolume(0)
    } else {
      setVolume(prevVolumeRef.current > 0 ? prevVolumeRef.current : 0.8)
    }
  }

  const openClassicSettings = (): void => {
    if (overlay) {
      void rustHud.openMain()
      return
    }
    navigate({ page: 'settings' })
    setUiMode('classic')
  }

  const handleBackdropClick = (ev: MouseEvent<HTMLElement>): void => {
    if (!overlay || !onRequestClose) return
    const target = ev.target as HTMLElement
    if (target.hasAttribute('data-hud-dismiss')) {
      onRequestClose()
    }
  }

  const hudStyle = {
    '--hud-r': accentRgb[0],
    '--hud-g': accentRgb[1],
    '--hud-b': accentRgb[2]
  } as CSSProperties

  return (
    <motion.div
      ref={rootRef}
      className={`hud-root${overlay ? ' hud-overlay' : ''}`}
      style={hudStyle}
      data-hud-dismiss="true"
      onClick={handleBackdropClick}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.24, ease: 'easeOut' }}
    >
      {!overlay && backdropCover && (
        <div
          className="hud-backdrop"
          style={{ backgroundImage: `url("${backdropCover}")` }}
          aria-hidden="true"
        />
      )}
      {!overlay && <div className="hud-vignette" aria-hidden="true" />}

      <header className="hud-topbar" data-hud-dismiss="true">
        {view === 'browse' && (
          <motion.div
            className="hud-clock-wrap"
            initial={{ opacity: 0, y: -22, scale: 0.92, filter: 'blur(12px)' }}
            animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -16, scale: 0.94, filter: 'blur(10px)' }}
            transition={SPRING_PANEL}
          >
            <span className="hud-date">{date}</span>
            <span className="hud-clock">{time}</span>
          </motion.div>
        )}

        <motion.div
          className="hud-top-actions"
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ ...SPRING_FAST, delay: 0.04 }}
        >
          <button
            type="button"
            className={`hud-pill-btn${view === 'stage' ? ' active' : ''}`}
            onClick={() => setView((v) => (v === 'browse' ? 'stage' : 'browse'))}
            title="Переключить вид (Tab)"
          >
            {view === 'browse' ? <StageViewIcon size={14} /> : <SearchIcon size={14} />}
            <span>{view === 'browse' ? 'Плеер' : 'Поиск'}</span>
          </button>
          {overlay ? (
            <>
              <button
                type="button"
                className="hud-pill-btn"
                onClick={() => void rustHud.openMain()}
                title="Открыть основное окно trashee"
              >
                Окно trashee
              </button>
              <button
                type="button"
                className="hud-pill-btn subtle"
                onClick={onRequestClose}
                title={`Скрыть (${hotkey} или Esc)`}
              >
                {hotkey}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="hud-pill-btn"
                onClick={() => setUiMode('classic')}
                title="Обычный интерфейс"
              >
                Обычный вид
              </button>
              <button
                type="button"
                className="hud-pill-btn"
                onClick={openClassicSettings}
                title="Настройки"
                aria-label="Настройки"
              >
                <GearIcon size={14} />
              </button>
            </>
          )}
        </motion.div>
      </header>

      <AnimatePresence mode="wait">
        {view === 'browse' ? (
          <motion.div
            key="hud-browse"
            className="hud-stage"
            data-hud-dismiss="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <motion.aside
              className="hud-rail-floating"
              aria-label="Очередь"
              style={{ transformPerspective: 1100 }}
              initial={{ opacity: 0, x: -48, rotateY: 22, scale: 0.94, filter: 'blur(12px)' }}
              animate={{ opacity: 1, x: 0, rotateY: 12, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, x: -36, rotateY: 18, scale: 0.94, filter: 'blur(10px)' }}
              whileHover={{ rotateY: 3 }}
              transition={{ ...SPRING_PANEL, delay: 0.02 }}
            >
              <div className="hud-queue-head">
                {coverUrl(track ?? railList[0], '100x100') ? (
                  <img src={coverUrl(track ?? railList[0], '100x100') ?? ''} alt="" />
                ) : (
                  <div className="hud-queue-head-fallback" />
                )}
                <div style={{ minWidth: 0 }}>
                  <div className="hud-queue-head-title">
                    {railUsingQueue ? 'Continue Playing' : 'Любимое'}
                  </div>
                  <div className="hud-queue-head-sub">
                    {railUsingQueue
                      ? wave
                        ? 'Моя волна'
                        : `${queue.length} в очереди`
                      : account.login}
                  </div>
                </div>
              </div>

              <div className="hud-queue-list">
                {railList.length === 0 ? (
                  <motion.button
                    type="button"
                    className="hud-queue-item active"
                    onClick={() => void startWave()}
                    style={{ justifyContent: 'center', marginTop: 10 }}
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.97 }}
                  >
                    Запустить Мою волну
                  </motion.button>
                ) : (
                  railList.slice(0, 26).map((item, i) => {
                    const isActive = railUsingQueue ? i === index : track?.id === item.id
                    const art = coverUrl(item, '100x100')
                    return (
                      <motion.button
                        type="button"
                        key={`${item.id}-${i}`}
                        className={`hud-queue-item${isActive ? ' active' : ''}`}
                        onClick={() => {
                          if (railUsingQueue) jumpTo(i)
                          else playTracks(railList, i)
                        }}
                        initial={{ opacity: 0, x: -10 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ duration: 0.2, delay: Math.min(i, 8) * 0.022 }}
                        whileHover={{ x: 4 }}
                        whileTap={{ scale: 0.98 }}
                      >
                        {art ? (
                          <img src={art} alt="" loading="lazy" />
                        ) : (
                          <div className="hud-queue-head-fallback" />
                        )}
                        <div className="hud-queue-meta">
                          <div className="hud-queue-title">{item.title}</div>
                          <div className="hud-queue-artist">{artistNames(item)}</div>
                        </div>
                        {isActive && <HudEqBars active={playing} />}
                      </motion.button>
                    )
                  })
                )}
              </div>
            </motion.aside>

            <section className="hud-center" data-hud-dismiss="true">
              <motion.div
                className="hud-glass hud-results-card"
                onPointerMove={updateGlassSpotlight}
                initial={{ opacity: 0, y: 18, scale: 0.92, filter: 'blur(14px)' }}
                animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
                exit={{ opacity: 0, y: 12, scale: 0.94, filter: 'blur(10px)' }}
                transition={{ ...SPRING_PANEL, delay: 0.04 }}
              >
                <div className="hud-glass-sheen" aria-hidden="true" />
                <div className="hud-results-inner">
                  <div className="hud-section-title">
                    <span>
                      {query.trim()
                        ? 'Top Results'
                        : browseTab === 'playlists'
                          ? 'Плейлисты'
                          : 'Любимые треки'}
                    </span>
                    {query.trim() ? (
                      searching && <span className="hud-searching-tag">Поиск…</span>
                    ) : (
                      <div className="hud-mini-tabs">
                        <button
                          type="button"
                          className={`hud-mini-tab${browseTab === 'liked' ? ' active' : ''}`}
                          onClick={() => setBrowseTab('liked')}
                        >
                          Треки
                        </button>
                        <button
                          type="button"
                          className={`hud-mini-tab${browseTab === 'playlists' ? ' active' : ''}`}
                          onClick={() => setBrowseTab('playlists')}
                        >
                          Плейлисты
                        </button>
                      </div>
                    )}
                  </div>

                  {!query.trim() && browseTab === 'playlists' ? (
                    playlists.length === 0 ? (
                      <div className="hud-empty-note">Плейлисты пока не загружены</div>
                    ) : (
                      <div className="hud-grid">
                        {playlists.slice(0, 6).map((pl, i) => {
                          const art = pl.coverUri
                            ? coverUrl({ coverUri: pl.coverUri }, '200x200')
                            : null
                          return (
                            <motion.button
                              type="button"
                              key={pl.key}
                              className="hud-tile"
                              onClick={() => playPlaylist(pl)}
                              title={pl.title}
                              initial={{ opacity: 0, y: 10, scale: 0.92 }}
                              animate={{ opacity: 1, y: 0, scale: 1 }}
                              transition={{ ...SPRING_FAST, delay: 0.05 + i * 0.025 }}
                              whileHover={{ y: -4, scale: 1.03 }}
                              whileTap={{ scale: 0.96 }}
                            >
                              <div className="hud-tile-art">
                                {art ? (
                                  <img src={art} alt="" loading="lazy" />
                                ) : (
                                  <div className="hud-tile-placeholder">
                                    <WaveIcon size={22} />
                                  </div>
                                )}
                                <span className="hud-tile-play">
                                  <PlayIcon size={14} />
                                </span>
                              </div>
                              <div className="hud-tile-title">{pl.title}</div>
                              <div className="hud-tile-sub">{pl.trackCount} треков</div>
                            </motion.button>
                          )
                        })}
                      </div>
                    )
                  ) : displayedTracks.length === 0 ? (
                    <div className="hud-empty-note">
                      {query.trim()
                        ? searching
                          ? 'Ищем треки…'
                          : 'Ничего не найдено'
                        : 'Введите запрос ниже или запустите Мою волну'}
                    </div>
                  ) : (
                    <div className="hud-grid">
                      {displayedTracks.slice(0, 6).map((item, i) => {
                        const art = coverUrl(item, '200x200')
                        const active = track?.id === item.id
                        return (
                          <motion.button
                            type="button"
                            key={item.id}
                            className={`hud-tile${active ? ' active' : ''}`}
                            onClick={() => playTracks(displayedTracks, i)}
                            title={`${item.title} — ${artistNames(item)}`}
                            initial={{ opacity: 0, y: 10, scale: 0.92 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            transition={{ ...SPRING_FAST, delay: 0.06 + i * 0.025 }}
                            whileHover={{ y: -4, scale: 1.03 }}
                            whileTap={{ scale: 0.96 }}
                          >
                            <div className="hud-tile-art">
                              {art && <img src={art} alt="" loading="lazy" />}
                              <span className="hud-tile-play">
                                {active && playing ? <HudEqBars active /> : <PlayIcon size={14} />}
                              </span>
                            </div>
                            <div className="hud-tile-title">{item.title}</div>
                            <div className="hud-tile-sub">{artistNames(item)}</div>
                          </motion.button>
                        )
                      })}
                    </div>
                  )}
                </div>

                {artists.length > 0 && (query.trim() || browseTab === 'liked') && (
                  <div className="hud-results-inner">
                    <div className="hud-section-title">
                      <span>Artists</span>
                    </div>
                    <div className="hud-artists-row">
                      {artists.map((artist, i) => (
                        <motion.button
                          type="button"
                          key={artist.id}
                          className="hud-artist-chip"
                          onClick={() => updateQuery(artist.name)}
                          title={artist.name}
                          initial={{ opacity: 0, scale: 0.86 }}
                          animate={{ opacity: 1, scale: 1 }}
                          transition={{ ...SPRING_FAST, delay: 0.12 + i * 0.02 }}
                          whileHover={{ scale: 1.07 }}
                          whileTap={{ scale: 0.94 }}
                        >
                          <div className="hud-artist-avatar">
                            {artist.cover && <img src={artist.cover} alt="" loading="lazy" />}
                          </div>
                          <span className="hud-artist-name">{artist.name}</span>
                        </motion.button>
                      ))}
                    </div>
                  </div>
                )}
              </motion.div>

              <motion.div
                className="hud-glass hud-search-pill"
                initial={{ opacity: 0, y: 20, scale: 0.95, filter: 'blur(10px)' }}
                animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
                exit={{ opacity: 0, y: 14, scale: 0.95, filter: 'blur(8px)' }}
                transition={{ ...SPRING_PANEL, delay: 0.07 }}
              >
                <SearchIcon size={16} />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(ev) => updateQuery(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' && displayedTracks.length > 0) {
                      ev.preventDefault()
                      playTracks(displayedTracks, 0)
                    }
                  }}
                  placeholder="Поиск треков и артистов…"
                  aria-label="Поиск"
                />
                {query ? (
                  <button
                    type="button"
                    className="hud-icon-btn"
                    onClick={() => updateQuery('')}
                    title="Очистить"
                    aria-label="Очистить поиск"
                  >
                    ×
                  </button>
                ) : (
                  <span className="hud-kbd-hint">Tab · Плеер</span>
                )}
              </motion.div>

              <motion.div
                className="hud-glass hud-dock"
                initial={{ opacity: 0, y: 26, scale: 0.94, filter: 'blur(12px)' }}
                animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
                exit={{ opacity: 0, y: 18, scale: 0.95, filter: 'blur(8px)' }}
                transition={{ ...SPRING_PANEL, delay: 0.09 }}
              >
                <HudSpectrum accentRgb={accentRgb} variant="dock" bassTargetRef={rootRef} />

                <div className="hud-dock-controls">
                  <motion.button
                    type="button"
                    className={`hud-wave-orb${wave ? ' live' : ''}`}
                    onClick={() => void startWave()}
                    title="Моя волна"
                    aria-label="Моя волна"
                    whileHover={{ scale: 1.1 }}
                    whileTap={{ scale: 0.92 }}
                  >
                    <WaveIcon size={15} />
                  </motion.button>
                  <motion.button
                    type="button"
                    className="hud-icon-btn"
                    onClick={() => void previous()}
                    title="Предыдущий"
                    aria-label="Предыдущий"
                    whileTap={{ scale: 0.88 }}
                  >
                    <PrevIcon size={15} />
                  </motion.button>
                  <motion.button
                    type="button"
                    className="hud-icon-btn"
                    onClick={toggle}
                    title={playing ? 'Пауза' : 'Играть'}
                    aria-label={playing ? 'Пауза' : 'Играть'}
                    whileTap={{ scale: 0.88 }}
                  >
                    {playing ? <PauseIcon size={17} /> : <PlayIcon size={17} />}
                  </motion.button>
                  <motion.button
                    type="button"
                    className="hud-icon-btn"
                    onClick={() => void next(true)}
                    title="Следующий"
                    aria-label="Следующий"
                    whileTap={{ scale: 0.88 }}
                  >
                    <NextIcon size={15} />
                  </motion.button>
                  <motion.button
                    type="button"
                    className={`hud-icon-btn${repeat !== 'off' ? ' active' : ''}`}
                    onClick={cycleRepeat}
                    title="Повтор"
                    aria-label="Повтор"
                    whileTap={{ scale: 0.88 }}
                  >
                    {repeat === 'one' ? <RepeatOneIcon size={15} /> : <RepeatIcon size={15} />}
                  </motion.button>
                </div>

                <div className="hud-dock-track">
                  <button
                    type="button"
                    className="hud-dock-cover-btn"
                    onClick={() => setView('stage')}
                    title="Открыть развёрнутый плеер (Tab)"
                  >
                    {coverUrl(track, '100x100') ? (
                      <img src={coverUrl(track, '100x100') ?? ''} alt="" />
                    ) : (
                      <div className="hud-queue-head-fallback" style={{ width: 38, height: 38 }} />
                    )}
                  </button>
                  <div className="hud-dock-meta">
                    <div className="hud-dock-title">{track ? track.title : 'Выберите трек'}</div>
                    <div className="hud-dock-sub">
                      <span>{track ? artistNames(track) : 'trashee Spatial HUD'}</span>
                      <span className="hud-time-num">
                        {track ? `${formatTime(position)} / ${formatTime(duration)}` : ''}
                      </span>
                    </div>
                    <div
                      className="hud-progress"
                      onClick={handleScrub}
                      role="slider"
                      aria-label="Позиция"
                      aria-valuemin={0}
                      aria-valuemax={Math.round(duration || 0)}
                      aria-valuenow={Math.round(position || 0)}
                    >
                      <div className="hud-progress-fill" style={{ width: `${progressPct}%` }} />
                    </div>
                  </div>
                </div>

                <div className="hud-dock-right">
                  <motion.button
                    type="button"
                    className={`hud-icon-btn${isLiked ? ' liked' : ''}`}
                    onClick={() => track && void toggleLike(track)}
                    disabled={!track}
                    title="Нравится"
                    aria-label="Нравится"
                    whileTap={{ scale: 0.85 }}
                  >
                    <HeartIcon size={15} filled={isLiked} />
                  </motion.button>
                  <motion.button
                    type="button"
                    className="hud-icon-btn"
                    onClick={() => setView('stage')}
                    title="Развёрнутый плеер (Tab)"
                    aria-label="Развёрнутый плеер"
                    whileTap={{ scale: 0.88 }}
                  >
                    <StageViewIcon size={15} />
                  </motion.button>
                  <motion.button
                    type="button"
                    className="hud-icon-btn"
                    onClick={toggleMute}
                    title="Громкость"
                    aria-label="Громкость"
                    whileTap={{ scale: 0.88 }}
                  >
                    <VolumeIcon size={15} />
                  </motion.button>
                  <input
                    className="hud-vol-range"
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={volume}
                    onChange={(ev) => setVolume(Number(ev.target.value))}
                    aria-label="Громкость"
                  />
                  {overlay && onRequestClose && (
                    <motion.button
                      type="button"
                      className="hud-icon-btn"
                      onClick={onRequestClose}
                      title="Скрыть HUD"
                      aria-label="Скрыть HUD"
                      whileTap={{ scale: 0.88 }}
                    >
                      <MoonIcon size={14} />
                    </motion.button>
                  )}
                </div>
              </motion.div>
            </section>
          </motion.div>
        ) : (
          <motion.div
            key="hud-expanded-stage"
            className="hud-expanded-wrap"
            data-hud-dismiss="true"
            initial={{ opacity: 0, scale: 0.93, y: 16, filter: 'blur(14px)' }}
            animate={{ opacity: 1, scale: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, scale: 0.94, y: 12, filter: 'blur(12px)' }}
            transition={SPRING_PANEL}
          >
            <div className="hud-expanded-panel" onPointerMove={updateGlassSpotlight}>
              <div className="hud-expanded-glow" aria-hidden="true" />
              <div className="hud-glass-sheen" aria-hidden="true" />
              <div className="hud-expanded-scan" aria-hidden="true" />
              <div className="hud-prismatic-rim" aria-hidden="true" />

              <aside className="hud-expanded-left">
                <div className="hud-stage-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={stageTab === 'upnext'}
                    className={`hud-stage-tab${stageTab === 'upnext' ? ' active' : ''}`}
                    onClick={() => setStageTab('upnext')}
                  >
                    UP NEXT
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={stageTab === 'liked'}
                    className={`hud-stage-tab${stageTab === 'liked' ? ' active' : ''}`}
                    onClick={() => setStageTab('liked')}
                  >
                    ЛЮБИМОЕ
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={stageTab === 'playlists'}
                    className={`hud-stage-tab${stageTab === 'playlists' ? ' active' : ''}`}
                    onClick={() => setStageTab('playlists')}
                  >
                    ПЛЕЙЛИСТЫ
                  </button>
                </div>

                <div className="hud-expanded-list">
                  {stageTab === 'playlists' ? (
                    playlists.length === 0 ? (
                      <div
                        className="hud-empty-note"
                        style={{ textAlign: 'center', marginTop: 40 }}
                      >
                        Нет плейлистов
                      </div>
                    ) : (
                      playlists.map((pl) => {
                        const art = pl.coverUri
                          ? coverUrl({ coverUri: pl.coverUri }, '100x100')
                          : null
                        return (
                          <button
                            type="button"
                            key={pl.key}
                            className="hud-expanded-row"
                            onClick={() => playPlaylist(pl)}
                          >
                            {art ? (
                              <img src={art} alt="" loading="lazy" />
                            ) : (
                              <div className="hud-queue-head-fallback" />
                            )}
                            <div className="hud-queue-meta">
                              <div className="hud-queue-title">{pl.title}</div>
                              <div className="hud-queue-artist">{pl.trackCount} треков</div>
                            </div>
                          </button>
                        )
                      })
                    )
                  ) : stageList.length === 0 ? (
                    <div className="hud-empty-note" style={{ textAlign: 'center', marginTop: 40 }}>
                      Очередь пуста
                    </div>
                  ) : (
                    stageList.slice(0, 30).map((item, i) => {
                      const actualIdx =
                        stageTab === 'upnext' && railUsingQueue && index >= 0 ? index + i : i
                      const isActive =
                        stageTab === 'upnext' && railUsingQueue
                          ? actualIdx === index
                          : track?.id === item.id
                      const art = coverUrl(item, '100x100')
                      return (
                        <button
                          type="button"
                          key={`${item.id}-${i}`}
                          className={`hud-expanded-row${isActive ? ' active' : ''}`}
                          onClick={() => {
                            if (stageTab === 'upnext' && railUsingQueue) jumpTo(actualIdx)
                            else playTracks(stageList, i)
                          }}
                        >
                          {art ? (
                            <img src={art} alt="" loading="lazy" />
                          ) : (
                            <div className="hud-queue-head-fallback" />
                          )}
                          <div className="hud-queue-meta">
                            <div className="hud-queue-title">{item.title}</div>
                            <div className="hud-queue-artist">{artistNames(item)}</div>
                          </div>
                          {isActive && <HudEqBars active={playing} />}
                        </button>
                      )
                    })
                  )}
                </div>
              </aside>

              <section className="hud-expanded-right">
                <HudSpectrum accentRgb={accentRgb} variant="stage" bassTargetRef={rootRef} />

                <div className="hud-hero-body">
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={track?.id ?? 'empty'}
                      className={`hud-hero-art-wrap${playing ? ' playing' : ''}`}
                      initial={{ opacity: 0, scale: 0.9, filter: 'blur(10px)' }}
                      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
                      exit={{ opacity: 0, scale: 0.94, filter: 'blur(8px)' }}
                      transition={SPRING_PANEL}
                    >
                      <div className="hud-hero-aura" aria-hidden="true" />
                      {heroCover ? (
                        <img src={heroCover} alt="" className="hud-hero-art" />
                      ) : (
                        <div className="hud-hero-art hud-hero-art-empty">
                          <WaveIcon size={44} />
                        </div>
                      )}
                    </motion.div>
                  </AnimatePresence>

                  <div className="hud-hero-meta">
                    <h2 className="hud-hero-title">
                      {track ? track.title : 'Нет активного трека'}
                    </h2>
                    <div className="hud-hero-artist">
                      {track ? artistNames(track) : 'Нажмите Поиск или запустите Мою волну'}
                    </div>
                    <div className="hud-hero-source">
                      <WaveIcon size={12} />
                      <span>{wave ? 'Моя волна' : 'Яндекс Музыка'}</span>
                    </div>
                  </div>
                </div>

                <div className="hud-hero-transport">
                  <div
                    className="hud-hero-scrub"
                    onClick={handleScrub}
                    role="slider"
                    aria-label="Перемотка"
                    aria-valuemin={0}
                    aria-valuemax={Math.round(duration || 0)}
                    aria-valuenow={Math.round(position || 0)}
                  >
                    <div className="hud-hero-scrub-track">
                      <div className="hud-hero-scrub-fill" style={{ width: `${progressPct}%` }}>
                        <span className="hud-hero-scrub-thumb" />
                      </div>
                    </div>
                  </div>
                  <div className="hud-hero-times">
                    <span>
                      {formatTime(position)} / {formatTime(duration)}
                    </span>
                    <span>{formatTime(duration)}</span>
                  </div>

                  <div className="hud-hero-controls">
                    <motion.button
                      type="button"
                      className={`hud-icon-btn${repeat !== 'off' ? ' active' : ''}`}
                      onClick={cycleRepeat}
                      title="Повтор"
                      whileTap={{ scale: 0.88 }}
                    >
                      {repeat === 'one' ? <RepeatOneIcon size={16} /> : <RepeatIcon size={16} />}
                    </motion.button>

                    <div className="hud-hero-center-btns">
                      <motion.button
                        type="button"
                        className={`hud-icon-btn${shuffle ? ' active' : ''}`}
                        onClick={toggleShuffle}
                        title="Перемешать"
                        whileTap={{ scale: 0.88 }}
                      >
                        <ShuffleIcon size={16} />
                      </motion.button>
                      <motion.button
                        type="button"
                        className="hud-icon-btn"
                        onClick={() => void previous()}
                        title="Предыдущий"
                        whileTap={{ scale: 0.88 }}
                      >
                        <PrevIcon size={18} />
                      </motion.button>
                      <motion.button
                        type="button"
                        className="hud-play-orb"
                        onClick={toggle}
                        title={playing ? 'Пауза' : 'Играть'}
                        whileHover={{ scale: 1.08 }}
                        whileTap={{ scale: 0.92 }}
                      >
                        {playing ? <PauseIcon size={21} /> : <PlayIcon size={21} />}
                      </motion.button>
                      <motion.button
                        type="button"
                        className="hud-icon-btn"
                        onClick={() => void next(true)}
                        title="Следующий"
                        whileTap={{ scale: 0.88 }}
                      >
                        <NextIcon size={18} />
                      </motion.button>
                      <motion.button
                        type="button"
                        className={`hud-icon-btn${isLiked ? ' liked' : ''}`}
                        onClick={() => track && void toggleLike(track)}
                        disabled={!track}
                        title="Нравится"
                        animate={isLiked ? { scale: [1, 1.25, 1] } : undefined}
                        whileTap={{ scale: 0.85 }}
                      >
                        <HeartIcon size={17} filled={isLiked} />
                      </motion.button>
                      <motion.button
                        type="button"
                        className="hud-icon-btn"
                        onClick={() => track && openPlaylistPicker(track)}
                        disabled={!track}
                        title="Добавить в плейлист"
                        whileTap={{ scale: 0.85 }}
                      >
                        <PlusSquareIcon size={16} />
                      </motion.button>
                    </div>

                    <div className="hud-hero-vol">
                      <motion.button
                        type="button"
                        className="hud-icon-btn"
                        onClick={toggleMute}
                        title="Громкость"
                        whileTap={{ scale: 0.88 }}
                      >
                        <VolumeIcon size={16} />
                      </motion.button>
                      <input
                        className="hud-vol-range wide"
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={volume}
                        onChange={(ev) => setVolume(Number(ev.target.value))}
                        aria-label="Громкость"
                      />
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}
