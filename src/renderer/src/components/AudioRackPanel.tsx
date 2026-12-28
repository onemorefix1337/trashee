import { useRef, useState, type JSX } from 'react'
import { motion } from 'motion/react'
import {
  decodeAudioPreset,
  encodeAudioPresetCode,
  encodeAudioPresetJson
} from '../../../shared/audio-preset'
import { DSP_PRESETS, sanitizeDsp, type BassMode, type DspSettings } from '../../../shared/dsp'
import { EQ_BANDS, EQ_LIMIT_DB, EQ_PRESETS } from '../../../shared/settings'
import { playUiSound } from '../lib/ui-sounds'
import { replaceDsp, updateDsp, useDsp } from '../store/dsp'
import { updateSettings, useSettings } from '../store/settings'
import { showToast } from '../store/toast'

const bandLabel = (hz: number): string => (hz >= 1000 ? `${hz / 1000}k` : String(hz))

function EqCurve({
  gains,
  onChangeBand
}: {
  gains: number[]
  onChangeBand: (band: number, gain: number) => void
}): JSX.Element {
  const w = 480
  const h = 92
  const padX = 16
  const padY = 12
  const [dragBand, setDragBand] = useState<number | null>(null)

  const points = gains.map((g, i) => {
    const x = padX + (i / (gains.length - 1)) * (w - padX * 2)
    const y = h / 2 - (g / EQ_LIMIT_DB) * (h / 2 - padY)
    return { x, y }
  })
  const linePath = points
    .map((p, i) => {
      if (i === 0) return `M ${p.x} ${p.y}`
      const prev = points[i - 1]
      const cx = (prev.x + p.x) / 2
      return `C ${cx} ${prev.y}, ${cx} ${p.y}, ${p.x} ${p.y}`
    })
    .join(' ')
  const fillPath = `${linePath} L ${points[points.length - 1].x} ${h} L ${points[0].x} ${h} Z`

  const updateFromClientY = (band: number, clientY: number, svg: SVGSVGElement): void => {
    const rect = svg.getBoundingClientRect()
    if (rect.height <= 0) return
    const relY = ((clientY - rect.top) / rect.height) * h
    const rawGain = ((h / 2 - relY) / (h / 2 - padY)) * EQ_LIMIT_DB
    const clamped = Math.max(-EQ_LIMIT_DB, Math.min(EQ_LIMIT_DB, Math.round(rawGain * 2) / 2))
    onChangeBand(band, clamped)
  }

  return (
    <svg
      className="rack-curve"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-label="Интерактивная кривая АЧХ"
      style={{ touchAction: 'none', cursor: dragBand !== null ? 'grabbing' : 'ns-resize' }}
      onPointerMove={(e) => {
        if (dragBand === null) return
        updateFromClientY(dragBand, e.clientY, e.currentTarget)
      }}
      onPointerUp={() => setDragBand(null)}
      onPointerCancel={() => setDragBand(null)}
    >
      <defs>
        <linearGradient id="rackCurveFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgb(var(--accent) / 0.42)" />
          <stop offset="100%" stopColor="rgb(var(--accent) / 0.0)" />
        </linearGradient>
      </defs>
      <line
        x1={padX}
        y1={h / 2}
        x2={w - padX}
        y2={h / 2}
        stroke="rgba(255,255,255,0.12)"
        strokeDasharray="3 4"
      />
      <path d={fillPath} fill="url(#rackCurveFill)" />
      <path
        d={linePath}
        fill="none"
        stroke="rgb(var(--accent))"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      {points.map((p, i) => (
        <g key={i}>
          <circle
            cx={p.x}
            cy={p.y}
            r="14"
            fill="transparent"
            onPointerDown={(e) => {
              e.currentTarget.ownerSVGElement?.setPointerCapture?.(e.pointerId)
              setDragBand(i)
              if (e.currentTarget.ownerSVGElement) {
                updateFromClientY(i, e.clientY, e.currentTarget.ownerSVGElement)
              }
            }}
          />
          <circle
            cx={p.x}
            cy={p.y}
            r={dragBand === i ? '5.2' : '3.6'}
            fill="#fff"
            stroke="rgb(var(--accent))"
            strokeWidth="1.8"
            style={{ pointerEvents: 'none' }}
          />
        </g>
      ))}
    </svg>
  )
}

function RackRange({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (v: number) => string
  onChange: (v: number) => void
}): JSX.Element {
  return (
    <label className="rack-slider-row">
      <span className="rack-slider-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="rack-slider-val">{format(value)}</span>
    </label>
  )
}

