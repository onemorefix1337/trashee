import { useEffect, useMemo, useRef, useState, type JSX, type MouseEvent } from 'react'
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

export default function SpatialHud({ account }: { account: Account }): JSX.Element {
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

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS)
    return () => clearInterval(id)
  }, [])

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
    navigate({ page: 'settings' })
    setUiMode('classic')
  }

  return (
    <div className="hud-root">
      {backdropCover && (
        <div
          className="hud-backdrop"
          style={{ backgroundImage: `url("${backdropCover}")` }}
          aria-hidden="true"
        />
      )}
      <div className="hud-vignette" aria-hidden="true" />

      <header className="hud-topbar">
        <div className="hud-clock-wrap">
          <span className="hud-date">{date}</span>
          <span className="hud-clock">{time}</span>
        </div>
        <div className="hud-top-actions">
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
        </div>
      </header>

      <div className="hud-stage">
        <aside className="hud-glass hud-queue-rail" aria-label="Очередь">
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
              <button
                className="hud-queue-item active"
                onClick={() => void startWave()}
                style={{ justifyContent: 'center', marginTop: 12 }}
              >
                Запустить Мою волну
              </button>
            ) : (
              railList.slice(0, 30).map((item, i) => {
                const isActive = railUsingQueue ? i === index : track?.id === item.id
                const art = coverUrl(item, '100x100')
                return (
                  <button
                    key={`${item.id}-${i}`}
                    className={`hud-queue-item${isActive ? ' active' : ''}`}
                    onClick={() => {
                      if (railUsingQueue) {
                        jumpTo(i)
                      } else {
                        playTracks(railList, i)
                      }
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
                  </button>
                )
              })
            )}
          </div>
        </aside>

        <section className="hud-center">
          <div className="hud-glass hud-results-card">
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
                      <button
                        key={item.id}
                        className={`hud-tile${active ? ' active' : ''}`}
                        onClick={() => playTracks(displayedTracks, i)}
                        title={`${item.title} — ${artistNames(item)}`}
                      >
                        <div className="hud-tile-art">
                          {art && <img src={art} alt="" loading="lazy" />}
                        </div>
                        <div className="hud-tile-title">{item.title}</div>
                        <div className="hud-tile-sub">{artistNames(item)}</div>
                      </button>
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
                  {artists.map((artist) => (
                    <button
                      key={artist.id}
                      className="hud-artist-chip"
                      onClick={() => updateQuery(artist.name)}
                      title={artist.name}
                    >
                      <div className="hud-artist-avatar">
                        {artist.cover && <img src={artist.cover} alt="" loading="lazy" />}
                      </div>
                      <span className="hud-artist-name">{artist.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="hud-glass hud-search-pill">
            <SearchIcon size={17} />
            <input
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
          </div>

          <div className="hud-glass hud-dock">
            <div className="hud-dock-controls">
              <button
                className="hud-wave-orb"
                onClick={() => void startWave()}
                title="Запустить Мою волну"
                aria-label="Моя волна"
              >
                <WaveIcon size={16} />
              </button>
              <button
                className="hud-icon-btn"
                onClick={() => void previous()}
                title="Предыдущий"
                aria-label="Предыдущий"
              >
                <PrevIcon size={16} />
              </button>
              <button
                className="hud-icon-btn"
                onClick={toggle}
                title={playing ? 'Пауза' : 'Играть'}
                aria-label={playing ? 'Пауза' : 'Играть'}
              >
                {playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
              </button>
              <button
                className="hud-icon-btn"
                onClick={() => void next(true)}
                title="Следующий"
                aria-label="Следующий"
              >
                <NextIcon size={16} />
              </button>
              <button
                className={`hud-icon-btn${repeat !== 'off' ? ' active' : ''}`}
                onClick={cycleRepeat}
                title="Повтор"
                aria-label="Повтор"
              >
                {repeat === 'one' ? <RepeatOneIcon size={16} /> : <RepeatIcon size={16} />}
              </button>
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
              <button
                className={`hud-icon-btn${isLiked ? ' active' : ''}`}
                onClick={() => track && void toggleLike(track)}
                disabled={!track}
                title="Нравится"
                aria-label="Нравится"
              >
                <HeartIcon size={16} filled={isLiked} />
              </button>
              <button
                className={`hud-icon-btn${shuffle ? ' active' : ''}`}
                onClick={toggleShuffle}
                title="Перемешать"
                aria-label="Перемешать"
              >
                <ShuffleIcon size={16} />
              </button>
              <button
                className="hud-icon-btn"
                onClick={toggleMute}
                title="Громкость"
                aria-label="Громкость"
              >
                <VolumeIcon size={16} />
              </button>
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
          </div>
        </section>
      </div>
    </div>
  )
}
