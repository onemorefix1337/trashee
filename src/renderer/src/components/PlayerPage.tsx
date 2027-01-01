import { useEffect, useRef, useState, type JSX, type MouseEvent } from 'react'
import { AnimatePresence, motion, useMotionValue, useSpring } from 'motion/react'
import type { Track } from '../../../shared/types'
import { artistNames, coverUrl, formatTime } from '../lib/cover'
import { useRichBlur } from '../lib/motion'
import { isTauri, rustAudio, rustHud, rustStats, type ResumeState } from '../lib/tauri-bridge'
import { useSettings } from '../store/settings'
import { HUD_REQUESTED_VIEW_KEY, setUiMode } from '../store/uiMode'
import { openCollection, openSimilar } from '../store/nav'
import { openPlaylistPicker } from '../store/picker'
import {
  clearHistory,
  clearUpcoming,
  currentTrack,
  cycleRepeat,
  dislikeCurrent,
  jumpTo,
  moveInQueue,
  next,
  playFromHistory,
  previous,
  removeFromQueue,
  restoreResume,
  returnToWave,
  seek,
  setVolume,
  startWave,
  toggle,
  toggleShuffle,
  usePlayer
} from '../store/player'
import {
  NextIcon,
  PauseIcon,
  PlayIcon,
  PlaylistIcon,
  PrevIcon,
  RepeatIcon,
  RepeatOneIcon,
  ShuffleIcon,
  SimilarIcon,
  ThumbDownIcon,
  VolumeIcon,
  WaveIcon,
  BypassIcon
} from './Icons'
import ArtistLinks from './ArtistLinks'
import LikeButton from './LikeButton'
import LyricsPanel from './LyricsPanel'
import SeekBar from './SeekBar'
import DevicesButton from './DevicesButton'
import SleepButton from './SleepButton'
import Segmented from './Segmented'
import TrackList from './TrackList'

const TILT_DEGREES = 14
const TILT_SPRING = { stiffness: 140, damping: 14 }

type Panel = 'queue' | 'lyrics' | 'history'

const PANEL_OPTIONS: { value: Panel; label: string }[] = [
  { value: 'queue', label: 'Дальше' },
  { value: 'lyrics', label: 'Текст' },
  { value: 'history', label: 'История' }
]

const bassScaleFallback = 1

/** Cover with configurable animation (static / vinyl spin / bass pulse / 3D tilt). */
function Cover({
  track,
  playing,
  onOpenLyrics
}: {
  track: Track
  playing: boolean
  onOpenLyrics: () => void
}): JSX.Element {
  const richBlur = useRichBlur()
  const coverAnim = useSettings((s) => s.coverAnim)
  const doubleClickCoverAction = useSettings((s) => s.doubleClickCoverAction)
  const tiltX = useSpring(useMotionValue(0), TILT_SPRING)
  const tiltY = useSpring(useMotionValue(0), TILT_SPRING)
  const bassScale = useMotionValue(bassScaleFallback)
  const src = coverUrl(track, '600x600')

  useEffect(() => {
    if (!isTauri || coverAnim !== 'bass' || !playing) {
      bassScale.set(1)
      return
    }
    let last = 0
    const off = rustAudio.onSpectrum((bars) => {
      const now = performance.now()
      if (now - last < 48) return
      last = now
      let sum = 0
      const count = Math.min(8, bars.length)
      for (let i = 0; i < count; i++) sum += bars[i] ?? 0
      const energy = count > 0 ? sum / count / 255 : 0
      bassScale.set(1 + energy * 0.08)
    })
    void rustAudio.setVisualizerActive(true)
    return () => {
      off()
      bassScale.set(1)
    }
  }, [coverAnim, playing, bassScale])

  const onMove = (event: MouseEvent<HTMLDivElement>): void => {
    if (coverAnim !== 'tilt') return
    const box = event.currentTarget.getBoundingClientRect()
    tiltY.set(((event.clientX - box.left) / box.width - 0.5) * TILT_DEGREES)
    tiltX.set(-((event.clientY - box.top) / box.height - 0.5) * TILT_DEGREES)
  }
  const onLeave = (): void => {
    tiltX.set(0)
    tiltY.set(0)
  }

  const handleDoubleClick = (): void => {
    if (doubleClickCoverAction === 'toggle') toggle()
    else if (doubleClickCoverAction === 'lyrics') onOpenLyrics()
    else if (doubleClickCoverAction === 'ambient') {
      try {
        localStorage.setItem(HUD_REQUESTED_VIEW_KEY, 'stage')
      } catch {
        /* ignore */
      }
      if (isTauri) void rustHud.openFromMain()
      else setUiMode('hud')
    } else if (doubleClickCoverAction === 'quote') onOpenLyrics()
  }

  return (
    <div
      className="cover-stage"
      onMouseMove={onMove}
      onMouseLeave={onLeave}
      onDoubleClick={handleDoubleClick}
    >
      <motion.div
        className={`cover${playing ? ' live' : ''} anim-${coverAnim}`}
        style={
          coverAnim === 'tilt'
            ? { rotateX: tiltX, rotateY: tiltY }
            : coverAnim === 'bass'
              ? { scale: bassScale }
              : undefined
        }
        animate={coverAnim === 'bass' ? undefined : { scale: playing ? 1 : 0.9 }}
        transition={{ type: 'spring', stiffness: 170, damping: 17 }}
      >
        <AnimatePresence initial={false}>
          {src ? (
            <motion.img
              key={track.id}
              src={src}
              alt=""
              initial={
                richBlur
                  ? { opacity: 0, scale: 1.18, filter: 'blur(20px)' }
                  : { opacity: 0, scale: 1.14 }
              }
              animate={
                richBlur ? { opacity: 1, scale: 1, filter: 'blur(0px)' } : { opacity: 1, scale: 1 }
              }
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.65, ease: [0.2, 0.8, 0.2, 1] }}
            />
          ) : (
            <div key="empty" className="cover-empty" />
          )}
        </AnimatePresence>
        <div className="cover-sheen" />
      </motion.div>
    </div>
  )
}

