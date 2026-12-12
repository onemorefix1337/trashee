import type { JSX } from 'react'

export interface WindowControlsProps {
  maximized: boolean
  disabled?: boolean
  floating?: boolean
  onMinimize: () => void
  onToggleMaximize: () => void
  onClose: () => void
}

export default function WindowControls({
  maximized,
  disabled = false,
  floating = false,
  onMinimize,
  onToggleMaximize,
  onClose
}: WindowControlsProps): JSX.Element {
  return (
    <div
      className={`win-controls${floating ? ' floating' : ''}`}
      role="group"
      aria-label="Управление окном"
    >
      <button
        type="button"
        className="win-btn min"
        disabled={disabled}
        onClick={onMinimize}
        aria-label="Свернуть"
        title="Свернуть"
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            className="win-glyph-drop"
            d="M5.25 4.75 8 7.45l2.75-2.7"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M4.25 11.25h7.5"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
          />
        </svg>
      </button>

      <button
        type="button"
        className="win-btn max"
        disabled={disabled}
        onClick={onToggleMaximize}
        aria-label={maximized ? 'Восстановить' : 'Развернуть'}
        title={maximized ? 'Восстановить' : 'Развернуть'}
      >
        {maximized ? (
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect
              x="3.3"
              y="5.3"
              width="7.1"
              height="7.1"
              rx="1.85"
              stroke="currentColor"
              strokeWidth="1.45"
            />
            <path
              className="win-glyph-backpane"
              d="M5.75 5.3v-.75a1.5 1.5 0 0 1 1.5-1.5h4.2a1.5 1.5 0 0 1 1.5 1.5v4.2a1.5 1.5 0 0 1-1.5 1.5h-.75"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect
              x="3.65"
              y="3.65"
              width="8.7"
              height="8.7"
              rx="2.35"
              stroke="currentColor"
              strokeWidth="1.45"
            />
            <path
              className="win-glyph-header"
              d="M5.9 6.1h4.2"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
          </svg>
        )}
      </button>

      <span className="win-sep" aria-hidden="true" />

      <button
        type="button"
        className="win-btn close"
        disabled={disabled}
        onClick={onClose}
        aria-label="Закрыть"
        title="Закрыть"
      >
        <svg className="win-glyph-close" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M5 5l6 6M11 5l-6 6"
            stroke="currentColor"
            strokeWidth="1.55"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  )
}
