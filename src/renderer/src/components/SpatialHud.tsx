import { useEffect, useMemo, useRef, useState, type JSX, type MouseEvent } from 'react'
import { motion } from 'motion/react'
import type { Account, Track } from '../../../shared/types'
import { artistNames, coverUrl, formatTime } from '../lib/cover'
import { navigate } from '../store/nav'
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
import { setUiMode } from '../store/uiMode'
import {
  GearIcon,
  HeartIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  RepeatIcon,
  RepeatOneIcon,
  SearchIcon,
  ShuffleIcon,
  VolumeIcon,
  WaveIcon
} from './Icons'
import '../assets/hud.css'

const CLOCK_TICK_MS = 15_000
const SEARCH_DEBOUNCE_MS = 240

const SPRING_PANEL = { type: 'spring', stiffness: 280, damping: 24, mass: 0.9 } as const
const SPRING_FAST = { type: 'spring', stiffness: 360, damping: 26 } as const

function formatClock(now: Date): { date: string; time: string } {
  const date = now.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  })
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  return { date, time: `${hh}:${mm}` }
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

  const [now, setNow] = useState(() => new Date())
  const [query, setQuery] = useState('')
  const [liked, setLiked] = useState<Track[]>([])
  const [results, setResults] = useState<Track[]>([])
  const [searching, setSearching] = useState(false)
  const prevVolumeRef = useRef(1)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    if (!overlay) return
    const timer = setTimeout(() => searchInputRef.current?.focus(), 60)
    return () => clearTimeout(timer)
  }, [overlay])

  useEffect(() => {
    let stale = false
    void window.api
      .liked()
      .then((items) => {
        if (!stale) setLiked(items)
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

  const backdropCover = coverUrl(track ?? railList[0], '400x400')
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
    if (overlay && onRequestClose) {
      onRequestClose()
      return
    }
    navigate({ page: 'settings' })
    setUiMode('classic')
  }

  const handleBackdropClick = (ev: MouseEvent<HTMLDivElement>): void => {
    if (!overlay || !onRequestClose) return
    if (ev.target === ev.currentTarget) {
      onRequestClose()
    }
  }

  return (
    <motion.div
      className={`hud-root${overlay ? ' hud-overlay' : ''}`}
      onClick={handleBackdropClick}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
    >
      {!overlay && backdropCover && (
        <div
          className="hud-backdrop"
          style={{ backgroundImage: `url("${backdropCover}")` }}
          aria-hidden="true"
        />
      )}
      {!overlay && <div className="hud-vignette" aria-hidden="true" />}

      <header className="hud-topbar" onClick={handleBackdropClick}>
        <motion.div
          className="hud-clock-wrap"
          initial={{ opacity: 0, y: -26, scale: 0.9, filter: 'blur(14px)' }}
          animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, y: -18, scale: 0.94, filter: 'blur(10px)' }}
          transition={SPRING_PANEL}
        >
          <span className="hud-date">{date}</span>
          <span className="hud-clock">{time}</span>
        </motion.div>
        <motion.div
          className="hud-top-actions"
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ ...SPRING_FAST, delay: 0.04 }}
        >
          {overlay ? (
            <button
              className="hud-pill-btn"
              onClick={onRequestClose}
              title={`Скрыть (${hotkey} или Esc)`}
            >
              Скрыть ({hotkey})
            </button>
          ) : (
            <>
              <button
                className="hud-pill-btn"
                onClick={() => setUiMode('classic')}
                title="Вернуться в обычный интерфейс"
              >
                Обычный вид
              </button>
              <button
                className="hud-pill-btn"
                onClick={openClassicSettings}
                title="Настройки"
                aria-label="Настройки"
              >
                <GearIcon size={15} />
              </button>
            </>
          )}
        </motion.div>
      </header>

      <div className="hud-stage" onClick={handleBackdropClick}>
        <motion.aside
          className="hud-glass hud-queue-rail"
          aria-label="Очередь"
          style={{ transformPerspective: 1100 }}
          initial={{ opacity: 0, x: -56, rotateY: 24, scale: 0.94, filter: 'blur(14px)' }}
          animate={{ opacity: 1, x: 0, rotateY: 9, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, x: -40, rotateY: 18, scale: 0.94, filter: 'blur(10px)' }}
          whileHover={{ rotateY: 2 }}
          transition={{ ...SPRING_PANEL, delay: 0.03 }}
        >
          <div className="hud-queue-head">
            {coverUrl(track ?? railList[0], '100x100') ? (
              <img src={coverUrl(track ?? railList[0], '100x100') ?? ''} alt="" />
            ) : (
              <div className="hud-queue-head-fallback" />
            )}
            <div style={{ minWidth: 0 }}>
              <div className="hud-queue-head-title">
                {railUsingQueue ? 'Continue Playing' : 'Любимые треки'}
              </div>
              <div className="hud-queue-head-sub">
                {railUsingQueue
                  ? wave
                    ? 'из Моей волны'
                    : `${queue.length} в очереди`
                  : `${account.login} · быстрый старт`}
              </div>
            </div>
          </div>

          <div className="hud-queue-list">
            {railList.length === 0 ? (
              <motion.button
                className="hud-queue-item active"
                onClick={() => void startWave()}
                style={{ justifyContent: 'center', marginTop: 12 }}
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.97 }}
              >
                Запустить Мою волну
              </motion.button>
            ) : (
              railList.slice(0, 30).map((item, i) => {
                const isActive = railUsingQueue ? i === index : track?.id === item.id
                const art = coverUrl(item, '100x100')
                return (
                  <motion.button
                    key={`${item.id}-${i}`}
                    className={`hud-queue-item${isActive ? ' active' : ''}`}
                    onClick={() => {
                      if (railUsingQueue) {
                        jumpTo(i)
                      } else {
                        playTracks(railList, i)
                      }
                    }}
                    initial={{ opacity: 0, x: -12 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.22, delay: Math.min(i, 10) * 0.025 }}
                    whileHover={{ x: 3 }}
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
                  </motion.button>
                )
              })
            )}
          </div>
        </motion.aside>

        <section className="hud-center">
          <motion.div
            className="hud-glass hud-results-card"
            initial={{ opacity: 0, y: 20, scale: 0.91, filter: 'blur(16px)' }}
            animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: 14, scale: 0.94, filter: 'blur(12px)' }}
            transition={{ ...SPRING_PANEL, delay: 0.05 }}
          >
            <div>
              <div className="hud-section-title">
                <span>{query.trim() ? 'Top Results' : 'Любимое'}</span>
                {searching && (
                  <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)' }}>Поиск…</span>
                )}
              </div>
              {displayedTracks.length === 0 ? (
                <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.55)', padding: '18px 0' }}>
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
                        key={item.id}
                        className={`hud-tile${active ? ' active' : ''}`}
                        onClick={() => playTracks(displayedTracks, i)}
                        title={`${item.title} — ${artistNames(item)}`}
                        initial={{ opacity: 0, y: 12, scale: 0.9 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={{ ...SPRING_FAST, delay: 0.08 + i * 0.03 }}
                        whileHover={{ y: -4, scale: 1.03 }}
                        whileTap={{ scale: 0.96 }}
                      >
                        <div className="hud-tile-art">
                          {art && <img src={art} alt="" loading="lazy" />}
                        </div>
                        <div className="hud-tile-title">{item.title}</div>
                        <div className="hud-tile-sub">{artistNames(item)}</div>
                      </motion.button>
                    )
                  })}
                </div>
              )}
            </div>

            {artists.length > 0 && (
              <div>
                <div className="hud-section-title">
                  <span>Artists</span>
                </div>
                <div className="hud-artists-row">
                  {artists.map((artist, i) => (
                    <motion.button
                      key={artist.id}
                      className="hud-artist-chip"
                      onClick={() => updateQuery(artist.name)}
                      title={artist.name}
                      initial={{ opacity: 0, scale: 0.85 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{ ...SPRING_FAST, delay: 0.14 + i * 0.025 }}
                      whileHover={{ scale: 1.08 }}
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
            initial={{ opacity: 0, y: 24, scale: 0.94, filter: 'blur(12px)' }}
            animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: 16, scale: 0.95, filter: 'blur(8px)' }}
            transition={{ ...SPRING_PANEL, delay: 0.08 }}
          >
            <SearchIcon size={17} />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(ev) => updateQuery(ev.target.value)}
              placeholder="Поиск треков и артистов…"
              aria-label="Поиск"
            />
            {query && (
              <button
                className="hud-icon-btn"
                onClick={() => updateQuery('')}
                title="Очистить"
                aria-label="Очистить поиск"
              >
                ×
              </button>
            )}
          </motion.div>

          <motion.div
            className="hud-glass hud-dock"
            initial={{ opacity: 0, y: 32, scale: 0.93, filter: 'blur(14px)' }}
            animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: 22, scale: 0.95, filter: 'blur(10px)' }}
            transition={{ ...SPRING_PANEL, delay: 0.1 }}
          >
            <div className="hud-dock-controls">
              <motion.button
                className="hud-wave-orb"
                onClick={() => void startWave()}
                title="Запустить Мою волну"
                aria-label="Моя волна"
                whileHover={{ scale: 1.1 }}
                whileTap={{ scale: 0.92 }}
              >
                <WaveIcon size={16} />
              </motion.button>
              <motion.button
                className="hud-icon-btn"
                onClick={() => void previous()}
                title="Предыдущий"
                aria-label="Предыдущий"
                whileTap={{ scale: 0.88 }}
              >
                <PrevIcon size={16} />
              </motion.button>
              <motion.button
                className="hud-icon-btn"
                onClick={toggle}
                title={playing ? 'Пауза' : 'Играть'}
                aria-label={playing ? 'Пауза' : 'Играть'}
                whileTap={{ scale: 0.88 }}
              >
                {playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
              </motion.button>
              <motion.button
                className="hud-icon-btn"
                onClick={() => void next(true)}
                title="Следующий"
                aria-label="Следующий"
                whileTap={{ scale: 0.88 }}
              >
                <NextIcon size={16} />
              </motion.button>
              <motion.button
                className={`hud-icon-btn${repeat !== 'off' ? ' active' : ''}`}
                onClick={cycleRepeat}
                title="Повтор"
                aria-label="Повтор"
                whileTap={{ scale: 0.88 }}
              >
                {repeat === 'one' ? <RepeatOneIcon size={16} /> : <RepeatIcon size={16} />}
              </motion.button>
            </div>

            <div className="hud-dock-track">
              {coverUrl(track, '100x100') ? (
                <img src={coverUrl(track, '100x100') ?? ''} alt="" />
              ) : (
                <div className="hud-queue-head-fallback" style={{ width: 40, height: 40 }} />
              )}
              <div className="hud-dock-meta">
                <div className="hud-dock-title">{track ? track.title : 'Выберите трек'}</div>
                <div className="hud-dock-sub">
                  <span>{track ? artistNames(track) : 'trashee Spatial HUD'}</span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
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
                className={`hud-icon-btn${isLiked ? ' active' : ''}`}
                onClick={() => track && void toggleLike(track)}
                disabled={!track}
                title="Нравится"
                aria-label="Нравится"
                whileTap={{ scale: 0.85 }}
              >
                <HeartIcon size={16} filled={isLiked} />
              </motion.button>
              <motion.button
                className={`hud-icon-btn${shuffle ? ' active' : ''}`}
                onClick={toggleShuffle}
                title="Перемешать"
                aria-label="Перемешать"
                whileTap={{ scale: 0.88 }}
              >
                <ShuffleIcon size={16} />
              </motion.button>
              <motion.button
                className="hud-icon-btn"
                onClick={toggleMute}
                title="Громкость"
                aria-label="Громкость"
                whileTap={{ scale: 0.88 }}
              >
                <VolumeIcon size={16} />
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
            </div>
          </motion.div>
        </section>
      </div>
    </motion.div>
  )
}