/** Modular audio rack inspired by ViPERFX (clean-room MIT DSP in Rust, zero root needed). */
export default function AudioRackPanel(): JSX.Element {
  const eqPreset = useSettings((s) => s.eqPreset)
  const eqGains = useSettings((s) => s.eqGains)
  const deviceProfiles = useSettings((s) => s.audioDeviceProfiles)
  const dsp = useDsp((s) => s)
  const [proOpen, setProOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const saveDeviceProfile = (key: string, label: string): void => {
    updateSettings({
      audioDeviceProfiles: {
        ...deviceProfiles,
        [key]: { label, eqPreset, eqGains: [...eqGains] }
      }
    })
    playUiSound('confirm')
    showToast(`Профиль «${label}» сохранён`)
  }

  const applyDeviceProfile = (key: string): void => {
    const prof = deviceProfiles[key]
    if (!prof) return
    playUiSound('tap')
    updateSettings({ eqPreset: prof.eqPreset, eqGains: [...prof.eqGains] })
    showToast(`Профиль «${prof.label}» применён`)
  }

  const setBand = (band: number, gain: number): void => {
    updateSettings({
      eqPreset: 'custom',
      eqGains: eqGains.map((current, i) => (i === band ? gain : current))
    })
  }

  const applyPreset = (id: string): void => {
    const p = DSP_PRESETS.find((x) => x.id === id)
    if (!p) return
    playUiSound('tap')
    updateDsp({ enabled: true, ...p.patch })
    if (p.speed !== undefined) updateSettings({ speed: p.speed })
    showToast(`Аудио-профиль: ${p.label}`)
  }

  const applyImported = (raw: string): boolean => {
    const parsed = decodeAudioPreset(raw)
    if (!parsed) return false
    if (parsed.dsp) replaceDsp(sanitizeDsp(parsed.dsp))
    updateSettings({
      eqPreset: parsed.eqPreset,
      eqGains: parsed.eqGains
    })
    return true
  }

  const exportCode = async (): Promise<void> => {
    const code = encodeAudioPresetCode({ eqGains, eqPreset, dsp })
    try {
      await window.api.copy(code)
      playUiSound('confirm')
      showToast('Код пресета скопирован')
    } catch {
      showToast('Не удалось скопировать код')
    }
  }

  const exportFile = (): void => {
    const json = encodeAudioPresetJson({ eqGains, eqPreset, dsp })
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `trashee-audio-${eqPreset || 'preset'}.json`
    a.click()
    URL.revokeObjectURL(url)
    playUiSound('confirm')
    showToast('Файл пресета сохранён')
  }

  const importPreset = async (): Promise<void> => {
    try {
      const raw = await navigator.clipboard.readText()
      if (applyImported(raw)) {
        playUiSound('confirm')
        showToast('Пресет импортирован из буфера')
        return
      }
      fileInputRef.current?.click()
    } catch {
      fileInputRef.current?.click()
    }
  }

  const patch = (p: Partial<DspSettings>): void => updateDsp(p)

  return (
    <div className="eq-panel rack-panel">
      <div className="rack-head">
        <div className="rack-title-wrap">
          <strong>Аудио-рэк</strong>
          <span className="muted">DSP на Rust · нулевая нагрузка в bypass</span>
        </div>
        <div className="rack-actions">
          <button
            type="button"
            className={`chip${dsp.enabled ? ' on' : ''}`}
            onClick={() => patch({ enabled: !dsp.enabled })}
          >
            {dsp.enabled ? 'DSP Вкл' : 'Bypass'}
          </button>
          <button
            type="button"
            className={`chip${proOpen ? ' on' : ''}`}
            onClick={() => setProOpen((v) => !v)}
          >
            {proOpen ? 'Скрыть Pro' : 'Pro-модули'}
          </button>
          <button type="button" className="chip" onClick={() => void exportCode()}>
            Код
          </button>
          <button type="button" className="chip" onClick={exportFile}>
            JSON
          </button>
          <button type="button" className="chip" onClick={() => void importPreset()}>
            Импорт
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json,text/plain"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              void file.text().then((txt) => {
                if (applyImported(txt)) {
                  playUiSound('confirm')
                  showToast('Пресет загружен из файла')
                } else {
                  playUiSound('error')
                  showToast('Неверный формат пресета')
                }
              })
            }}
          />
        </div>
      </div>

      <div className="eq-presets">
        {DSP_PRESETS.map((item) => (
          <motion.button
            key={item.id}
            type="button"
            className="chip"
            onClick={() => applyPreset(item.id)}
            whileHover={{ scale: 1.04 }}
            whileTap={{ scale: 0.94 }}
          >
            {item.label}
          </motion.button>
        ))}
      </div>

      <div className="eq-presets" style={{ alignItems: 'center' }}>
        <span className="muted" style={{ fontSize: 11.5, marginRight: 2 }}>
          Устройства:
        </span>
        {[
          { key: 'headphones', label: 'Наушники' },
          { key: 'speakers', label: 'Колонки' },
          { key: 'bluetooth', label: 'Bluetooth' }
        ].map((dev) => {
          const saved = deviceProfiles[dev.key]
          return (
            <button
              key={dev.key}
              type="button"
              className={`chip${saved ? ' on' : ''}`}
              title={
                saved
                  ? 'Клик — применить, двойной клик — перезаписать текущим EQ'
                  : 'Клик — сохранить текущий EQ для этого устройства'
              }
              onClick={() =>
                saved ? applyDeviceProfile(dev.key) : saveDeviceProfile(dev.key, dev.label)
              }
              onDoubleClick={() => saveDeviceProfile(dev.key, dev.label)}
            >
              {dev.label}
            </button>
          )
        })}
      </div>

      <EqCurve gains={eqGains} onChangeBand={setBand} />

      <div className="eq-presets">
        {EQ_PRESETS.map((item) => (
          <motion.button
            key={item.id}
            type="button"
            className={`chip${eqPreset === item.id ? ' on' : ''}`}
            onClick={() => {
              playUiSound('tap')
              updateSettings({ eqPreset: item.id, eqGains: item.gains })
            }}
            whileHover={{ scale: 1.04 }}
            whileTap={{ scale: 0.94 }}
          >
            {item.label}
          </motion.button>
        ))}
        {eqPreset === 'custom' && <span className="chip static on">Свой</span>}
      </div>

      <div className="eq-bands">
        {EQ_BANDS.map((hz, band) => (
          <label key={hz} className="eq-band">
            <span className="eq-gain">
              {eqGains[band] > 0 ? `+${eqGains[band]}` : eqGains[band]}
            </span>
            <input
              type="range"
              className="eq-slider"
              min={-EQ_LIMIT_DB}
              max={EQ_LIMIT_DB}
              step={1}
              value={eqGains[band]}
              onChange={(event) => setBand(band, Number(event.target.value))}
              onDoubleClick={() => setBand(band, 0)}
              aria-label={`${hz} Гц`}
            />
            <span className="eq-hz">{bandLabel(hz)}</span>
          </label>
        ))}
      </div>

      <div className="rack-quick-grid">
        <RackRange
          label="Crossfade"
          value={dsp.crossfadeSec}
          min={0}
          max={8}
          step={0.5}
          format={(v) => (v === 0 ? 'Выкл' : `${v.toFixed(1)} с`)}
          onChange={(v) => patch({ crossfadeSec: v })}
        />
        <RackRange
          label="Ширина стерео"
          value={dsp.stereoWidth}
          min={0}
          max={2}
          step={0.05}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => patch({ stereoWidth: v })}
        />
      </div>

      {proOpen && (
        <div className="rack-modules">
          <div className={`rack-mod${dsp.bassEnabled || dsp.bassMono ? ' on' : ''}`}>
            <div className="rack-mod-head">
              <span>Bass & Sub</span>
              <div className="rack-mod-toggles">
                <button
                  type="button"
                  className={`chip${dsp.bassMono ? ' on' : ''}`}
                  onClick={() => patch({ bassMono: !dsp.bassMono })}
                >
                  Mono Low
                </button>
                <button
                  type="button"
                  className={`chip${dsp.bassEnabled ? ' on' : ''}`}
                  onClick={() => patch({ bassEnabled: !dsp.bassEnabled })}
                >
                  {dsp.bassEnabled ? 'Вкл' : 'Выкл'}
                </button>
              </div>
            </div>
            <div className="rack-mode-row">
              {(['natural', 'pure_sub', 'subwoofer'] as BassMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`chip${dsp.bassMode === m ? ' on' : ''}`}
                  onClick={() => patch({ bassMode: m, bassEnabled: true })}
                >
                  {m === 'natural' ? 'Natural' : m === 'pure_sub' ? 'Pure Sub' : 'Subwoofer'}
                </button>
              ))}
            </div>
            <RackRange
              label="Усиление"
              value={dsp.bassGainDb}
              min={0}
              max={12}
              step={0.5}
              format={(v) => `+${v.toFixed(1)} dB`}
              onChange={(v) => patch({ bassGainDb: v })}
            />
            <RackRange
              label="Частота"
              value={dsp.bassFreqHz}
              min={40}
              max={140}
              step={5}
              format={(v) => `${v} Гц`}
              onChange={(v) => patch({ bassFreqHz: v })}
            />
          </div>

          <div className={`rack-mod${dsp.tubeEnabled ? ' on tube-glow' : ''}`}>
            <div className="rack-mod-head">
              <span>Tube Saturation</span>
              <button
                type="button"
                className={`chip${dsp.tubeEnabled ? ' on' : ''}`}
                onClick={() => patch({ tubeEnabled: !dsp.tubeEnabled })}
              >
                {dsp.tubeEnabled ? 'Вкл' : 'Выкл'}
              </button>
            </div>
            <RackRange
              label="Drive"
              value={dsp.tubeDrive}
              min={0}
              max={1}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => patch({ tubeDrive: v })}
            />
            <RackRange
              label="Mix"
              value={dsp.tubeMix}
              min={0}
              max={1}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => patch({ tubeMix: v })}
            />
          </div>

          <div className={`rack-mod${dsp.clarityEnabled ? ' on' : ''}`}>
            <div className="rack-mod-head">
              <span>Clarity & Air</span>
              <button
                type="button"
                className={`chip${dsp.clarityEnabled ? ' on' : ''}`}
                onClick={() => patch({ clarityEnabled: !dsp.clarityEnabled })}
              >
                {dsp.clarityEnabled ? 'Вкл' : 'Выкл'}
              </button>
            </div>
            <RackRange
              label="Ясность"
              value={dsp.clarityGainDb}
              min={0}
              max={10}
              step={0.5}
              format={(v) => `+${v.toFixed(1)} dB`}
              onChange={(v) => patch({ clarityGainDb: v })}
            />
            <div className="rack-mod-head" style={{ marginTop: 8 }}>
              <span>Crossfeed</span>
              <button
                type="button"
                className={`chip${dsp.crossfeedEnabled ? ' on' : ''}`}
                onClick={() => patch({ crossfeedEnabled: !dsp.crossfeedEnabled })}
              >
                {dsp.crossfeedEnabled ? 'Вкл' : 'Выкл'}
              </button>
            </div>
            <RackRange
              label="Уровень"
              value={dsp.crossfeedLevel}
              min={0}
              max={1}
              step={0.05}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => patch({ crossfeedLevel: v })}
            />
          </div>

          <div className={`rack-mod${dsp.reverbEnabled ? ' on' : ''}`}>
            <div className="rack-mod-head">
              <span>Reverberation</span>
              <button
                type="button"
                className={`chip${dsp.reverbEnabled ? ' on' : ''}`}
                onClick={() => patch({ reverbEnabled: !dsp.reverbEnabled })}
              >
                {dsp.reverbEnabled ? 'Вкл' : 'Выкл'}
              </button>
            </div>
            <RackRange
              label="Room"
              value={dsp.reverbRoom}
              min={0.05}
              max={0.96}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => patch({ reverbRoom: v })}
            />
            <RackRange
              label="Damping"
              value={dsp.reverbDamp}
              min={0}
              max={0.95}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => patch({ reverbDamp: v })}
            />
            <RackRange
              label="Wet / Dry"
              value={dsp.reverbMix}
              min={0}
              max={0.85}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => patch({ reverbMix: v })}
            />
          </div>

          <div className="rack-mod on">
            <div className="rack-mod-head">
              <span>Мастер и динамика</span>
              <div className="rack-mod-toggles">
                <button
                  type="button"
                  className={`chip${dsp.normalizeEnabled ? ' on' : ''}`}
                  onClick={() => patch({ normalizeEnabled: !dsp.normalizeEnabled })}
                >
                  Нормализация
                </button>
                <button
                  type="button"
                  className={`chip${dsp.limiterEnabled ? ' on' : ''}`}
                  onClick={() => patch({ limiterEnabled: !dsp.limiterEnabled })}
                >
                  Limiter
                </button>
              </div>
            </div>
            <RackRange
              label="Output Gain"
              value={dsp.outputGainDb}
              min={-12}
              max={6}
              step={0.5}
              format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ outputGainDb: v })}
            />
            <RackRange
              label="Баланс L/R"
              value={dsp.pan}
              min={-1}
              max={1}
              step={0.05}
              format={(v) =>
                Math.abs(v) < 0.02
                  ? 'Центр'
                  : v < 0
                    ? `L ${Math.round(-v * 100)}%`
                    : `R ${Math.round(v * 100)}%`
              }
              onChange={(v) => patch({ pan: v })}
            />
          </div>
        </div>
      )}
    </div>
  )
}
