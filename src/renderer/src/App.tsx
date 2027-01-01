import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type JSX,
  type ReactNode
} from 'react'
import { isRichBlurAllowed, useRichBlur } from './lib/motion'
import { AnimatePresence, MotionConfig, motion, useAnimationControls } from 'motion/react'
import type { Account, Restore } from '../../shared/types'
import {
  artistNames,
  coverUrl,
  dominantColor,
  dominantPair,
  hexToRgb,
  publicCoverUrl,
  type Rgb
} from './lib/cover'
import { loadPins, resetLibrary } from './store/library'
import {
  back,
  navigate,
  openSearch,
  resetNavigation,
  routeKey,
  useRoute,
  type Route
} from './store/nav'
import {
  currentTrack,
  dislikeCurrent,
  getPlayerState,
  likeCurrent,
  loadLikedIds,
  next,
  previous,
  resetPlayer,
  restoreResume,
  seekBy,
  setEqualizer,
  setSpeed,
  toggle,
  usePlayer
} from './store/player'
import { connectMini, useMiniLine, useMiniLook, useMiniVisible } from './store/mini'
import { connectOffline } from './store/offline'
import { useSettings } from './store/settings'
import { getDsp, updateDsp } from './store/dsp'
import { showToast } from './store/toast'
import { isTauri, rustHud, rustWindow } from './lib/tauri-bridge'
import { playUiSound, setSoundscape } from './lib/ui-sounds'
import { HUD_REQUESTED_VIEW_KEY, useUiMode } from './store/uiMode'
import { closeToTrayOn } from '../../shared/settings'
import { connectSync, describeNowPlaying, setSyncEnabled, useSyncEnabled } from './store/sync'
import { connectVoice } from './store/voice'
import { connectUpdates, useAppInfo } from './store/update'
import Ambient from './components/Ambient'
import BackButton from './components/BackButton'
import BootSplash from './components/BootSplash'
import WeatherConsentDialog from './components/WeatherConsentDialog'
import WeatherOverlay from './components/WeatherOverlay'
import FallbackStatusPill from './components/FallbackStatusPill'
import { MonitorScreenIcon } from './components/Icons'
import MiniBar from './components/MiniBar'
import PlayerPage from './components/PlayerPage'
import Sidebar from './components/Sidebar'
import ToastHost from './components/ToastHost'
import type { WindowTransitionMode } from './components/ParticleDissolve'
import Visualizer from './components/Visualizer'
import WindowControls from './components/WindowControls'

const CollectionPage = lazy(() => import('./components/CollectionPage'))
const CommandPalette = lazy(() => import('./components/CommandPalette'))
const LibraryPage = lazy(() => import('./components/LibraryPage'))
const Login = lazy(() => import('./components/Login'))
const Offline = lazy(() => import('./components/Offline'))
const SearchPage = lazy(() => import('./components/SearchPage'))
const SettingsPage = lazy(() => import('./components/SettingsPage'))
const SimilarPage = lazy(() => import('./components/SimilarPage'))
const SpatialHud = lazy(() => import('./components/SpatialHud'))
const StatsPage = lazy(() => import('./components/StatsPage'))
const PlaylistPicker = lazy(() => import('./components/PlaylistPicker'))
const ParticleDissolve = lazy(() => import('./components/ParticleDissolve'))
const ShareDialog = lazy(() => import('./components/ShareDialog'))
const UpdateDialog = lazy(() => import('./components/UpdateDialog'))

const SEEK_STEP = 5
const SYNC_REFRESH_MS = 15_000
const NEUTRAL: Rgb = [255, 255, 255]
const SIDEBAR_WIDTH = { open: '256px', collapsed: '76px' }

function resetShellStyles(shell: HTMLElement | null): void {
  if (!shell) return
  shell.style.transform = ''
  shell.style.transformOrigin = ''
  shell.style.opacity = ''
  shell.style.filter = ''
  shell.style.borderRadius = ''
  shell.style.maskImage = ''
  shell.style.webkitMaskImage = ''
}

