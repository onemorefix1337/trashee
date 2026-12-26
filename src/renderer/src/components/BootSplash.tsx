import { useId, type JSX } from 'react'
import { motion } from 'motion/react'
import { useRichBlur } from '../lib/motion'

const BARS = [
  { x: 0, y: 150, height: 200, delay: 0.14, duration: 1.1 },
  { x: 100, y: 70, height: 360, delay: 0.07, duration: 1.35 },
  { x: 200, y: 0, height: 500, delay: 0.0, duration: 1.55 },
  { x: 300, y: 100, height: 300, delay: 0.07, duration: 1.2 },
  { x: 400, y: 170, height: 160, delay: 0.14, duration: 1.4 }
]

const LETTERS = 'trashee'.split('')

/** Compact floating splash shown in a small pill window before expanding into the main app. */
export default function BootSplash(): JSX.Element {
  const gradient = useId()
  const richBlur = useRichBlur()

  return (
    <motion.div
      key="boot-splash"
      className="boot-splash"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={
        richBlur ? { opacity: 0, scale: 1.08, filter: 'blur(12px)' } : { opacity: 0, scale: 1.08 }
      }
      transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
    >
      <motion.div
        className="boot-orb boot-orb-a"
        aria-hidden="true"
        animate={{ scale: [0.92, 1.14, 0.92], opacity: [0.45, 0.72, 0.45] }}
        transition={{ duration: 2.6, repeat: Infinity, ease: 'easeInOut' }}
      />
      <motion.div
        className="boot-orb boot-orb-b"
        aria-hidden="true"
        animate={{ scale: [1.08, 0.88, 1.08], opacity: [0.35, 0.62, 0.35] }}
        transition={{ duration: 3.1, repeat: Infinity, ease: 'easeInOut' }}
      />

      <div className="boot-mark">
        <svg
          className="logo animated boot-logo"
          width={56}
          height={(56 * 540) / 504}
          viewBox="-20 -20 504 540"
          role="img"
          aria-label="trashee"
        >
          <defs>
            <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#ff6b8b" />
              <stop offset="0.55" stopColor="#ff9a62" />
              <stop offset="1" stopColor="#8f6bff" />
            </linearGradient>
          </defs>
          {BARS.map((bar, i) => (
            <motion.g
              key={bar.x}
              style={{ transformOrigin: `${bar.x + 32}px 250px` }}
              initial={{ scaleY: 0.16, opacity: 0, y: 26 }}
              animate={{ scaleY: 1, opacity: 1, y: 0 }}
              transition={{
                duration: 0.48,
                delay: 0.08 + bar.delay,
                ease: [0.16, 1, 0.3, 1]
              }}
            >
              <rect
                className="logo-bar"
                x={bar.x}
                y={bar.y}
                width={64}
                height={bar.height}
                rx={32}
                fill={`url(#${gradient})`}
                style={{
                  animationDelay: `${-i * 0.23}s`,
                  animationDuration: `${bar.duration}s`
                }}
              />
            </motion.g>
          ))}
        </svg>

        <div className="boot-wordmark" aria-hidden="true">
          {LETTERS.map((ch, idx) => (
            <motion.span
              key={idx}
              className="boot-letter"
              initial={richBlur ? { opacity: 0, y: 8, filter: 'blur(6px)' } : { opacity: 0, y: 8 }}
              animate={richBlur ? { opacity: 1, y: 0, filter: 'blur(0px)' } : { opacity: 1, y: 0 }}
              transition={{
                duration: 0.38,
                delay: 0.18 + idx * 0.032,
                ease: [0.16, 1, 0.3, 1]
              }}
            >
              {ch}
            </motion.span>
          ))}
        </div>
      </div>

      <div className="boot-meter" aria-hidden="true">
        <motion.div
          className="boot-meter-bar"
          animate={{ x: ['-100%', '220%'] }}
          transition={{ duration: 1.25, repeat: Infinity, ease: [0.4, 0, 0.2, 1] }}
        />
      </div>
    </motion.div>
  )
}
