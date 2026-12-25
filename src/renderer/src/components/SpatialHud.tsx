import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type MouseEvent
} from 'react'
import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { activeLine, LYRIC_LEAD_SECONDS } from '../../../shared/lrc'
import type { Account, Lyrics, PlaylistInfo, Track } from '../../../shared/types'
import { artistNames, coverUrl, dominantColor, formatTime, type Rgb } from '../lib/cover'
import { cachedLyrics, subscribeLyrics } from '../lib/lyrics'
import { useRichBlur } from '../lib/motion'
import { isTauri, rustHud, rustWhisper } from '../lib/tauri-bridge'
import { WHISPER_TIERS } from '../../../shared/whisper'
import { playUiSound } from '../lib/ui-sounds'
import { navigate } from '../store/nav'
import { HUD_REQUESTED_VIEW_KEY } from '../store/uiMode'
import FallbackStatusPill from './FallbackStatusPill'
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
import { useSettings } from '../store/settings'
import { setUiMode } from '../store/uiMode'
import HudSpectrum from './HudSpectrum'
import {
  GearIcon,
  HeartIcon,
  MonitorScreenIcon,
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
const IDLE_DIM_MS = 4500
const DEFAULT_HUD_ACCENT: Rgb = [192, 132, 252]
export { HUD_REQUESTED_VIEW_KEY }

const SPRING_PANEL = { type: 'spring', stiffness: 225, damping: 23, mass: 0.95 } as const
const SPRING_MORPH = { type: 'spring', stiffness: 240, damping: 26, mass: 0.95 } as const
const SPRING_FAST = { type: 'spring', stiffness: 360, damping: 26 } as const
const EXIT_MOTION = { duration: 0.34, ease: [0.36, 0, 0.2, 1] } as const

function HudDotBurst({
  trigger,
  accentRgb
}: {
  trigger: { id: number; to: 'browse' | 'stage' | 'ambient' }
  accentRgb: Rgb
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (trigger.id === 0) return
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = window.innerWidth
    const h = window.innerHeight
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const [ar, ag, ab] = accentRgb
    const mix = (tr: number, tg: number, tb: number, t: number): string =>
      `${Math.round(ar + (tr - ar) * t)}, ${Math.round(ag + (tg - ag) * t)}, ${Math.round(ab + (tb - ab) * t)}`
    const palette = [
      mix(ar, ag, ab, 0),
      mix(244, 244, 250, 0.5),
      mix(255, 168, 128, 0.3),
      mix(210, 214, 232, 0.65)
    ]

    const expand = trigger.to === 'ambient'
    const cx = w * 0.5
    const cy = h * 0.5
    const durMs = 660
    const particles = Array.from({ length: 180 }, (_, i) => {
      const ang = (i / 180) * Math.PI * 2 + (Math.random() - 0.5) * 0.35
      const innerR = expand ? 60 + Math.random() * 190 : Math.min(w, h) * 0.42 + Math.random() * 180
      const outerR = expand
        ? Math.hypot(w * 0.5, h * 0.5) * (0.68 + Math.random() * 0.36)
        : 60 + Math.random() * 210
      const sx = cx + Math.cos(ang) * innerR
      const sy = cy + Math.sin(ang) * innerR * 0.72
      const tx = cx + Math.cos(ang + (Math.random() - 0.5) * 0.25) * outerR
      const ty = cy + Math.sin(ang + (Math.random() - 0.5) * 0.25) * outerR * 0.72
      return {
        sx,
        sy,
        tx,
        ty,
        px: sx,
        py: sy,
        r: 1.2 + Math.random() * 2.4,
        alpha: 0.44 + Math.random() * 0.44,
        color: palette[i % palette.length],
        delay: Math.random() * 0.2,
        dur: 0.56 + Math.random() * 0.24,
        bend: (Math.random() - 0.5) * 70
      }
    })

    const start = performance.now()
    let raf = 0
    const tick = (now: number): void => {
      const p = Math.min(1, (now - start) / durMs)
      ctx.clearRect(0, 0, w, h)
      for (const pt of particles) {
        const lt = (p - pt.delay) / pt.dur
        if (lt <= 0 || lt >= 1) continue
        const e = lt < 0.5 ? 4 * lt * lt * lt : 1 - Math.pow(-2 * lt + 2, 3) / 2
        const arc = Math.sin(e * Math.PI) * pt.bend
        const x = pt.sx + (pt.tx - pt.sx) * e + arc * 0.45
        const y = pt.sy + (pt.ty - pt.sy) * e - Math.abs(arc) * 0.28
        const fadeIn = Math.min(1, lt / 0.14)
        const fadeOut = Math.max(0, 1 - Math.max(0, (lt - 0.62) / 0.38))
        const a = pt.alpha * fadeIn * fadeOut
        if (a <= 0.01) continue
        const dist = Math.hypot(x - pt.px, y - pt.py)
        if (dist > 0.8 && dist < 40) {
          ctx.strokeStyle = `rgba(${pt.color}, ${(a * 0.32).toFixed(3)})`
          ctx.lineWidth = pt.r * 1.1
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(pt.px, pt.py)
          ctx.lineTo(x, y)
          ctx.stroke()
        }
        ctx.fillStyle = `rgba(${pt.color}, ${(a * 0.18).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(x, y, pt.r * 2.4, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = `rgba(${pt.color}, ${Math.min(1, a).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(x, y, pt.r * (expand ? 1 - e * 0.35 : 0.72 + e * 0.38), 0, Math.PI * 2)
        ctx.fill()
        pt.px = x
        pt.py = y
      }
      if (p < 1) {
        raf = requestAnimationFrame(tick)
      } else {
        ctx.clearRect(0, 0, w, h)
      }
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      ctx.clearRect(0, 0, w, h)
    }
  }, [trigger, accentRgb])

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        pointerEvents: 'none',
        zIndex: 45
      }}
      aria-hidden="true"
    />
  )
}

