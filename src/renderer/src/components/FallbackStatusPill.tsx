import { useEffect, useState, type JSX } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { isTauri, rustAudio, type FallbackStatus } from '../lib/tauri-bridge'
import { currentTrack, usePlayer } from '../store/player'

export default function FallbackStatusPill(): JSX.Element | null {
  const trackId = usePlayer((s) => currentTrack(s)?.id ?? null)
  const [status, setStatus] = useState<FallbackStatus | null>(null)

  useEffect(() => {
    if (!isTauri) return
    return rustAudio.onFallbackStatus((ev) => {
      if (ev.phase === 'done') {
        setStatus((prev) => (prev && prev.trackId === ev.trackId ? null : prev))
      } else {
        setStatus(ev)
      }
    })
  }, [])

  const active =
    status &&
    (status.phase === 'searching' || status.phase === 'downloading') &&
    (!trackId || status.trackId === trackId)
      ? status
      : null

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          key="fallback-status"
          className="fallback-status-pill"
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, x: 10, scale: 0.94 }}
          animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={{ opacity: 0, x: 8, scale: 0.94 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        >
          <span className="fallback-status-spinner" aria-hidden="true" />
          <span>
            {active.phase === 'searching' ? 'Ищем без цензуры…' : 'Грузим без цензуры…'}
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