/** Tints the interface with the dominant color (or pair/fixed accent); CSS animates the change. */
function useAccent(): void {
  const track = usePlayer(currentTrack)
  const dynamic = useSettings((s) => s.dynamicColors)
  const accentMode = useSettings((s) => s.accentMode)
  const fixedAccent = useSettings((s) => s.fixedAccent)
  useEffect(() => {
    const style = document.documentElement.style
    const apply = (rgb: Rgb | null, rgb2?: Rgb | null): void => {
      const [r, g, b] = rgb ?? NEUTRAL
      style.setProperty('--ar', String(r))
      style.setProperty('--ag', String(g))
      style.setProperty('--ab', String(b))
      const [r2, g2, b2] = rgb2 ?? [r, g, b]
      style.setProperty('--ar2', String(r2))
      style.setProperty('--ag2', String(g2))
      style.setProperty('--ab2', String(b2))
    }
    if (accentMode === 'fixed') {
      apply(hexToRgb(fixedAccent) ?? NEUTRAL)
      return
    }
    if (!dynamic) {
      apply(null)
      return
    }
    const url = coverUrl(track, '100x100')
    if (!url) {
      apply(null)
      return
    }
    let stale = false
    if (accentMode === 'duotone') {
      void dominantPair(url).then((pair) => {
        if (!stale) apply(pair?.[0] ?? null, pair?.[1] ?? null)
      })
    } else {
      void dominantColor(url).then((rgb) => !stale && apply(rgb, rgb))
    }
    return () => {
      stale = true
    }
  }, [track, dynamic, accentMode, fixedAccent])
}

/** Pushes settings to the places that act on them: the main process, the player and the document. */
const hideSidebarVibrancy = (): void => {
  if (
    typeof window === 'undefined' ||
    (window.api.platform !== 'darwin' && window.api.platform !== 'win32')
  ) {
    return
  }
  void import('@tauri-apps/api/core')
    .then(({ invoke }) =>
      invoke('set_sidebar_vibrancy', {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        radius: 18,
        visible: false
      })
    )
    .catch(() => {})
}

