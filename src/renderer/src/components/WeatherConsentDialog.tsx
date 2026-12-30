import { AnimatePresence, motion } from 'motion/react'
import { useState, type JSX } from 'react'
import { updateSettings } from '../store/settings'

interface Props {
  open: boolean
}

export default function WeatherConsentDialog({ open }: Props): JSX.Element {
  const [cityInput, setCityInput] = useState('')
  const [showCity, setShowCity] = useState(false)

  const allow = (): void => {
    const city = cityInput.trim()
    updateSettings({
      weatherGeoConsent: 'granted',
      weatherMode: 'auto',
      ...(city ? { weatherCity: city } : {})
    })
  }

  const deny = (): void => {
    updateSettings({
      weatherGeoConsent: 'denied'
    })
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-backdrop weather-consent-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <motion.div
            className="modal weather-consent-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="weather-consent-title"
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 8 }}
            transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="weather-consent-head">
              <div className="weather-consent-icon" aria-hidden="true">
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
                  <circle cx="12" cy="10" r="3" />
                </svg>
              </div>
              <h2 id="weather-consent-title" className="modal-title">
                Можно ли использовать службы геолокации для просмотра погоды?
              </h2>
            </div>

            <p className="weather-consent-text">
              trashee определит примерный город по IP и запросит текущую погоду в Open-Meteo, чтобы
              подбирать эффекты снега, дождя, тумана или ночного неба. Точные координаты никуда не
              сохраняются.
            </p>

            {showCity ? (
              <div className="weather-consent-city">
                <input
                  type="text"
                  className="settings-text-input"
                  placeholder="Город вручную (например, Москва)"
                  value={cityInput}
                  onChange={(e) => setCityInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && cityInput.trim()) allow()
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                className="weather-consent-link"
                onClick={() => setShowCity(true)}
              >
                Указать город вручную
              </button>
            )}

            <div className="modal-actions">
              <button type="button" className="btn-ghost" onClick={deny}>
                Не использовать
              </button>
              <button type="button" className="btn-primary" onClick={allow}>
                Разрешить
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
