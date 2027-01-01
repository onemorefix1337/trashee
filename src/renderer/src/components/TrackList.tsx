import { memo, useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { Track } from '../../../shared/types'
import { artistNames, coverUrl, formatTime } from '../lib/cover'
import { isTauri, rustPreview } from '../lib/tauri-bridge'
import { openSimilar } from '../store/nav'
import { enqueueNext, toggleLike, usePlayer } from '../store/player'
import { useSettings } from '../store/settings'
import { showToast } from '../store/toast'
import ArtistLinks from './ArtistLinks'
import { MoreIcon } from './Icons'
import LikeButton from './LikeButton'
import TrackMenu, { type MenuPoint } from './TrackMenu'

const STAGGER_SECONDS = 0.028
const STAGGER_ROWS = 14

interface Props {
  tracks: Track[]
  onPlay: (index: number) => void
  /** Index of the track that is playing right now, when the list is the queue. */
  activeIndex?: number
  /** Rows collapse when they leave (the queue loses its first track as playback advances). */
  collapseOnExit?: boolean
  onRemove?: (index: number) => void
  onMoveUp?: (index: number) => void
  onReorder?: (from: number, to: number) => void
  /** Play a short snippet after dwelling with the pointer on a row. */
  enablePreview?: boolean
}

/** Animated bars on the cover of the playing track; they freeze while paused. */
function Equalizer(): JSX.Element {
  const playing = usePlayer((s) => s.playing)
  return (
    <div className={`eq${playing ? ' on' : ''}`} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </div>
  )
}

const Row = memo(function Row({
  track,
  index,
  active,
  collapseOnExit,
  onPlay,
  onRemove,
  onMoveUp,
  draggable,
  dragOver,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  previewing,
  onHoverEnter,
  onHoverLeave
}: {
  track: Track
  index: number
  active: boolean
  collapseOnExit: boolean
  onPlay: (i: number) => void
  onRemove?: (i: number) => void
  onMoveUp?: (i: number) => void
  draggable?: boolean
  dragOver?: boolean
  onDragStart?: (i: number) => void
  onDragOver?: (i: number) => void
  onDrop?: (i: number) => void
  onDragEnd?: () => void
  previewing?: boolean
  onHoverEnter?: (track: Track) => void
  onHoverLeave?: () => void
}): JSX.Element {
  const cover = coverUrl(track, '100x100')
  const [menu, setMenu] = useState<MenuPoint | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const density = useSettings((s) => s.listDensity)
  const dblAction = useSettings((s) => s.doubleClickTrackAction)
  const rowH = density === 'compact' ? 44 : density === 'comfortable' ? 68 : 56

  return (
    <motion.div
      className={`row${active ? ' active' : ''}${track.available ? '' : ' unavailable'}${dragOver ? ' drag-over' : ''}`}
      draggable={draggable}
      data-draggable={draggable ? 'true' : undefined}
      onDragStart={
        draggable
          ? (event) => {
              const de = event as unknown as DragEvent
              de.dataTransfer?.setData('text/plain', String(index))
              onDragStart?.(index)
            }
          : undefined
      }
      onDragOver={
        draggable
          ? (event) => {
              event.preventDefault()
              onDragOver?.(index)
            }
          : undefined
      }
      onDrop={
        draggable
          ? (event) => {
              event.preventDefault()
              onDrop?.(index)
            }
          : undefined
      }
      onDragEnd={draggable ? onDragEnd : undefined}
      onContextMenu={(event) => {
        event.preventDefault()
        setMenu({ x: event.clientX, y: event.clientY })
      }}
      initial={{ opacity: 0, y: 14, height: rowH }}
      animate={{ opacity: 1, y: 0, height: rowH }}
      exit={
        collapseOnExit
          ? { opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0, x: -24 }
          : undefined
      }
      transition={{
        type: 'spring',
        stiffness: 320,
        damping: 30,
        delay: Math.min(index, STAGGER_ROWS) * STAGGER_SECONDS
      }}
      whileTap={{ scale: 0.985 }}
      onPointerEnter={() => onHoverEnter?.(track)}
      onPointerLeave={() => onHoverLeave?.()}
      onClick={() => {
        onHoverLeave?.()
        onPlay(index)
      }}
      onDoubleClick={(event) => {
        if (dblAction === 'play') return
        event.stopPropagation()
        if (dblAction === 'queue') {
          enqueueNext([track])
          showToast(`Добавлено следующим: ${track.title}`)
        } else if (dblAction === 'like') {
          void toggleLike(track)
        } else if (dblAction === 'similar') {
          openSimilar({
            id: track.id,
            title: track.title,
            artist: artistNames(track),
            coverUri: track.coverUri
          })
        }
      }}
    >
      <div className="thumb">
        {cover && <img src={cover} alt="" loading="lazy" />}
        {active && <Equalizer />}
        {previewing && !active && (
          <span className="row-preview-badge" aria-label="Превью">
            ♪
          </span>
        )}
      </div>
      <div className="meta">
        <div className="title">
          {track.title}
          {track.version && <span className="version"> {track.version}</span>}
          {!track.available && (
            <span className="version" title="Заблокировано РКН, воспроизводится через зеркало">
              {' '}
              (зеркало)
            </span>
          )}
        </div>
        <div className="artist">
          <ArtistLinks artists={track.artists} />
        </div>
      </div>
      <div className="row-actions">
        {onMoveUp && index > 0 && (
          <button
            className="icon-btn row-queue-btn"
            aria-label="Поднять в очереди"
            title="Поднять выше"
            onClick={(event) => {
              event.stopPropagation()
              onMoveUp(index)
            }}
          >
            ↑
          </button>
        )}
        {onRemove && (
          <button
            className="icon-btn row-queue-btn"
            aria-label="Убрать из очереди"
            title="Убрать из очереди"
            onClick={(event) => {
              event.stopPropagation()
              onRemove(index)
            }}
          >
            ×
          </button>
        )}
        <LikeButton track={track} size={18} />
        <button
          className={`icon-btn row-more${menu ? ' open' : ''}`}
          aria-label="Ещё"
          aria-haspopup="menu"
          onClick={(event) => {
            event.stopPropagation()
            const box = event.currentTarget.getBoundingClientRect()
            setMenu({ x: box.left, y: box.bottom + 4 })
          }}
        >
          <MoreIcon size={18} />
        </button>
      </div>
      <div className="time">{formatTime(track.durationMs / 1000)}</div>
      <TrackMenu track={track} point={menu} onClose={closeMenu} />
    </motion.div>
  )
})

export default function TrackList({
  tracks,
  onPlay,
  activeIndex,
  collapseOnExit = false,
  onRemove,
  onMoveUp,
  onReorder,
  enablePreview = false
}: Props): JSX.Element {
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)
  const dragFromRef = useRef<number | null>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const previewTimerRef = useRef<number | null>(null)
  const previewActiveRef = useRef(false)

  const handleDragStart = useCallback((i: number) => {
    dragFromRef.current = i
    setDragFrom(i)
    setDragOver(i)
  }, [])

  const handleDragOver = useCallback((i: number) => {
    setDragOver(i)
  }, [])

  const handleDrop = useCallback(
    (to: number) => {
      const from = dragFromRef.current
      if (from !== null && from !== to) {
        onReorder?.(from, to)
      }
      dragFromRef.current = null
      setDragFrom(null)
      setDragOver(null)
    },
    [onReorder]
  )

  const handleDragEnd = useCallback(() => {
    dragFromRef.current = null
    setDragFrom(null)
    setDragOver(null)
  }, [])

  const stopPreview = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current)
      previewTimerRef.current = null
    }
    if (previewActiveRef.current) {
      previewActiveRef.current = false
      setPreviewId(null)
      if (isTauri) void rustPreview.stop().catch(() => {})
    }
  }, [])

  const startPreviewHover = useCallback(
    (track: Track) => {
      if (!enablePreview || !isTauri || !track.available) return
      stopPreview()
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null
        previewActiveRef.current = true
        setPreviewId(track.id)
        void rustPreview.start(track.id, track.durationMs).catch(() => {})
      }, 420)
    },
    [enablePreview, stopPreview]
  )

  useEffect(() => stopPreview, [stopPreview])
  // The same track can be queued twice, so keys carry the occurrence number.
  const items = useMemo(() => {
    const seen = new Map<string, number>()
    return tracks.map((track, index) => {
      const occurrence = seen.get(track.id) ?? 0
      seen.set(track.id, occurrence + 1)
      return { track, index, key: `${track.id}#${occurrence}` }
    })
  }, [tracks])

  return (
    <div className="track-list">
      <AnimatePresence initial>
        {items.map(({ track, index, key }) => (
          <Row
            key={key}
            track={track}
            index={index}
            active={index === activeIndex}
            collapseOnExit={collapseOnExit}
            onPlay={onPlay}
            onRemove={onRemove}
            onMoveUp={onMoveUp}
            draggable={Boolean(onReorder)}
            dragOver={dragOver === index && dragFrom !== null && dragFrom !== index}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            onDragEnd={handleDragEnd}
            previewing={previewId === track.id}
            onHoverEnter={enablePreview && index !== activeIndex ? startPreviewHover : undefined}
            onHoverLeave={enablePreview ? stopPreview : undefined}
          />
        ))}
      </AnimatePresence>
    </div>
  )
}
