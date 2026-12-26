import { useRef, type JSX } from 'react'
import { motion } from 'motion/react'
import {
  decodeAudioPreset,
  encodeAudioPresetCode,
  encodeAudioPresetJson
} from '../../../shared/audio-preset'
import { EQ_BANDS, EQ_LIMIT_DB, EQ_PRESETS } from '../../../shared/settings'
import { updateSettings, useSettings } from '../store/settings'
import { showToast } from '../store/toast'

const bandLabel = (hz: number): string => (hz >= 1000 ? `${hz / 1000}k` : String(hz))

/** Ten-band equalizer: presets on top, one vertical slider per frequency. */
export default function EqualizerPanel(): JSX.Element {
  const preset = useSettings((s) => s.eqPreset)
  const gains = useSettings((s) => s.eqGains)
  const fileRef = useRef<HTMLInputElement>(null)

  const setBand = (band: number, gain: number): void => {
    updateSettings({
      eqPreset: 'custom',
      eqGains: gains.map((current, i) => (i === band ? gain : current))
    })
  }

  const applyRaw = (raw: string): boolean => {
    const parsed = decodeAudioPreset(raw)
    if (!parsed) return false
    updateSettings({ eqPreset: parsed.eqPreset, eqGains: parsed.eqGains })
    return true
  }

  const copyCode = async (): Promise<void> => {
    try {
      await window.api.copy(encodeAudioPresetCode({ eqPreset: preset, eqGains: gains }))
      showToast('Код эквалайзера скопирован')
    } catch {
      showToast('Не удалось скопировать код')
    }
  }

  const saveJson = (): void => {
    const blob = new Blob([encodeAudioPresetJson({ eqPreset: preset, eqGains: gains })], {
      type: 'application/json'
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `trashee-eq-${preset || 'preset'}.json`
    a.click()
    URL.revokeObjectURL(url)
    showToast('Файл эквалайзера сохранён')
  }

  const importPreset = async (): Promise<void> => {
    try {
      const raw = await navigator.clipboard.readText()
      if (applyRaw(raw)) {
        showToast('Пресет эквалайзера импортирован')
        return
      }
      fileRef.current?.click()
    } catch {
      fileRef.current?.click()
    }
  }

  return (
    <div className="eq-panel">
      <div className="eq-presets">
        {EQ_PRESETS.map((item) => (
          <motion.button
            key={item.id}
            className={`chip${preset === item.id ? ' on' : ''}`}
            onClick={() => updateSettings({ eqPreset: item.id, eqGains: item.gains })}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.93 }}
          >
            {item.label}
          </motion.button>
        ))}
        {preset === 'custom' && <span className="chip static on">Свой</span>}
        <button type="button" className="chip" onClick={() => void copyCode()}>
          Код
        </button>
        <button type="button" className="chip" onClick={saveJson}>
          JSON
        </button>
        <button type="button" className="chip" onClick={() => void importPreset()}>
          Импорт
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json,text/plain"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            void file.text().then((txt) => {
              showToast(applyRaw(txt) ? 'Пресет загружен из файла' : 'Неверный формат пресета')
            })
          }}
        />
      </div>

      <div className="eq-bands">
        {EQ_BANDS.map((hz, band) => (
          <label key={hz} className="eq-band">
            <span className="eq-gain">{gains[band] > 0 ? `+${gains[band]}` : gains[band]}</span>
            <input
              type="range"
              className="eq-slider"
              min={-EQ_LIMIT_DB}
              max={EQ_LIMIT_DB}
              step={1}
              value={gains[band]}
              onChange={(event) => setBand(band, Number(event.target.value))}
              onDoubleClick={() => setBand(band, 0)}
              aria-label={`${hz} Гц`}
            />
            <span className="eq-hz">{bandLabel(hz)}</span>
          </label>
        ))}
      </div>
    </div>
  )
}