export type HudView = 'browse' | 'stage' | 'ambient'
type BrowseTab = 'liked' | 'playlists'
type StageTab = 'upnext' | 'liked' | 'playlists'

function peekRequestedView(): HudView | null {
  try {
    const val = localStorage.getItem(HUD_REQUESTED_VIEW_KEY)
    if (val === 'browse' || val === 'stage' || val === 'ambient') {
      localStorage.removeItem(HUD_REQUESTED_VIEW_KEY)
      return val
    }
  } catch {
    /* ignore storage errors */
  }
  return null
}

function readRequestedView(): HudView {
  return peekRequestedView() ?? 'browse'
}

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

export interface SpatialHudProps {
  account: Account
  overlay?: boolean
  open?: boolean
  hotkey?: string
  onRequestClose?: () => void
}

export default function SpatialHud({
  account,
  overlay = false,
  open = true,
  hotkey = 'Alt+Space',
  onRequestClose
}: SpatialHudProps): JSX.Element {
  const closing = !open
  const richBlur = useRichBlur()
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
  const ambientTheme = useSettings((s) => s.ambientTheme)
  const keepAwakeAmbient = useSettings((s) => s.keepAwakeAmbient)

  const [view, setView] = useState<HudView>(() => readRequestedView())
  const prevViewRef = useRef<HudView>(view)
  const [dotBurst, setDotBurst] = useState<{ id: number; to: HudView }>({ id: 0, to: view })

  useEffect(() => {
    const prev = prevViewRef.current
    if (prev !== view) {
      prevViewRef.current = view
      if (prev === 'ambient' || view === 'ambient') {
        queueMicrotask(() => setDotBurst((cur) => ({ id: cur.id + 1, to: view })))
      }
    }
  }, [view])

  useEffect(() => {
    if (!overlay) return
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('hud_set_view', { view }))
      .catch(() => {})
  }, [overlay, view])

  useEffect(() => {
    if (view !== 'ambient' || !keepAwakeAmbient) return
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return
    let active = true
    let sentinel: { release: () => Promise<void> } | null = null
    const request = (): void => {
      if (!active || document.hidden) return
      const wl = (navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> }
      }).wakeLock
      void wl
        ?.request('screen')
        .then((s) => {
          if (active) sentinel = s
          else void s.release().catch(() => {})
        })
        .catch(() => {})
    }
    request()
    const onVis = (): void => {
      if (!document.hidden) request()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVis)
      void sentinel?.release().catch(() => {})
    }
  }, [view, keepAwakeAmbient])
  const [browseTab, setBrowseTab] = useState<BrowseTab>('liked')
  const [stageTab, setStageTab] = useState<StageTab>('upnext')
  const [now, setNow] = useState(() => new Date())
  const [query, setQuery] = useState('')
  const [liked, setLiked] = useState<Track[]>([])
  const [playlists, setPlaylists] = useState<PlaylistInfo[]>([])
  const [results, setResults] = useState<Track[]>([])
  const [searching, setSearching] = useState(false)
  const [lyrics, setLyrics] = useState<Lyrics | null>(null)
  const [ambientIdle, setAmbientIdle] = useState(false)
  const [accentRgb, setAccentRgb] = useState<Rgb>(DEFAULT_HUD_ACCENT)
  const rootRef = useRef<HTMLDivElement>(null)
  const prevVolumeRef = useRef(1)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lyricsViewportRef = useRef<HTMLDivElement>(null)
  const lyricsTrackRef = useRef<HTMLDivElement>(null)
  const lyricLineRefs = useRef<(HTMLButtonElement | null)[]>([])
  const queueListRef = useRef<HTMLDivElement>(null)
  const activeQueueItemRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open || view !== 'browse') return
    const list = queueListRef.current
    const el = activeQueueItemRef.current
    if (!list || !el) return
    const top = Math.max(0, el.offsetTop - list.clientHeight * 0.35 + el.offsetHeight * 0.5)
    list.scrollTo({ top, behavior: 'smooth' })
  }, [index, track?.id, open, view])

  useEffect(() => {
    if (!open) return
    const requested = peekRequestedView()
    if (requested) {
      queueMicrotask(() => setView(requested))
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    queueMicrotask(() => setNow(new Date()))
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS)
    return () => clearInterval(id)
  }, [open])

  useEffect(() => {
    if (!overlay || !open || view !== 'browse') return
    const timer = setTimeout(() => {
      searchInputRef.current?.focus({ preventScroll: true })
    }, 290)
    return () => clearTimeout(timer)
  }, [overlay, open, view])

  // Subtle ambient auto-dim when cursor rests in Fullscreen PC Player mode
  useEffect(() => {
    if (view !== 'ambient') {
      queueMicrotask(() => setAmbientIdle(false))
      return
    }
    const bump = (): void => {
      setAmbientIdle(false)
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
      idleTimerRef.current = setTimeout(() => setAmbientIdle(true), IDLE_DIM_MS)
    }
    bump()
    window.addEventListener('pointermove', bump, { passive: true })
    window.addEventListener('keydown', bump)
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
      window.removeEventListener('pointermove', bump)
      window.removeEventListener('keydown', bump)
    }
  }, [view])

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

  // Fetch synced lyrics for active track (powers Stage whisper + Fullscreen karaoke)
  useEffect(() => {
    let stale = false
    if (!track) {
      queueMicrotask(() => {
        if (!stale) setLyrics(null)
      })
      return () => {
        stale = true
      }
    }
    const unsub = subscribeLyrics((id) => {
      if (stale) return
      if (id === track.id || id === '*') {
        const updated = cachedLyrics(track.id)
        if (updated) setLyrics(updated)
      }
    })
    const unsubWhisper = isTauri
      ? rustWhisper.onProgress((ev) => {
          if (stale || ev.trackId !== track.id) return
          if ((ev.status === 'running' || ev.status === 'done') && ev.lines.length > 0) {
            const label = WHISPER_TIERS.find((t) => t.id === ev.tier)?.label ?? 'локально'
            setLyrics({
              synced: ev.lines,
              text: null,
              source: { name: `Whisper · ${label}` }
            })
          }
        })
      : () => {}
    void window.api
      .lyrics({
        id: track.id,
        title: track.title,
        artists: track.artists.map((a) => a.name),
        album: track.albums[0]?.title,
        durationSec: Math.round((track.durationMs || 0) / 1000)
      })
      .then((res) => {
        if (!stale) setLyrics(res)
      })
      .catch(() => {
        if (!stale) setLyrics(null)
      })
    return () => {
      stale = true
      unsub()
      unsubWhisper()
    }
  }, [track])

  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      const target = ev.target as HTMLElement | null
      const typing = Boolean(target && /^(INPUT|TEXTAREA)$/.test(target.tagName))
      if (ev.key === 'Tab') {
        ev.preventDefault()
        setView((prev) => (prev === 'browse' ? 'stage' : prev === 'stage' ? 'ambient' : 'browse'))
      } else if (!typing && ev.key.toLowerCase() === 'f') {
        ev.preventDefault()
        setView((prev) => (prev === 'ambient' ? 'stage' : 'ambient'))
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

  const blurCover = coverUrl(track ?? railList[0], '100x100')
  const heroCover =
    coverUrl(track ?? railList[0], view === 'ambient' ? '1000x1000' : '400x400') ??
    coverUrl(track ?? railList[0], '400x400')
  const { date, time } = formatClock(now)
  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0
  const isLiked = track ? likedIds.has(track.id) : false

  const syncedLines = lyrics?.synced ?? null
  const activeLyricIdx = useMemo(() => {
    if (!syncedLines || syncedLines.length === 0) return -1
    return activeLine(syncedLines, position + LYRIC_LEAD_SECONDS)
  }, [syncedLines, position])

  useEffect(() => {
    if (view !== 'ambient' || !syncedLines || syncedLines.length === 0) return
    lyricLineRefs.current.length = syncedLines.length
    const vp = lyricsViewportRef.current
    const tr = lyricsTrackRef.current
    if (!vp || !tr) return

    const align = (): void => {
      const idx = Math.max(0, activeLyricIdx)
      const el = lyricLineRefs.current[idx]
      if (!el) return
      const center = el.offsetTop + el.offsetHeight * 0.5
      const y = Math.round(vp.clientHeight * 0.42 - center)
      tr.style.transform = `translate3d(0, ${y}px, 0)`
    }

    align()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(align)
    ro.observe(vp)
    return () => ro.disconnect()
  }, [activeLyricIdx, view, syncedLines])

  const currentLyricWhisper =
    syncedLines && activeLyricIdx >= 0 ? syncedLines[activeLyricIdx]?.text || '' : ''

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
    if (view === 'ambient') return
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
    <LayoutGroup id={overlay ? 'hud-overlay-layout' : 'hud-main-layout'}>
      <div
        ref={rootRef}
        className={`hud-root${overlay ? ' hud-overlay' : ''}${open ? ' is-open' : ''}${view === 'ambient' ? ' hud-ambient' : ''}${ambientIdle ? ' is-idle' : ''}`}
        style={{ ...hudStyle, pointerEvents: open ? 'auto' : 'none' }}
        data-hud-dismiss="true"
        onClick={handleBackdropClick}
      >
        <HudDotBurst trigger={dotBurst} accentRgb={accentRgb} />
        <AnimatePresence>
          {(!overlay || view === 'ambient') && !closing && (
            <motion.div
              key="hud-backdrop"
              className="hud-backdrop-layer"
              initial={{ opacity: 0, scale: 1.08 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 1.04 }}
              transition={{ duration: 0.52, ease: [0.22, 1, 0.36, 1] }}
              aria-hidden="true"
            >
              <div className="hud-ambient-base" />
              {blurCover && (
                <div className="hud-backdrop" style={{ backgroundImage: `url("${blurCover}")` }} />
              )}
              <div className="hud-vignette" />
            </motion.div>
          )}
        </AnimatePresence>

        <header className="hud-topbar" data-hud-dismiss="true">
          <AnimatePresence initial={!(overlay && closing)}>
            {view === 'ambient' && (
              <motion.div
                key="top-brand"
                className="hud-ambient-brand"
                initial={overlay && closing ? false : { opacity: 0, x: -24 }}
                animate={closing ? { opacity: 0, x: -28 } : { opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={closing ? EXIT_MOTION : { ...SPRING_FAST, delay: 0.04 }}
              >
                <span className="hud-live-dot" aria-hidden="true" />
                <span>trashee</span>
                {ambientTheme !== 'clock' && (
                  <span className="hud-ambient-clock">
                    {time} · {date}
                  </span>
                )}
              </motion.div>
            )}

            {view === 'browse' && (
              <motion.div
                key="top-clock"
                className="hud-clock-wrap"
                initial={overlay && closing ? false : { opacity: 0, y: -44, scale: 0.84 }}
                animate={
                  closing ? { opacity: 0, y: -46, scale: 0.84 } : { opacity: 1, y: 0, scale: 1 }
                }
                exit={{
                  opacity: 0,
                  y: -28,
                  scale: 0.9,
                  transition: { duration: 0.18, ease: 'easeOut' }
                }}
                transition={closing ? EXIT_MOTION : SPRING_PANEL}
              >
                <span className="hud-date">{date}</span>
                <span className="hud-clock">{time}</span>
              </motion.div>
            )}
          </AnimatePresence>

          <motion.div
            className="hud-top-actions"
            initial={overlay && closing ? false : { opacity: 0, y: -22, scale: 0.94 }}
            animate={closing ? { opacity: 0, y: -26, scale: 0.92 } : { opacity: 1, y: 0, scale: 1 }}
            transition={closing ? EXIT_MOTION : { ...SPRING_FAST, delay: 0.03 }}
          >
            <div className="hud-mode-switcher" role="group" aria-label="Режим HUD">
              <button
                type="button"
                className={`hud-switch-btn${view === 'browse' ? ' active' : ''}`}
                onClick={() => {
                  if (view !== 'browse') playUiSound('tap')
                  setView('browse')
                }}
                title="Обзор и поиск"
              >
                {view === 'browse' && (
                  <motion.span
                    layoutId="hud-mode-active"
                    className="hud-switch-active-bg"
                    transition={SPRING_MORPH}
                  />
                )}
                <SearchIcon size={13} />
                <span>Поиск</span>
              </button>
              <button
                type="button"
                className={`hud-switch-btn${view === 'stage' ? ' active' : ''}`}
                onClick={() => {
                  if (view !== 'stage') playUiSound('tap')
                  setView('stage')
                }}
                title="Компактный плеер"
              >
                {view === 'stage' && (
                  <motion.span
                    layoutId="hud-mode-active"
                    className="hud-switch-active-bg"
                    transition={SPRING_MORPH}
                  />
                )}
                <StageViewIcon size={13} />
                <span>Плеер</span>
              </button>
              <button
                type="button"
                className={`hud-switch-btn${view === 'ambient' ? ' active' : ''}`}
                onClick={() => {
                  if (view !== 'ambient') playUiSound('tap')
                  setView('ambient')
                }}
                title="Огромный полноэкранный плеер (F)"
              >
                {view === 'ambient' && (
                  <motion.span
                    layoutId="hud-mode-active"
                    className="hud-switch-active-bg"
                    transition={SPRING_MORPH}
                  />
                )}
                <MonitorScreenIcon size={13} />
                <span>Экран</span>
              </button>
            </div>

            {overlay ? (
              <>
                <FallbackStatusPill />
                <button
                  type="button"
                  className="hud-pill-btn"
                  onClick={() => {
                    const st = getComputedStyle(document.documentElement)
                    const ch = (k: string, d: number): number =>
                      Math.max(0, Math.min(255, Math.round(Number(st.getPropertyValue(k)) || d)))
                    const accent: [number, number, number] = [
                      ch('--ar', 255),
                      ch('--ag', 132),
                      ch('--ab', 112)
                    ]
                    void import('@tauri-apps/api/core')
                      .then(({ invoke }) => invoke('transition_to_window', { accent, source: view }))
                      .catch(() => void rustHud.openMain())
                  }}
                  title="Открыть основное окно trashee"
                >
                  Окно
                </button>
                <button
                  type="button"
                  className="hud-pill-btn subtle"
                  onClick={onRequestClose}
                  title={`Скрыть (${hotkey} или Esc)`}
                >
                  {view === 'ambient' ? 'Выйти (Esc)' : hotkey}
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

        <div className="hud-view-host" data-hud-dismiss="true">
          <AnimatePresence mode="popLayout" initial={!(overlay && closing)}>
            {view === 'browse' ? (
              <motion.div
                key="hud-browse"
                className="hud-stage"
                data-hud-dismiss="true"
                initial={overlay && closing ? false : { opacity: 0, scale: 0.96, y: 12 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.22 } }}
                transition={{ duration: 0.22 }}
              >
                <motion.aside
                  className="hud-rail-floating"
                  aria-label="Очередь"
                  style={{ transformPerspective: 1100, willChange: 'transform, opacity' }}
                  initial={
                    overlay && closing
                      ? false
                      : { opacity: 0, x: -110, y: 24, rotateY: 36, rotateZ: -2, scale: 0.8 }
                  }
                  animate={
                    closing
                      ? { opacity: 0, x: -104, rotateY: 42, scale: 0.78 }
                      : { opacity: 1, x: 0, y: 0, rotateY: 13, rotateZ: 0, scale: 1 }
                  }
                  exit={{ opacity: 0, x: -80, rotateY: 30, scale: 0.86 }}
                  whileHover={
                    closing
                      ? undefined
                      : { rotateY: 3, transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] } }
                  }
                  transition={closing ? EXIT_MOTION : { ...SPRING_PANEL, delay: 0.02 }}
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

                  <div ref={queueListRef} className="hud-queue-list">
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
                      (() => {
                        const maxItems = 60
                        const activePos = railUsingQueue
                          ? index
                          : railList.findIndex((item) => item.id === track?.id)
                        const start =
                          railList.length > maxItems && activePos >= 0
                            ? Math.min(
                                Math.max(0, activePos - 12),
                                Math.max(0, railList.length - maxItems)
                              )
                            : 0
                        const slice = railList.slice(start, start + maxItems)
                        return slice.map((item, offset) => {
                          const i = start + offset
                          const isActive = railUsingQueue ? i === index : track?.id === item.id
                          const art = coverUrl(item, '100x100')
                          return (
                            <button
                              ref={isActive ? activeQueueItemRef : undefined}
                              type="button"
                              key={`${item.id}-${i}`}
                              className={`hud-queue-item${isActive ? ' active' : ''}`}
                              onClick={() => {
                                if (railUsingQueue) jumpTo(i)
                                else playTracks(railList, i)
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
                      })()
                    )}
                  </div>
                </motion.aside>

                <section className="hud-center" data-hud-dismiss="true">
                  <motion.div
                    className="hud-glass hud-results-card"
                    style={{ transformPerspective: 1200, willChange: 'transform, opacity' }}
                    initial={
                      overlay && closing
                        ? false
                        : { opacity: 0, y: 38, rotateX: -11, scale: 0.84 }
                    }
                    animate={
                      closing
                        ? { opacity: 0, y: -26, rotateX: 12, scale: 0.82 }
                        : { opacity: 1, y: 0, rotateX: 0, scale: 1 }
                    }
                    exit={{ opacity: 0, y: -18, rotateX: 8, scale: 0.88 }}
                    transition={closing ? EXIT_MOTION : { ...SPRING_PANEL, delay: 0.04 }}
                  >
                    <div className="hud-glass-sheen" aria-hidden="true" />
                    <div className="hud-prismatic-rim" aria-hidden="true" />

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
                            {playlists.slice(0, 6).map((pl) => {
                              const art = pl.coverUri
                                ? coverUrl({ coverUri: pl.coverUri }, '200x200')
                                : null
                              return (
                                <button
                                  type="button"
                                  key={pl.key}
                                  className="hud-tile"
                                  onClick={() => playPlaylist(pl)}
                                  title={pl.title}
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
                                </button>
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
                              <button
                                type="button"
                                key={item.id}
                                className={`hud-tile${active ? ' active' : ''}`}
                                onClick={() => playTracks(displayedTracks, i)}
                                title={`${item.title} — ${artistNames(item)}`}
                              >
                                <div className="hud-tile-art">
                                  {art && <img src={art} alt="" loading="lazy" />}
                                  <span className="hud-tile-play">
                                    {active && playing ? (
                                      <HudEqBars active />
                                    ) : (
                                      <PlayIcon size={14} />
                                    )}
                                  </span>
                                </div>
                                <div className="hud-tile-title">{item.title}</div>
                                <div className="hud-tile-sub">{artistNames(item)}</div>
                              </button>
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
                          {artists.map((artist) => (
                            <button
                              type="button"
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
                  </motion.div>

                  <motion.div
                    className="hud-glass hud-search-pill"
                    style={{ willChange: 'transform, opacity' }}
                    initial={
                      overlay && closing
                        ? false
                        : { opacity: 0, y: 54, scaleX: 0.84, scaleY: 0.9 }
                    }
                    animate={
                      closing
                        ? { opacity: 0, y: 56, scaleX: 0.86, scaleY: 0.9 }
                        : { opacity: 1, y: 0, scaleX: 1, scaleY: 1 }
                    }
                    exit={{ opacity: 0, y: 28, scale: 0.9 }}
                    transition={closing ? EXIT_MOTION : { ...SPRING_PANEL, delay: 0.07 }}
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
                    style={{ transformPerspective: 1100, willChange: 'transform, opacity' }}
                    initial={
                      overlay && closing
                        ? false
                        : { opacity: 0, y: 72, rotateX: -12, scale: 0.86 }
                    }
                    animate={
                      closing
                        ? { opacity: 0, y: 80, rotateX: 10, scale: 0.84 }
                        : { opacity: 1, y: 0, rotateX: 0, scale: 1 }
                    }
                    exit={{ opacity: 0, y: 36, scale: 0.9 }}
                    transition={closing ? EXIT_MOTION : { ...SPRING_PANEL, delay: 0.1 }}
                  >
                    <HudSpectrum accentRgb={accentRgb} variant="dock" />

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
                      <motion.button
                        type="button"
                        layoutId="hud-cover-morph"
                        className="hud-dock-cover-btn"
                        onClick={() => {
                          playUiSound('tap')
                          setView('stage')
                        }}
                        whileHover={{ scale: 1.06 }}
                        whileTap={{ scale: 0.94 }}
                        transition={SPRING_FAST}
                        title="Открыть развёрнутый плеер (Tab)"
                      >
                        {coverUrl(track, '100x100') ? (
                          <img src={coverUrl(track, '100x100') ?? ''} alt="" />
                        ) : (
                          <div
                            className="hud-queue-head-fallback"
                            style={{ width: 38, height: 38 }}
                          />
                        )}
                      </motion.button>
                      <div className="hud-dock-meta">
                        <div className="hud-dock-title">
                          {track ? track.title : 'Выберите трек'}
                        </div>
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
                          <div
                            className="hud-progress-fill"
                            style={{ transform: `scaleX(${progressPct / 100})` }}
                          />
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
                        onClick={() => {
                          playUiSound('tap')
                          setView('ambient')
                        }}
                        title="Огромный плеер на весь экран (F)"
                        aria-label="Полноэкранный плеер"
                        whileTap={{ scale: 0.88 }}
                      >
                        <MonitorScreenIcon size={15} />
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
                    </div>
                  </motion.div>
                </section>
              </motion.div>
            ) : view === 'stage' ? (
              <motion.div
                key="hud-expanded-stage"
                className="hud-expanded-wrap"
                data-hud-dismiss="true"
                style={{ transformPerspective: 1300, willChange: 'transform, opacity' }}
                initial={
                  overlay && closing ? false : { opacity: 0, scale: 0.84, y: 36, rotateX: -8 }
                }
                animate={
                  closing
                    ? { opacity: 0, scale: 0.82, y: 30, rotateX: 10 }
                    : { opacity: 1, scale: 1, y: 0, rotateX: 0 }
                }
                exit={{ opacity: 0, scale: 0.88, y: 20, rotateX: 6 }}
                transition={closing ? EXIT_MOTION : SPRING_PANEL}
              >
                <div className="hud-expanded-panel">
                  <div className="hud-expanded-glow" aria-hidden="true" />
                  <div className="hud-glass-sheen" aria-hidden="true" />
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
                        <div
                          className="hud-empty-note"
                          style={{ textAlign: 'center', marginTop: 40 }}
                        >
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
                    <HudSpectrum accentRgb={accentRgb} variant="stage" />

                    <div className="hud-hero-body">
                      <motion.div
                        layoutId="hud-cover-morph"
                        className={`hud-hero-art-wrap${playing ? ' playing' : ''}`}
                        initial={overlay && closing ? false : { opacity: 0 }}
                        animate={closing ? { opacity: 0, scale: 0.9 } : { opacity: 1, scale: 1 }}
                        transition={closing ? EXIT_MOTION : SPRING_MORPH}
                      >
                        <div className="hud-hero-aura" aria-hidden="true" />
                        {blurCover && (
                          <img
                            src={blurCover}
                            alt=""
                            className="hud-cover-echo"
                            aria-hidden="true"
                          />
                        )}
                        {heroCover ? (
                          <AnimatePresence mode="wait" initial={false}>
                            <motion.img
                              key={track?.id ?? heroCover}
                              src={heroCover}
                              alt=""
                              className="hud-hero-art"
                              initial={
                                richBlur
                                  ? { opacity: 0, scale: 1.08, filter: 'blur(10px)' }
                                  : { opacity: 0, scale: 1.08 }
                              }
                              animate={
                                richBlur
                                  ? { opacity: 1, scale: 1, filter: 'blur(0px)' }
                                  : { opacity: 1, scale: 1 }
                              }
                              exit={
                                richBlur
                                  ? { opacity: 0, scale: 0.94, filter: 'blur(6px)' }
                                  : { opacity: 0, scale: 0.94 }
                              }
                              transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
                            />
                          </AnimatePresence>
                        ) : (
                          <div className="hud-hero-art hud-hero-art-empty">
                            <WaveIcon size={44} />
                          </div>
                        )}
                      </motion.div>

                      <motion.div
                        className="hud-hero-meta"
                        initial={{ opacity: 0, y: 18 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ ...SPRING_PANEL, delay: 0.08 }}
                      >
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
                        <AnimatePresence mode="wait">
                          {currentLyricWhisper && (
                            <motion.div
                              key={`${track?.id ?? 't'}-${activeLyricIdx}`}
                              className="hud-lyric-whisper"
                              initial={{ opacity: 0, y: 7 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: -7 }}
                              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                            >
                              {currentLyricWhisper}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </motion.div>
                    </div>

                    <motion.div
                      className="hud-hero-transport"
                      initial={{ opacity: 0, y: 24 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ ...SPRING_PANEL, delay: 0.12 }}
                    >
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
                          <div
                            className="hud-hero-scrub-fill"
                            style={{ transform: `scaleX(${progressPct / 100})` }}
                          />
                          <div
                            className="hud-hero-scrub-thumb-track"
                            style={{ transform: `translate3d(${progressPct}%, 0, 0)` }}
                          >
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
                          {repeat === 'one' ? (
                            <RepeatOneIcon size={16} />
                          ) : (
                            <RepeatIcon size={16} />
                          )}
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
                    </motion.div>
                  </section>
                </div>
              </motion.div>
            ) : (
              /* Mode 3: Giant Fullscreen PC Player ("Весь экран") */
              <motion.div
                key="hud-ambient-screen"
                className={`hud-ambient-layout theme-${ambientTheme}`}
                style={{ willChange: 'transform, opacity' }}
                initial={overlay && closing ? false : { opacity: 0, scale: 0.94, y: 22 }}
                animate={
                  closing ? { opacity: 0, scale: 0.88, y: 22 } : { opacity: 1, scale: 1, y: 0 }
                }
                exit={{ opacity: 0, scale: 0.94 }}
                transition={closing ? EXIT_MOTION : { duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              >
                {ambientTheme === 'clock' && (
                  <div className="ambient-clock-backdrop" aria-hidden="true">
                    <span className="ambient-clock-time">{time}</span>
                    <span className="ambient-clock-date">{date}</span>
                  </div>
                )}
                <div className="hud-ambient-main">
                  <div className="hud-ambient-left">
                    <motion.div
                      layoutId="hud-cover-morph"
                      className={`hud-ambient-art-wrap${playing ? ' playing' : ''}${ambientTheme === 'vinyl' ? ' is-vinyl' : ambientTheme === 'cassette' ? ' is-cassette' : ''}`}
                      initial={overlay && closing ? false : { opacity: 0 }}
                      animate={closing ? { scale: 0.88, opacity: 0 } : { scale: 1, opacity: 1 }}
                      transition={closing ? EXIT_MOTION : SPRING_MORPH}
                    >
                      <motion.div
                        className="hud-hero-aura ambient"
                        aria-hidden="true"
                        initial={{ scale: 0.68, opacity: 0.2 }}
                        animate={closing ? { scale: 0.5, opacity: 0 } : { scale: 1, opacity: 0.7 }}
                        transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                      />
                      {blurCover && (
                        <img src={blurCover} alt="" className="hud-cover-echo" aria-hidden="true" />
                      )}
                      {ambientTheme === 'vinyl' && (
                        <div className="ambient-vinyl-disc" aria-hidden="true" />
                      )}
                      <div className={`hud-ambient-art-inner${ambientTheme === 'vinyl' ? ' spin-wrap' : ''}${playing ? ' playing' : ''}`}>
                        {heroCover ? (
                          <AnimatePresence mode="wait" initial={false}>
                            <motion.img
                              key={track?.id ?? heroCover}
                              src={heroCover}
                              alt=""
                              className="hud-ambient-art"
                              initial={
                                richBlur
                                  ? { opacity: 0, scale: 1.08, filter: 'blur(12px)' }
                                  : { opacity: 0, scale: 1.08 }
                              }
                              animate={
                                richBlur
                                  ? { opacity: 1, scale: 1, filter: 'blur(0px)' }
                                  : { opacity: 1, scale: 1 }
                              }
                              exit={
                                richBlur
                                  ? { opacity: 0, scale: 0.94, filter: 'blur(8px)' }
                                  : { opacity: 0, scale: 0.94 }
                              }
                              transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
                            />
                          </AnimatePresence>
                        ) : (
                          <div className="hud-ambient-art hud-hero-art-empty">
                            <WaveIcon size={64} />
                          </div>
                        )}
                      </div>
                      {ambientTheme === 'vinyl' && (
                        <div className="ambient-vinyl-spindle" aria-hidden="true" />
                      )}
                      {ambientTheme === 'cassette' && (
                        <div className="ambient-cassette-frame" aria-hidden="true">
                          <div className={`ambient-cassette-reels${playing ? ' spin' : ''}`}>
                            <span className="ambient-reel" />
                            <span className="ambient-cassette-bridge" />
                            <span className="ambient-reel" />
                          </div>
                        </div>
                      )}
                    </motion.div>
                  </div>

                  <motion.div
                    className="hud-ambient-right"
                    initial={{ opacity: 0, x: 40 }}
                    animate={closing ? { opacity: 0, x: 44 } : { opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 28 }}
                    transition={closing ? EXIT_MOTION : { ...SPRING_PANEL, delay: 0.04 }}
                  >
                    <div className="hud-ambient-header">
                      <motion.div
                        className="hud-ambient-badge"
                        initial={{ opacity: 0, y: 14, scale: 0.9 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={{ ...SPRING_FAST, delay: 0.06 }}
                      >
                        <WaveIcon size={13} />
                        <span>{wave ? 'Моя волна' : 'Яндекс Музыка'}</span>
                      </motion.div>
                      <motion.h1
                        className="hud-ambient-title"
                        initial={{ opacity: 0, y: 24 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ ...SPRING_PANEL, delay: 0.1 }}
                      >
                        {track ? track.title : 'trashee'}
                      </motion.h1>
                      <motion.div
                        className="hud-ambient-artist"
                        initial={{ opacity: 0, y: 18 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ ...SPRING_PANEL, delay: 0.14 }}
                      >
                        {track ? artistNames(track) : 'Выберите трек или запустите волну'}
                      </motion.div>
                    </div>

                    {syncedLines && syncedLines.length > 0 ? (
                      <motion.div
                        ref={lyricsViewportRef}
                        className="hud-ambient-lyrics"
                        aria-label="Текст песни"
                        initial={{ opacity: 0, y: 24, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={{ ...SPRING_PANEL, delay: 0.18 }}
                      >
                        <div ref={lyricsTrackRef} className="hud-lyrics-track">
                          {syncedLines.map((line, idx) => {
                            const distance = activeLyricIdx < 0 ? idx : idx - activeLyricIdx
                            const abs = Math.abs(distance)
                            const isCur = idx === activeLyricIdx
                            const opacity =
                              activeLyricIdx < 0
                                ? 0.45
                                : isCur
                                  ? 1
                                  : distance === 1
                                    ? 0.62
                                    : abs === 1
                                      ? 0.48
                                      : abs === 2
                                        ? 0.3
                                        : 0.16
                            return (
                              <button
                                type="button"
                                key={`${idx}-${line.time}`}
                                ref={(el) => {
                                  lyricLineRefs.current[idx] = el
                                }}
                                className={`hud-lyric-line${isCur ? ' current' : ''}${distance < 0 ? ' past' : ''}`}
                                style={{ opacity }}
                                onClick={() => seek(line.time)}
                              >
                                {line.text || '♪'}
                              </button>
                            )
                          })}
                        </div>
                      </motion.div>
                    ) : (
                      <motion.div
                        className="hud-ambient-upnext"
                        initial={{ opacity: 0, y: 24, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={{ ...SPRING_PANEL, delay: 0.18 }}
                      >
                        <div className="hud-ambient-upnext-label">Далее в очереди</div>
                        <div className="hud-ambient-upnext-list">
                          {upNextList.slice(0, 5).map((item, i) => {
                            const actualIdx = railUsingQueue && index >= 0 ? index + i : i
                            const isActive = railUsingQueue
                              ? actualIdx === index
                              : track?.id === item.id
                            const art = coverUrl(item, '100x100')
                            return (
                              <button
                                type="button"
                                key={`${item.id}-${i}`}
                                className={`hud-ambient-row${isActive ? ' active' : ''}`}
                                onClick={() => {
                                  if (railUsingQueue) jumpTo(actualIdx)
                                  else playTracks(upNextList, i)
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
                          })}
                        </div>
                      </motion.div>
                    )}
                  </motion.div>
                </div>

                <motion.footer
                  className="hud-ambient-footer"
                  initial={{ opacity: 0, y: 58, scale: 0.94 }}
                  animate={
                    closing ? { opacity: 0, y: 68, scale: 0.92 } : { opacity: 1, y: 0, scale: 1 }
                  }
                  exit={{ opacity: 0, y: 40, scale: 0.95 }}
                  transition={closing ? EXIT_MOTION : { ...SPRING_PANEL, delay: 0.14 }}
                >
                  <HudSpectrum accentRgb={accentRgb} variant="fullscreen" />

                  <div className="hud-ambient-transport">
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
                        <div
                          className="hud-hero-scrub-fill"
                          style={{ transform: `scaleX(${progressPct / 100})` }}
                        />
                        <div
                          className="hud-hero-scrub-thumb-track"
                          style={{ transform: `translate3d(${progressPct}%, 0, 0)` }}
                        >
                          <span className="hud-hero-scrub-thumb" />
                        </div>
                      </div>
                    </div>
                    <div className="hud-hero-times">
                      <span>{formatTime(position)}</span>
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
                        {repeat === 'one' ? <RepeatOneIcon size={18} /> : <RepeatIcon size={18} />}
                      </motion.button>

                      <div className="hud-hero-center-btns">
                        <motion.button
                          type="button"
                          className={`hud-icon-btn${shuffle ? ' active' : ''}`}
                          onClick={toggleShuffle}
                          title="Перемешать"
                          whileTap={{ scale: 0.88 }}
                        >
                          <ShuffleIcon size={18} />
                        </motion.button>
                        <motion.button
                          type="button"
                          className="hud-icon-btn"
                          onClick={() => void previous()}
                          title="Предыдущий"
                          whileTap={{ scale: 0.88 }}
                        >
                          <PrevIcon size={21} />
                        </motion.button>
                        <motion.button
                          type="button"
                          className="hud-play-orb large"
                          onClick={toggle}
                          title={playing ? 'Пауза' : 'Играть'}
                          whileHover={{ scale: 1.07 }}
                          whileTap={{ scale: 0.92 }}
                        >
                          {playing ? <PauseIcon size={24} /> : <PlayIcon size={24} />}
                        </motion.button>
                        <motion.button
                          type="button"
                          className="hud-icon-btn"
                          onClick={() => void next(true)}
                          title="Следующий"
                          whileTap={{ scale: 0.88 }}
                        >
                          <NextIcon size={21} />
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
                          <HeartIcon size={19} filled={isLiked} />
                        </motion.button>
                        <motion.button
                          type="button"
                          className="hud-icon-btn"
                          onClick={() => track && openPlaylistPicker(track)}
                          disabled={!track}
                          title="Добавить в плейлист"
                          whileTap={{ scale: 0.85 }}
                        >
                          <PlusSquareIcon size={18} />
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
                          <VolumeIcon size={18} />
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
                </motion.footer>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </LayoutGroup>
  )
}