const iconButton = {
  whileHover: { scale: 1.14 },
  whileTap: { scale: 0.84 }
}

function PlayerSeekRow(): JSX.Element {
  const position = usePlayer((s) => s.position)
  const duration = usePlayer((s) => s.duration)
  return (
    <div className="seek">
      <span className="time">{formatTime(position)}</span>
      <SeekBar
        value={position}
        max={duration}
        step={0.5}
        smooth
        label="Перемотка"
        onChange={seek}
      />
      <span className="time">{formatTime(duration)}</span>
    </div>
  )
}

export default function PlayerPage(): JSX.Element {
  const richBlur = useRichBlur()
  const [panel, setPanel] = useState<Panel>('queue')
  const queueSection = useRef<HTMLElement>(null)
  const scrollToLyrics = useRef(false)
  const track = usePlayer(currentTrack)
  const queue = usePlayer((s) => s.queue)
  const history = usePlayer((s) => s.history)
  const index = usePlayer((s) => s.index)
  const playing = usePlayer((s) => s.playing)
  const loading = usePlayer((s) => s.loading)
  const volume = usePlayer((s) => s.volume)
  const shuffle = usePlayer((s) => s.shuffle)
  const repeat = usePlayer((s) => s.repeat)
  const wave = usePlayer((s) => s.wave !== null)
  const isBypassed = usePlayer((s) => s.isBypassed)
  const error = usePlayer((s) => s.error)
  const hiddenActions = useSettings((s) => s.playerHiddenActions)
  const showAction = (id: (typeof hiddenActions)[number]): boolean => !hiddenActions.includes(id)
  const [savedResume, setSavedResume] = useState<ResumeState | null>(null)

  useEffect(() => {
    if (!isTauri || track) return
    let cancelled = false
    void rustStats
      .loadResume()
      .then((res) => {
        if (!cancelled && res && res.queue.length > 0 && res.index >= 0) {
          setSavedResume(res)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [track])

  if (!track) {
    const resumeTrack = savedResume ? savedResume.queue[savedResume.index] : null
    return (
      <div className="empty-player">
        <div className={`wave-hero${loading ? ' loading' : ''}`}>
          <span className="ring r1" />
          <span className="ring r2" />
          <span className="ring r3" />
          <motion.button
            className="wave-start"
            onClick={() => void startWave()}
            disabled={loading}
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            whileHover={{ scale: 1.06 }}
            whileTap={{ scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 220, damping: 16 }}
          >
            <WaveIcon size={28} />
            <span>{loading ? 'Запускаю…' : 'Моя волна'}</span>
          </motion.button>
        </div>
        <motion.p
          className="muted"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 }}
        >
          Бесконечное радио по твоим вкусам. Или найди трек через поиск.
        </motion.p>
        {resumeTrack && (
          <motion.button
            type="button"
            className="resume-pill-btn"
            onClick={() => void restoreResume()}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.38 }}
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.97 }}
          >
            <PlayIcon size={14} />
            <span>
              Продолжить: {resumeTrack.title}
              {resumeTrack.artists.length > 0 ? ` — ${artistNames(resumeTrack)}` : ''}
            </span>
          </motion.button>
        )}
        <AnimatePresence>
          {error && (
            <motion.p
              className="error"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
            >
              {error}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    )
  }

  const upcoming = queue.slice(index + 1)
  const album = track.albums.find((candidate) => candidate.id)

  return (
    <div className="player-page">
      <section className="now">
        <Cover
          track={track}
          playing={playing}
          onOpenLyrics={() => {
            setPanel('lyrics')
            queueSection.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
          }}
        />

        <div className="controls-col">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={track.id}
              className="heading"
              initial={
                richBlur ? { opacity: 0, y: 16, filter: 'blur(8px)' } : { opacity: 0, y: 16 }
              }
              animate={richBlur ? { opacity: 1, y: 0, filter: 'blur(0px)' } : { opacity: 1, y: 0 }}
              exit={richBlur ? { opacity: 0, y: -12, filter: 'blur(6px)' } : { opacity: 0, y: -12 }}
              transition={{ duration: 0.3, ease: [0.2, 0.8, 0.2, 1] }}
            >
              <div className="player-badges">
                {wave ? (
                  <span className="badge">Моя волна</span>
                ) : (
                  <button
                    className="badge wave-return"
                    onClick={() => void returnToWave()}
                    disabled={loading}
                  >
                    <WaveIcon size={13} /> Вернуться на Мою волну
                  </button>
                )}
                {isBypassed && (
                  <span
                    className="badge bypass-badge"
                    title="Воспроизводится оригинальный поток через обход РКН"
                  >
                    <BypassIcon size={12} /> РКН Bypass
                  </span>
                )}
              </div>
              <h2 className="track-title">
                {track.title}
                {track.version && <span className="version"> {track.version}</span>}
              </h2>
              <div className="track-artist">
                <ArtistLinks artists={track.artists} />
              </div>
              {album && (
                <div className="track-album">
                  Альбом:{' '}
                  <button
                    className="link"
                    onClick={() => openCollection({ type: 'album', id: album.id })}
                  >
                    {album.title}
                    {album.year ? ` · ${album.year}` : ''}
                  </button>
                </div>
              )}
            </motion.div>
          </AnimatePresence>

          <PlayerSeekRow />

          <div className="transport">
            <motion.button
              className={`icon-btn${shuffle ? ' on' : ''}`}
              onClick={toggleShuffle}
              aria-label="Перемешать"
              disabled={wave}
              {...iconButton}
            >
              <ShuffleIcon />
            </motion.button>
            <motion.button
              className="icon-btn"
              onClick={() => void previous()}
              aria-label="Предыдущий"
              whileHover={iconButton.whileHover}
              whileTap={{ scale: 0.84, x: -4 }}
            >
              <PrevIcon size={24} />
            </motion.button>
            <motion.button
              className={`play${playing ? ' live' : ''}`}
              onClick={toggle}
              aria-label={playing ? 'Пауза' : 'Играть'}
              whileHover={{ scale: 1.08 }}
              whileTap={{ scale: 0.9 }}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={playing || loading ? 'pause' : 'play'}
                  className="swap"
                  initial={{ scale: 0.3, opacity: 0, rotate: -70 }}
                  animate={{ scale: 1, opacity: 1, rotate: 0 }}
                  exit={{ scale: 0.3, opacity: 0, rotate: 70 }}
                  transition={{ duration: 0.16 }}
                >
                  {playing || loading ? <PauseIcon size={26} /> : <PlayIcon size={26} />}
                </motion.span>
              </AnimatePresence>
            </motion.button>
            <motion.button
              className="icon-btn"
              onClick={() => void next()}
              aria-label="Следующий"
              whileHover={iconButton.whileHover}
              whileTap={{ scale: 0.84, x: 4 }}
            >
              <NextIcon size={24} />
            </motion.button>
            <motion.button
              className={`icon-btn${repeat !== 'off' ? ' on' : ''}`}
              onClick={cycleRepeat}
              aria-label="Повтор"
              {...iconButton}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={repeat}
                  className="swap"
                  initial={{ scale: 0.5, opacity: 0, rotate: -90 }}
                  animate={{ scale: 1, opacity: 1, rotate: 0 }}
                  exit={{ scale: 0.5, opacity: 0, rotate: 90 }}
                  transition={{ duration: 0.14 }}
                >
                  {repeat === 'one' ? <RepeatOneIcon /> : <RepeatIcon />}
                </motion.span>
              </AnimatePresence>
            </motion.button>
          </div>

          <div className="extras">
            {showAction('like') && <LikeButton track={track} />}
            {showAction('playlist') && (
              <motion.button
                className="icon-btn"
                onClick={() => openPlaylistPicker(track)}
                aria-label="Добавить в плейлист"
                title="Добавить в плейлист"
                {...iconButton}
              >
                <PlaylistIcon size={20} />
              </motion.button>
            )}
            {showAction('dislike') && (
              <motion.button
                className="icon-btn"
                onClick={() => void dislikeCurrent()}
                aria-label="Не нравится"
                title="Не нравится: пропустить и больше не показывать (D)"
                {...iconButton}
              >
                <ThumbDownIcon size={20} />
              </motion.button>
            )}
            {showAction('similar') && (
              <motion.button
                className="chip"
                onClick={() =>
                  openSimilar({
                    id: track.id,
                    title: track.title,
                    artist: artistNames(track),
                    coverUri: track.coverUri
                  })
                }
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.93 }}
              >
                <SimilarIcon size={16} /> Похожие
              </motion.button>
            )}
            {showAction('sleep') && <SleepButton />}
            {showAction('devices') && <DevicesButton />}
            <label className="volume">
              <VolumeIcon size={18} />
              <SeekBar value={volume} max={1} label="Громкость" onChange={setVolume} />
            </label>
          </div>

          <AnimatePresence>
            {error && (
              <motion.p
                className="error"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
              >
                {error}
              </motion.p>
            )}
          </AnimatePresence>
        </div>
      </section>

      <motion.section
        ref={queueSection}
        className="queue"
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.15, duration: 0.4 }}
      >
        <div className="panel-tabs">
          <Segmented
            label="Что показать"
            options={PANEL_OPTIONS}
            value={panel}
            onChange={(value) => {
              setPanel(value)
              // The lyrics sit below the cover; they are scrolled into view once the tab has swapped.
              scrollToLyrics.current = value === 'lyrics'
            }}
          />
          {panel === 'queue' && upcoming.length > 0 && (
            <button className="chip" onClick={clearUpcoming} title="Очистить следующие треки">
              Очистить
            </button>
          )}
          {panel === 'history' && history.length > 0 && (
            <button className="chip" onClick={clearHistory} title="Очистить историю прослушивания">
              Очистить
            </button>
          )}
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={panel}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            onAnimationComplete={() => {
              if (!scrollToLyrics.current) return
              scrollToLyrics.current = false
              queueSection.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
            }}
          >
            {panel === 'lyrics' ? (
              <LyricsPanel track={track} />
            ) : panel === 'history' ? (
              history.length === 0 ? (
                <p className="muted">История пуста</p>
              ) : (
                <TrackList tracks={history} onPlay={(i) => void playFromHistory(i)} enablePreview />
              )
            ) : upcoming.length === 0 ? (
              <p className="muted">Очередь пуста</p>
            ) : (
              <TrackList
                tracks={upcoming}
                collapseOnExit
                onPlay={(i) => jumpTo(index + 1 + i)}
                onMoveUp={(i) => moveInQueue(index + 1 + i, index + i)}
                onReorder={(from, to) => moveInQueue(index + 1 + from, index + 1 + to)}
                onRemove={(i) => removeFromQueue(index + 1 + i)}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </motion.section>
    </div>
  )
}