function useSettingsEffects(): void {
  const quality = useSettings((s) => s.quality)
  const motionLevel = useSettings((s) => s.motion)
  const speed = useSettings((s) => s.speed)
  const gains = useSettings((s) => s.eqGains)
  const closeToTray = useSettings((s) => s.closeToTray)
  const glassOpacity = useSettings((s) => s.glassOpacity)
  const glassBlurPx = useSettings((s) => s.glassBlurPx)
  const uiRadius = useSettings((s) => s.uiRadius)
  const glassBorder = useSettings((s) => s.glassBorder)
  const uiFont = useSettings((s) => s.uiFont)
  const listDensity = useSettings((s) => s.listDensity)
  const appIconTheme = useSettings((s) => s.appIconTheme)
  const bgMode = useSettings((s) => s.bgMode)
  const normalizeVolume = useSettings((s) => s.normalizeVolume)

  useEffect(() => {
    void window.api.setQuality(quality)
  }, [quality])
  useEffect(() => {
    document.documentElement.dataset.motion = motionLevel
    document.documentElement.dataset.richBlur = isRichBlurAllowed(motionLevel) ? 'true' : 'false'
  }, [motionLevel])
  useEffect(() => {
    const root = document.documentElement
    const st = root.style
    st.setProperty('--glass-opacity', String(glassOpacity))
    st.setProperty('--glass-blur', `${glassBlurPx}px`)
    st.setProperty('--glass-border-w', `${glassBorder}px`)
    st.setProperty('--glass-border-alpha', String(Math.min(0.28, glassBorder * 0.1)))
    st.setProperty(
      '--ui-radius',
      uiRadius === 'sharp' ? '6px' : uiRadius === 'pill' ? '22px' : '14px'
    )
    st.setProperty(
      '--ui-font',
      uiFont === 'mono'
        ? "'SF Mono', 'JetBrains Mono', ui-monospace, Menlo, monospace"
        : uiFont === 'serif'
          ? "'New York', Georgia, 'Times New Roman', serif"
          : uiFont === 'inter'
            ? "'Inter', -apple-system, BlinkMacSystemFont, sans-serif"
            : "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Inter, Roboto, sans-serif"
    )
    root.dataset.uiRadius = uiRadius
    root.dataset.uiFont = uiFont
    root.dataset.density = listDensity
    root.dataset.iconTheme = appIconTheme
    root.dataset.bgMode = bgMode
  }, [glassOpacity, glassBlurPx, uiRadius, glassBorder, uiFont, listDensity, appIconTheme, bgMode])
  useEffect(() => {
    const syncVisibility = (): void => {
      document.documentElement.dataset.hidden = document.hidden ? 'true' : 'false'
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => document.removeEventListener('visibilitychange', syncVisibility)
  }, [])
  useEffect(() => {
    window.api.setCloseToTray(closeToTrayOn(closeToTray, window.api.platform))
  }, [closeToTray])
  useEffect(() => setSpeed(speed), [speed])
  useEffect(() => setEqualizer(gains), [gains])
  useEffect(() => {
    if (getDsp().normalizeVolume !== normalizeVolume) {
      updateDsp({ normalizeVolume })
    }
  }, [normalizeVolume])
}

/** Keeps the sync service in step with the setting, and tells paired phones what plays here. */
function useSyncPublisher(): void {
  const enabled = useSettings((s) => s.sync)
  const running = useSyncEnabled()
  const track = usePlayer(currentTrack)
  const playing = usePlayer((s) => s.playing)
  const seeks = usePlayer((s) => s.seeks)
  const index = usePlayer((s) => s.index)
  const queueLength = usePlayer((s) => s.queue.length)

  useEffect(() => {
    void setSyncEnabled(enabled)
  }, [enabled])
  useEffect(() => connectSync(), [])
  useEffect(() => connectVoice(), [])
  useEffect(() => {
    if (!running) return
    const publish = (): void => window.api.syncPublish(describeNowPlaying())
    publish()
    // A phone works out where the track is from the last state; refreshing it keeps the two close.
    const timer = playing ? setInterval(publish, SYNC_REFRESH_MS) : undefined
    return () => clearInterval(timer)
  }, [running, track, playing, seeks, index, queueLength])
}

/** Tells Discord what is playing, when the user switched that on. */
function useDiscordPresence(): void {
  const enabled = useSettings((s) => s.discord)
  const track = usePlayer(currentTrack)
  const playing = usePlayer((s) => s.playing)
  const seeks = usePlayer((s) => s.seeks)

  useEffect(() => window.api.setDiscord(enabled), [enabled])
  useEffect(() => {
    if (!enabled) return
    if (!track || !playing) {
      window.api.discordPresence(null)
      return
    }
    const push = (): void => {
      const { position, duration } = getPlayerState()
      window.api.discordPresence({
        title: track.title,
        artist: artistNames(track),
        coverUrl: publicCoverUrl(track) ?? undefined,
        durationSec: duration || track.durationMs / 1000,
        positionSec: position
      })
    }
    push()
    const timer = window.setInterval(push, 30_000)
    return () => window.clearInterval(timer)
  }, [enabled, track, playing, seeks])
}

/** Keeps the always-on-top mini player in step with the player, and lets it drive the player. */
function useMiniPlayer(): void {
  const track = usePlayer(currentTrack)
  const playing = usePlayer((s) => s.playing)
  const liked = usePlayer((s) => (track ? s.likedIds.has(track.id) : false))
  const shown = useMiniVisible()
  const lyricsOpen = useMiniLook().lyrics
  const line = useMiniLine(track, shown && lyricsOpen)

  useEffect(() => connectMini(), [])
  useEffect(() => {
    window.api.miniState(
      track
        ? {
            title: track.title,
            artist: artistNames(track),
            coverUri: track.coverUri,
            playing,
            liked,
            line
          }
        : null
    )
  }, [track, playing, liked, line])
  useEffect(
    () =>
      window.api.onMiniCommand((command) => {
        if (command === 'toggle') toggle()
        else if (command === 'prev') void previous()
        else if (command === 'next') void next()
        else if (command === 'like') likeCurrent()
        else if (command === 'dislike') void dislikeCurrent()
      }),
    []
  )
}

/** account: undefined while restoring (or offline), null when a login is needed. */
function fromRestore(result: Restore): {
  offline: boolean
  account: Account | null | undefined
  /** Signed in, but Yandex cannot be reached: only what was saved for offline listening works. */
  limited: boolean
} {
  if (result.status === 'ok') {
    return { offline: false, account: result.account, limited: result.offline === true }
  }
  if (result.status === 'offline') return { offline: true, account: undefined, limited: false }
  return { offline: false, account: null, limited: false }
}

function Page({
  route,
  account,
  onLogout
}: {
  route: Route
  account: Account
  onLogout: () => void
}): JSX.Element {
  switch (route.page) {
    case 'player':
      return <PlayerPage />
    case 'search':
      return <SearchPage focusSignal={route.focus} />
    case 'library':
      return <LibraryPage />
    case 'stats':
      return <StatsPage />
    case 'settings':
      return <SettingsPage account={account} onLogout={onLogout} />
    case 'collection':
      return <CollectionPage collectionRef={route.ref} />
    case 'similar':
      return <SimilarPage seed={route.seed} />
  }
}

class PageErrorBoundary extends Component<
  { routeKeyStr: string; children: ReactNode },
  { error: Error | null; errKey: string }
> {
  state = { error: null as Error | null, errKey: '' }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidUpdate(prevProps: { routeKeyStr: string }): void {
    if (prevProps.routeKeyStr !== this.props.routeKeyStr && this.state.error) {
      this.setState({ error: null, errKey: '' })
    }
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="empty-player">
          <p className="muted">Ошибка интерфейса: {this.state.error.message}</p>
          <button
            className="chip"
            onClick={() => {
              this.setState({ error: null })
              back()
            }}
          >
            Назад
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export default function App(): JSX.Element {
  // undefined: still restoring the saved session
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [offline, setOffline] = useState(false)
  const [limited, setLimited] = useState(false)
  const route = useRoute()
  const track = usePlayer(currentTrack)
  const playing = usePlayer((s) => s.playing)
  const uiMode = useUiMode()
  const [windowAction, setWindowAction] = useState<'idle' | WindowTransitionMode>('idle')
  const [maximized, setMaximized] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [bootPhase, setBootPhase] = useState<'splash' | 'expanding' | 'done'>(() =>
    uiMode === 'hud' ||
    (window as Window & { __TRASHEE_SKIP_SPLASH__?: boolean }).__TRASHEE_SKIP_SPLASH__ === true
      ? 'done'
      : 'splash'
  )
  const [minIntroDone, setMinIntroDone] = useState(false)
  const shellRef = useRef<HTMLDivElement>(null)
  const frameControls = useAnimationControls()
  const richBlur = useRichBlur()
  const weatherMode = useSettings((s) => s.weatherMode)
  const weatherGeoConsent = useSettings((s) => s.weatherGeoConsent)
  const actionStartRef = useRef(0)
  const minimizeDoneRef = useRef(false)
  const windowActionRef = useRef<'idle' | WindowTransitionMode>('idle')

  useEffect(() => {
    windowActionRef.current = windowAction
  }, [windowAction])

  useEffect(() => {
    void frameControls.start({
      opacity: 1,
      scale: 1,
      y: 0,
      ...(richBlur ? { filter: 'blur(0px)' } : {}),
      transition: { duration: 0.42, ease: [0.16, 1, 0.3, 1] }
    })
  }, [frameControls, richBlur])

  useEffect(() => {
    if (!isTauri) return
    let cancelled = false
    let offBloom: (() => void) | null = null
    let offDissolve: (() => void) | null = null
    let offEnsureVisible: (() => void) | null = null
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        Promise.all([
          listen<void>('window:ensure-visible', () => {
            if (cancelled) return
            frameControls.stop()
            frameControls.set({
              opacity: 1,
              scale: 1,
              y: 0,
              ...(richBlur ? { filter: 'blur(0px)' } : {})
            })
          }),
          listen<void>('update:prepare-dissolve', () => {
            if (cancelled) return
            hideSidebarVibrancy()
            frameControls.stop()
            void frameControls.start({
              opacity: 0,
              scale: 0.9,
              y: -18,
              ...(richBlur ? { filter: 'blur(10px)' } : {}),
              transition: { duration: 0.42, ease: [0.4, 0, 0.2, 1] }
            })
          }),
          listen<string>('update:bloom-in', (ev) => {
            if (cancelled) return
            const raw = ev.payload ?? ''
            frameControls.stop()
            frameControls.set({
              opacity: 0,
              scale: 0.88,
              y: -16,
              ...(richBlur ? { filter: 'blur(10px)' } : {})
            })
            void frameControls.start({
              opacity: 1,
              scale: 1,
              y: 0,
              ...(richBlur ? { filter: 'blur(0px)' } : {}),
              transition: { duration: 0.58, ease: [0.16, 1, 0.3, 1] }
            })
            if (raw) {
              showToast(`trashee обновлён до версии ${raw}`)
            }
          })
        ])
      )
      .then(([unsubEnsure, unsubDissolve, unsubBloom]) => {
        if (cancelled) {
          unsubEnsure()
          unsubDissolve()
          unsubBloom()
        } else {
          offEnsureVisible = unsubEnsure
          offDissolve = unsubDissolve
          offBloom = unsubBloom
        }
      })
      .catch(() => {})

    void import('@tauri-apps/api/core')
      .then(({ invoke }) =>
        invoke<{
          version: string
          accent: [number, number, number]
          resumePlayback: boolean
          resumePosition: number
        } | null>('update_consume_just_updated')
      )
      .then((marker) => {
        if (!cancelled && marker?.resumePlayback) {
          window.setTimeout(() => {
            if (!cancelled) void restoreResume(marker.resumePosition, 1000)
          }, 350)
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
      offEnsureVisible?.()
      offDissolve?.()
      offBloom?.()
    }
  }, [frameControls, richBlur])

  useEffect(() => {
    if (!isTauri) return
    const syncMax = (): void => {
      void rustWindow
        .isMaximized()
        .then(setMaximized)
        .catch(() => {})
    }
    syncMax()
    window.addEventListener('resize', syncMax)
    return () => window.removeEventListener('resize', syncMax)
  }, [])

  const maximizingRef = useRef(false)

  useEffect(() => {
    const restore = (): void => {
      const action = windowActionRef.current
      if (action !== 'minimizing' && action !== 'closing') return
      if (!minimizeDoneRef.current && performance.now() - actionStartRef.current < 450) return
      if (document.hidden) return
      minimizeDoneRef.current = false
      resetShellStyles(shellRef.current)
      setWindowAction('idle')
      frameControls.set({
        opacity: 0,
        scale: 0.94,
        y: 24,
        ...(richBlur ? { filter: 'blur(8px)' } : {})
      })
      void frameControls.start({
        opacity: 1,
        scale: 1,
        y: 0,
        ...(richBlur ? { filter: 'blur(0px)' } : {}),
        transition: { duration: 0.36, ease: [0.16, 1, 0.3, 1] }
      })
    }
    window.addEventListener('focus', restore)
    document.addEventListener('visibilitychange', restore)
    return () => {
      window.removeEventListener('focus', restore)
      document.removeEventListener('visibilitychange', restore)
    }
  }, [frameControls, richBlur])

  const startWindowAction = (nextAction: WindowTransitionMode): void => {
    if (windowActionRef.current !== 'idle') return
    actionStartRef.current = performance.now()
    minimizeDoneRef.current = false
    setWindowAction(nextAction)
  }

  const handleToggleMaximize = (): void => {
    if (windowActionRef.current !== 'idle' || maximizingRef.current) return
    maximizingRef.current = true
    void rustWindow
      .toggleMaximize()
      .then((nextMax) => setMaximized(nextMax))
      .catch(() => {})
      .finally(() => {
        window.setTimeout(() => {
          maximizingRef.current = false
        }, 120)
      })
  }
  const collapsed = useSettings((s) => s.sidebarCollapsed)
  const sidebarDock = useSettings((s) => s.sidebarDock)
  const sidebarDetached = useSettings((s) => s.sidebarDetached)
  const visualizer = useSettings((s) => s.visualizer)
  const motionLevel = useSettings((s) => s.motion)
  const glassStyle = useSettings((s) => s.glassStyle)
  const soundscape = useSettings((s) => s.soundscape)
  const uiSoundsVolume = useSettings((s) => s.uiSoundsVolume)
  const quietAutostart = useSettings((s) => s.quietAutostart)

  useEffect(() => {
    document.documentElement.dataset.glass = glassStyle
  }, [glassStyle])

  useEffect(() => {
    setSoundscape(soundscape, uiSoundsVolume, playing)
  }, [soundscape, uiSoundsVolume, playing])

  useEffect(() => {
    return () => setSoundscape('off', 0)
  }, [])

  useEffect(() => {
    const onCmdK = (ev: KeyboardEvent): void => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault()
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onCmdK)
    return () => window.removeEventListener('keydown', onCmdK)
  }, [])
  const sessionReady = account !== undefined || offline
  const showBootSplash = uiMode !== 'hud' && bootPhase === 'splash'
  const isBooting = uiMode !== 'hud' && bootPhase !== 'done'

  useEffect(() => {
    if (!showBootSplash) return
    if (!isTauri) {
      if (!quietAutostart) playUiSound('startup')
      return
    }
    if (!quietAutostart) {
      playUiSound('startup')
      return
    }
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<boolean>('is_autostart_launch'))
      .then((auto) => {
        if (!auto) playUiSound('startup')
      })
      .catch(() => playUiSound('startup'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (uiMode === 'hud' || bootPhase !== 'splash') return
    const delay = motionLevel === 'off' ? 120 : 1080
    const timer = window.setTimeout(() => setMinIntroDone(true), delay)
    return () => window.clearTimeout(timer)
  }, [uiMode, bootPhase, motionLevel])

  useEffect(() => {
    if (uiMode === 'hud' || bootPhase !== 'splash' || !sessionReady || !minIntroDone) return
    const raf = window.requestAnimationFrame(() => {
      setBootPhase(motionLevel === 'off' ? 'done' : 'expanding')
    })
    return () => window.cancelAnimationFrame(raf)
  }, [uiMode, bootPhase, sessionReady, minIntroDone, motionLevel])

  useEffect(() => {
    if (bootPhase !== 'expanding') return
    const timer = window.setTimeout(() => setBootPhase('done'), 700)
    return () => window.clearTimeout(timer)
  }, [bootPhase])

  useAccent()
  useSettingsEffects()
  useMiniPlayer()
  useDiscordPresence()
  useSyncPublisher()
  useEffect(() => connectUpdates(), [])
  useEffect(() => connectOffline(), [])
  const appInfo = useAppInfo()

  useEffect(() => {
    void window.api.restoreSession().then((result) => {
      const next = fromRestore(result)
      setOffline(next.offline)
      setLimited(next.limited)
      setAccount(next.account)
    })
  }, [])

  // Started without a connection: keep looking for it, and switch to the full app once it is back.
  useEffect(() => {
    if (!limited) return
    const retry = (): void => {
      void window.api.restoreSession().then((result) => {
        const next = fromRestore(result)
        if (next.account && !next.limited) {
          setLimited(false)
          setAccount(next.account)
        }
      })
    }
    window.addEventListener('online', retry)
    const timer = setInterval(retry, 30_000)
    return () => {
      window.removeEventListener('online', retry)
      clearInterval(timer)
    }
  }, [limited])

  const retryRestore = (): void => {
    setOffline(false)
    void window.api.restoreSession().then((result) => {
      const next = fromRestore(result)
      setOffline(next.offline)
      setLimited(next.limited)
      setAccount(next.account)
    })
  }

  const loginAgain = async (): Promise<void> => {
    await window.api.logout()
    setOffline(false)
    setAccount(null)
  }

  useEffect(() => {
    if (!account) return
    void loadLikedIds()
    void loadPins()
  }, [account])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey
      const typing =
        event.target instanceof HTMLElement &&
        /^(INPUT|TEXTAREA)$/.test(event.target.tagName) &&
        (event.target as HTMLInputElement).type !== 'range'

      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openSearch()
      } else if (
        (event.altKey && event.key === 'ArrowLeft') ||
        (event.metaKey && event.key === '[')
      ) {
        event.preventDefault()
        back()
      } else if (mod && event.key === 'ArrowRight') {
        event.preventDefault()
        void next()
      } else if (mod && event.key === 'ArrowLeft') {
        event.preventDefault()
        void previous()
      } else if (typing) {
        return
      } else if (event.code === 'Space') {
        event.preventDefault()
        toggle()
      } else if (event.key === 'ArrowRight') {
        seekBy(SEEK_STEP)
      } else if (event.key === 'ArrowLeft') {
        seekBy(-SEEK_STEP)
      } else if (event.key.toLowerCase() === 'l') {
        likeCurrent()
      } else if (event.key.toLowerCase() === 'd') {
        void dislikeCurrent()
      }
    }
    // The "back" button found on many mice.
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button === 3) back()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  const logout = async (): Promise<void> => {
    await window.api.logout()
    resetPlayer()
    resetLibrary()
    setAccount(null)
    resetNavigation()
  }

  let screen: JSX.Element
  if (account === undefined && offline) {
    screen = (
      <motion.div key="offline" className="fill" exit={{ opacity: 0 }}>
        <Suspense fallback={<div className="fill" />}>
          <Offline onRetry={retryRestore} onLoginAgain={() => void loginAgain()} />
        </Suspense>
      </motion.div>
    )
  } else if (account === undefined) {
    screen = <div key="splash" className="splash" />
  } else if (!account) {
    screen = (
      <motion.div
        key="login"
        className="fill"
        exit={
          richBlur ? { opacity: 0, scale: 1.04, filter: 'blur(10px)' } : { opacity: 0, scale: 1.04 }
        }
        transition={{ duration: 0.35 }}
      >
        <Suspense fallback={<div className="fill" />}>
          <Login onDone={setAccount} />
        </Suspense>
      </motion.div>
    )
  } else if (uiMode === 'hud') {
    screen = (
      <motion.div
        key="hud"
        className="fill"
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.98 }}
        transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}
      >
        <Suspense fallback={<div className="fill" />}>
          <SpatialHud account={account} />
        </Suspense>
        <ToastHost />
      </motion.div>
    )
  } else {
    screen = (
      <motion.div
        key="app"
        className={`app dock-${sidebarDock}${sidebarDetached ? ' detached' : ' attached'}`}
        style={{ ['--rail' as string]: collapsed ? SIDEBAR_WIDTH.collapsed : SIDEBAR_WIDTH.open }}
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }}
      >
        <Sidebar
          account={account}
          onLogout={() => void logout()}
          vibrancyEnabled={!isBooting && !showBootSplash && windowAction === 'idle'}
        />

        <div className="main-panel">
          <Ambient />
          <WeatherOverlay />
          <div className="titlebar" data-tauri-drag-region>
            <BackButton />
            {isTauri && (
              <div className="titlebar-right">
                <FallbackStatusPill />
                <button
                  type="button"
                  className="hud-launch-pill"
                  onClick={() => {
                    try {
                      localStorage.setItem(HUD_REQUESTED_VIEW_KEY, 'ambient')
                    } catch {
                      /* ignore storage errors */
                    }
                    const st = getComputedStyle(document.documentElement)
                    const ch = (k: string, d: number): number =>
                      Math.max(0, Math.min(255, Math.round(Number(st.getPropertyValue(k)) || d)))
                    const accent: [number, number, number] = [
                      ch('--ar', 255),
                      ch('--ag', 132),
                      ch('--ab', 112)
                    ]
                    hideSidebarVibrancy()
                    void import('@tauri-apps/api/core')
                      .then(({ invoke }) =>
                        invoke('transition_to_fullscreen', { accent, target: 'ambient' })
                      )
                      .catch(() => void rustHud.openFromMain())
                  }}
                  title="Огромный плеер на весь экран"
                >
                  <MonitorScreenIcon size={13} />
                  <span>Экран</span>
                </button>
                <button
                  type="button"
                  className="hud-launch-pill"
                  onClick={() => {
                    const st = getComputedStyle(document.documentElement)
                    const ch = (k: string, d: number): number =>
                      Math.max(0, Math.min(255, Math.round(Number(st.getPropertyValue(k)) || d)))
                    const accent: [number, number, number] = [
                      ch('--ar', 255),
                      ch('--ag', 132),
                      ch('--ab', 112)
                    ]
                    hideSidebarVibrancy()
                    void import('@tauri-apps/api/core')
                      .then(({ invoke }) => invoke('transition_to_fullscreen', { accent }))
                      .catch(() => void rustHud.openFromMain())
                  }}
                  title="Перейти в Spatial HUD (Alt+Space)"
                >
                  <span className="hud-launch-dot" aria-hidden="true" />
                  <span>HUD</span>
                </button>
                <WindowControls
                  maximized={maximized}
                  disabled={windowAction !== 'idle'}
                  onMinimize={() => startWindowAction('minimizing')}
                  onToggleMaximize={handleToggleMaximize}
                  onClose={() => startWindowAction('closing')}
                />
              </div>
            )}
          </div>

          <AnimatePresence>
            {route.page === 'player' && track && visualizer && (
              <motion.div
                key="visualizer"
                className="visualizer-slot"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.6 }}
              >
                <Visualizer />
              </motion.div>
            )}
          </AnimatePresence>

          <main className="content">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={routeKey(route)}
                className="page-frame"
                initial={
                  richBlur ? { opacity: 0, y: 20, filter: 'blur(8px)' } : { opacity: 0, y: 20 }
                }
                animate={
                  richBlur ? { opacity: 1, y: 0, filter: 'blur(0px)' } : { opacity: 1, y: 0 }
                }
                exit={
                  richBlur ? { opacity: 0, y: -14, filter: 'blur(6px)' } : { opacity: 0, y: -14 }
                }
                transition={{ duration: 0.26, ease: [0.2, 0.8, 0.2, 1] }}
              >
                <PageErrorBoundary routeKeyStr={routeKey(route)}>
                  <Suspense fallback={<div className="fill" />}>
                    <Page route={route} account={account} onLogout={() => void logout()} />
                  </Suspense>
                </PageErrorBoundary>
              </motion.div>
            </AnimatePresence>
          </main>

          <ToastHost />

          <AnimatePresence>
            {route.page !== 'player' && track && (
              <MiniBar key="mini" onOpen={() => navigate({ page: 'player' })} />
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    )
  }

  const showFloatingControls = isTauri && uiMode !== 'hud' && (!account || offline)
  const hasFloatingSidebar = Boolean(
    account && !offline && uiMode !== 'hud' && !showBootSplash && sidebarDetached
  )
  const hasDockedSidebar = Boolean(
    account && !offline && uiMode !== 'hud' && !showBootSplash && !sidebarDetached
  )

  return (
    <MotionConfig reducedMotion={motionLevel === 'full' ? 'user' : 'always'}>
      <motion.div
        className="window-frame"
        initial={
          richBlur
            ? { opacity: 0, scale: 0.95, y: 14, filter: 'blur(8px)' }
            : { opacity: 0, scale: 0.95, y: 14 }
        }
        animate={frameControls}
      >
        <div
          ref={shellRef}
          className={`window-shell${maximized ? ' maximized' : ''}${hasFloatingSidebar ? ' floating-sidebar' : ''}${hasDockedSidebar ? ' docked-sidebar' : ''}${isBooting ? ' boot-animating' : ''}${showBootSplash ? ' boot-compact' : ''}`}
        >
          <div
            className={`boot-stage${isBooting ? ' is-booting' : ''}${showBootSplash ? ' is-hidden' : ''}`}
          >
            {showFloatingControls && (
              <WindowControls
                floating
                maximized={maximized}
                disabled={windowAction !== 'idle'}
                onMinimize={() => startWindowAction('minimizing')}
                onToggleMaximize={handleToggleMaximize}
                onClose={() => startWindowAction('closing')}
              />
            )}
            <AnimatePresence mode="wait">{screen}</AnimatePresence>
            <Suspense fallback={null}>
              <PlaylistPicker />
              <ShareDialog />
              <UpdateDialog currentVersion={appInfo?.version ?? ''} />
              <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
            </Suspense>
            <WeatherConsentDialog
              open={
                Boolean(account) &&
                !offline &&
                uiMode !== 'hud' &&
                !showBootSplash &&
                weatherMode === 'auto' &&
                weatherGeoConsent === 'pending'
              }
            />
          </div>
          <AnimatePresence>{showBootSplash && <BootSplash />}</AnimatePresence>
        </div>
      </motion.div>
      {windowAction !== 'idle' && (
        <Suspense fallback={null}>
          <ParticleDissolve
            mode={windowAction}
            shellRef={shellRef}
            reduced={motionLevel !== 'full'}
            onDone={() => {
              if (windowAction === 'closing') {
                void rustWindow.close()
              } else if (windowAction === 'minimizing') {
                minimizeDoneRef.current = true
                void rustWindow.minimize()
              }
            }}
          />
        </Suspense>
      )}
    </MotionConfig>
  )
}
