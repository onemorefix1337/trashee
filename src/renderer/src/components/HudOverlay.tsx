import { Suspense, lazy, useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { listen } from '@tauri-apps/api/event'
import { MotionConfig, motion } from 'motion/react'
import type { Account } from '../../../shared/types'
import { isTauri, rustAudio, rustHud } from '../lib/tauri-bridge'
import { playUiSound } from '../lib/ui-sounds'
import { loadLikedIds, refreshPlayerFromRust } from '../store/player'
import { reloadSettings, useSettings } from '../store/settings'
import SpatialHud from './SpatialHud'
import ToastHost from './ToastHost'

const PlaylistPicker = lazy(() => import('./PlaylistPicker'))

const FALLBACK_ACCOUNT: Account = { uid: 0, login: 'trashee', hasPlus: false }
const EXIT_DURATION_MS = 360

export default function HudOverlay(): JSX.Element {
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [hotkey, setHotkey] = useState('Alt+Space')
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rafRef = useRef<number | null>(null)
  const glassStyle = useSettings((s) => s.glassStyle)

  useEffect(() => {
    document.documentElement.dataset.glass = glassStyle
  }, [glassStyle])

  const clearTimers = (): void => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }

  const triggerOpen = useCallback(() => {
    clearTimers()
    playUiSound('hudOpen')
    // Ensure one compositor frame settles in the closed pose so opening animates cleanly on GPU.
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null
        setOpen(true)
      })
    })
  }, [])

  const requestClose = useCallback(() => {
    clearTimers()
    playUiSound('hudClose')
    setOpen(false)
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null
      void rustHud.hide()
    }, EXIT_DURATION_MS)
  }, [])

  useEffect(() => {
    void rustAudio.setVisualizerActive(open)
    return () => {
      void rustAudio.setVisualizerActive(false)
    }
  }, [open])

  useEffect(() => {
    void rustHud
      .getHotkey()
      .then((hk) => {
        if (hk) setHotkey(hk)
      })
      .catch(() => {})

    void window.api
      .restoreSession()
      .then((res) => {
        if (res.status === 'ok') {
          setAccount(res.account)
          void loadLikedIds()
        } else {
          setAccount(null)
        }
      })
      .catch(() => setAccount(null))

    let cancelled = false
    let unsubOpen: (() => void) | null = null
    let unsubClose: (() => void) | null = null

    const handleOpen = (): void => {
      reloadSettings()
      triggerOpen()
      refreshPlayerFromRust()
      void loadLikedIds()
      void window.api.restoreSession().then((res) => {
        if (res.status === 'ok') {
          setAccount(res.account)
        }
      })
    }

    if (isTauri) {
      void Promise.all([
        listen<void>('hud:open', handleOpen),
        listen<void>('hud:close', requestClose)
      ])
        .then(([offOpen, offClose]) => {
          if (cancelled) {
            offOpen()
            offClose()
            return
          }
          unsubOpen = offOpen
          unsubClose = offClose
          void rustHud.ready()
        })
        .catch(() => {
          if (!cancelled) void rustHud.ready()
        })
    } else {
      unsubOpen = rustHud.onOpen(handleOpen)
      unsubClose = rustHud.onClose(requestClose)
      void rustHud.ready()
    }

    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        requestClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      clearTimers()
      unsubOpen?.()
      unsubClose?.()
      window.removeEventListener('keydown', onKey)
    }
  }, [triggerOpen, requestClose])

  return (
    <MotionConfig reducedMotion="user">
      {account !== null && (
        <SpatialHud
          account={account ?? FALLBACK_ACCOUNT}
          overlay
          open={open}
          hotkey={hotkey}
          onRequestClose={requestClose}
        />
      )}
      {account === null && (
        <motion.div
          className="hud-root hud-overlay"
          style={{ justifyContent: 'center', pointerEvents: open ? 'auto' : 'none' }}
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) requestClose()
          }}
          initial={false}
          animate={open ? { opacity: 1, scale: 1, y: 0 } : { opacity: 0, scale: 0.9, y: 18 }}
          transition={{ type: 'spring', stiffness: 280, damping: 24 }}
        >
          <div className="hud-glass" style={{ padding: '22px 28px', borderRadius: 20 }}>
            <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>
              Сначала войдите в trashee
            </div>
            <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.65)', marginBottom: 14 }}>
              После входа Spatial HUD открывается поверх всех окон по {hotkey}.
            </div>
            <button className="hud-pill-btn" onClick={requestClose}>
              Закрыть
            </button>
          </div>
        </motion.div>
      )}
      <Suspense fallback={null}>
        <PlaylistPicker />
      </Suspense>
      <ToastHost />
    </MotionConfig>
  )
}
