import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import type { Account } from '../../../shared/types'
import { rustAudio, rustHud } from '../lib/tauri-bridge'
import { loadLikedIds } from '../store/player'
import PlaylistPicker from './PlaylistPicker'
import SpatialHud from './SpatialHud'
import ToastHost from './ToastHost'

const FALLBACK_ACCOUNT: Account = { uid: 0, login: 'trashee', hasPlus: false }
const EXIT_DURATION_MS = 380

export default function HudOverlay(): JSX.Element {
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [visible, setVisible] = useState(true)
  const [closing, setClosing] = useState(false)
  const [openSeq, setOpenSeq] = useState(1)
  const [hotkey, setHotkey] = useState('Alt+Space')
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const visibleRef = useRef(true)

  useEffect(() => {
    visibleRef.current = visible
  }, [visible])

  const clearHideTimer = (): void => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }

  const requestClose = useCallback(() => {
    clearHideTimer()
    setClosing(true)
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null
      setVisible(false)
      setClosing(false)
      void rustHud.hide()
    }, EXIT_DURATION_MS)
  }, [])

  useEffect(() => {
    void rustAudio.setVisualizerActive(visible && !closing)
    return () => {
      void rustAudio.setVisualizerActive(false)
    }
  }, [visible, closing])

  useEffect(() => {
    void rustHud
      .getHotkey()
      .then((hk) => {
        if (hk) setHotkey(hk)
      })
      .catch(() => {})

    void rustHud.ready()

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

    const unsubOpen = rustHud.onOpen(() => {
      clearHideTimer()
      setClosing(false)
      if (!visibleRef.current) {
        setOpenSeq((s) => s + 1)
      }
      setVisible(true)
      void loadLikedIds()
      void window.api.restoreSession().then((res) => {
        if (res.status === 'ok') {
          setAccount(res.account)
        }
      })
    })
    const unsubClose = rustHud.onClose(() => {
      requestClose()
    })

    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        requestClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      clearHideTimer()
      unsubOpen()
      unsubClose()
      window.removeEventListener('keydown', onKey)
    }
  }, [requestClose])

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {visible && account !== null && (
          <SpatialHud
            key={`hud-${openSeq}`}
            account={account ?? FALLBACK_ACCOUNT}
            overlay
            closing={closing}
            openSeq={openSeq}
            hotkey={hotkey}
            onRequestClose={requestClose}
          />
        )}
        {visible && account === null && (
          <motion.div
            key={`hud-unauth-${openSeq}`}
            className="hud-root hud-overlay"
            style={{ justifyContent: 'center' }}
            onClick={(ev) => {
              if (ev.target === ev.currentTarget) requestClose()
            }}
            initial={{ opacity: 0, scale: 0.88, y: 18 }}
            animate={
              closing
                ? { opacity: 0, scale: 0.88, y: 18 }
                : { opacity: 1, scale: 1, y: 0 }
            }
            exit={{ opacity: 0, scale: 0.88, y: 18 }}
            transition={{ type: 'spring', stiffness: 290, damping: 24 }}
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
      </AnimatePresence>
      <PlaylistPicker />
      <ToastHost />
    </MotionConfig>
  )
}
