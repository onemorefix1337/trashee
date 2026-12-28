import { useId, type JSX } from 'react'
import { useSettings } from '../store/settings'

// Same five bars as resources/icon.svg: x offset from the first bar, and height.
const BARS = [
  { x: 0, y: 150, height: 200 },
  { x: 100, y: 70, height: 360 },
  { x: 200, y: 0, height: 500 },
  { x: 300, y: 100, height: 300 },
  { x: 400, y: 170, height: 160 }
]

const ICON_PALETTES: Record<string, [string, string, string]> = {
  default: ['#ff6b8b', '#ff9a62', '#8f6bff'],
  oled: ['#ffffff', '#d4d4d8', '#71717a'],
  gradient: ['#38bdf8', '#818cf8', '#e879f9'],
  neon: ['#00f5d4', '#00bbf9', '#9b5de5'],
  vinyl: ['#fbbf24', '#f59e0b', '#78350f'],
  retro: ['#f43f5e', '#fb923c', '#facc15']
}

/** The trashee mark; with `animated` the bars bounce like an equalizer. */
export default function Logo({
  size = 96,
  animated = false
}: {
  size?: number
  animated?: boolean
}): JSX.Element {
  const gradient = useId()
  const iconTheme = useSettings((s) => s.appIconTheme)
  const [c0, c1, c2] = ICON_PALETTES[iconTheme] ?? ICON_PALETTES.default
  return (
    <svg
      className={`logo${animated ? ' animated' : ''}`}
      width={size}
      height={(size * 540) / 504}
      viewBox="-20 -20 504 540"
      role="img"
      aria-label="trashee"
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={c0} />
          <stop offset="0.55" stopColor={c1} />
          <stop offset="1" stopColor={c2} />
        </linearGradient>
      </defs>
      {BARS.map((bar, i) => (
        <rect
          key={bar.x}
          className="logo-bar"
          x={bar.x}
          y={bar.y}
          width={64}
          height={bar.height}
          rx={32}
          fill={`url(#${gradient})`}
          style={{ animationDelay: `${-i * 0.23}s`, animationDuration: `${1.1 + (i % 3) * 0.25}s` }}
        />
      ))}
    </svg>
  )
}
