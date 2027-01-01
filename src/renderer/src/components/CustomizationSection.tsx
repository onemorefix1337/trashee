import { useMemo, useRef, type JSX, type ReactNode } from 'react'
import { motion } from 'motion/react'
import {
  BUILTIN_LAYOUT_PRESETS,
  decodeLayoutCode,
  encodeLayoutCode
} from '../../../shared/layout-preset'
import { LISTENING_SCENARIOS } from '../../../shared/scenarios'
import {
  sanitizeSettings,
  type AccentMode,
  type AppIconTheme,
  type BgMode,
  type CoverAnim,
  type DoubleClickCoverAction,
  type DoubleClickTrackAction,
  type ListDensity,
  type LyricsAlign,
  type LyricsSize,
  type LyricsStyle,
  type PlayerActionId,
  type UiFont,
  type UiRadius,
  type UiSoundPack,
  type WeatherMode
} from '../../../shared/settings'
import { clearWeatherCache, readCachedWeather } from '../lib/weather'
import { playUiSound } from '../lib/ui-sounds'
import { getSettings, updateSettings, useSettings } from '../store/settings'
import { showToast } from '../store/toast'
import RangeField from './RangeField'
import Segmented from './Segmented'
import Switch from './Switch'

function Row({
  title,
  hint,
  children,
  stacked = false
}: {
  title: string
  hint?: string
  children: ReactNode
  stacked?: boolean
}): JSX.Element {
  return (
    <div className={`setting-row${stacked ? ' stacked' : ''}`}>
      <div className="setting-text">
        <div className="setting-title">{title}</div>
        {hint && <div className="setting-hint">{hint}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

const ACTION_LABELS: { id: PlayerActionId; label: string }[] = [
  { id: 'like', label: 'Лайк' },
  { id: 'playlist', label: 'В плейлист' },
  { id: 'dislike', label: 'Не нравится' },
  { id: 'similar', label: 'Похожие' },
  { id: 'sleep', label: 'Таймер сна' },
  { id: 'devices', label: 'Устройства' }
]

const ICON_OPTIONS: { value: AppIconTheme; label: string }[] = [
  { value: 'default', label: 'Классика' },
  { value: 'oled', label: 'OLED' },
  { value: 'gradient', label: 'Градиент' },
  { value: 'neon', label: 'Неон' },
  { value: 'vinyl', label: 'Винил' },
  { value: 'retro', label: 'Ретро' }
]

export default function CustomizationSection(): JSX.Element {
  const accentMode = useSettings((st) => st.accentMode)
  const fixedAccent = useSettings((st) => st.fixedAccent)
  const bgMode = useSettings((st) => st.bgMode)
  const bgCustomUrl = useSettings((st) => st.bgCustomUrl)
  const glassOpacity = useSettings((st) => st.glassOpacity)
  const glassBlurPx = useSettings((st) => st.glassBlurPx)
  const uiRadius = useSettings((st) => st.uiRadius)
  const glassBorder = useSettings((st) => st.glassBorder)
  const uiFont = useSettings((st) => st.uiFont)
  const listDensity = useSettings((st) => st.listDensity)
  const coverAnim = useSettings((st) => st.coverAnim)
  const lyricsSize = useSettings((st) => st.lyricsSize)
  const lyricsAlign = useSettings((st) => st.lyricsAlign)
  const lyricsStyle = useSettings((st) => st.lyricsStyle)
  const playerHiddenActions = useSettings((st) => st.playerHiddenActions)
  const uiSoundPack = useSettings((st) => st.uiSoundPack)
  const customStartupSound = useSettings((st) => st.customStartupSound)
  const doubleClickTrackAction = useSettings((st) => st.doubleClickTrackAction)
  const doubleClickCoverAction = useSettings((st) => st.doubleClickCoverAction)
  const appIconTheme = useSettings((st) => st.appIconTheme)
  const notchHoverDelayMs = useSettings((st) => st.notchHoverDelayMs)
  const notchShowArt = useSettings((st) => st.notchShowArt)
  const notchShowSpectrum = useSettings((st) => st.notchShowSpectrum)
  const notchShowTimer = useSettings((st) => st.notchShowTimer)
  const notchShowLike = useSettings((st) => st.notchShowLike)
  const newYearTheme = useSettings((st) => st.newYearTheme)
  const videoCovers = useSettings((st) => st.videoCovers)
  const autoDayNight = useSettings((st) => st.autoDayNight)
  const normalizeVolume = useSettings((st) => st.normalizeVolume)
  const weatherMode = useSettings((st) => st.weatherMode)
  const weatherGeoConsent = useSettings((st) => st.weatherGeoConsent)
  const weatherCity = useSettings((st) => st.weatherCity)
  const s = {
    accentMode,
    fixedAccent,
    bgMode,
    bgCustomUrl,
    glassOpacity,
    glassBlurPx,
    uiRadius,
    glassBorder,
    uiFont,
    listDensity,
    coverAnim,
    lyricsSize,
    lyricsAlign,
    lyricsStyle,
    playerHiddenActions,
    uiSoundPack,
    customStartupSound,
    doubleClickTrackAction,
    doubleClickCoverAction,
    appIconTheme,
    notchHoverDelayMs,
    notchShowArt,
    notchShowSpectrum,
    notchShowTimer,
    notchShowLike,
    newYearTheme,
    videoCovers,
    autoDayNight,
    normalizeVolume,
    weatherMode,
    weatherGeoConsent,
    weatherCity
  }
  const cachedWeather = useMemo(() => {
    void weatherMode
    void weatherCity
    return readCachedWeather()
  }, [weatherMode, weatherCity])
  const bgFileRef = useRef<HTMLInputElement>(null)
  const soundFileRef = useRef<HTMLInputElement>(null)
  const profileFileRef = useRef<HTMLInputElement>(null)

  const togglePlayerAction = (id: PlayerActionId): void => {
    const cur = s.playerHiddenActions
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    updateSettings({ playerHiddenActions: next })
  }

  const exportLayout = async (): Promise<void> => {
    try {
      await window.api.copy(encodeLayoutCode(getSettings()))
      playUiSound('confirm')
      showToast('Код раскладки скопирован')
    } catch {
      showToast('Не удалось скопировать код')
    }
  }

  const importLayout = async (): Promise<void> => {
    try {
      const raw = await navigator.clipboard.readText()
      const patch = decodeLayoutCode(raw)
      if (!patch) {
        playUiSound('error')
        showToast('В буфере нет корректного кода trashee-ui1:')
        return
      }
      updateSettings(patch)
      playUiSound('confirm')
      showToast('Раскладка импортирована')
    } catch {
      showToast('Нет доступа к буферу обмена')
    }
  }

  const exportProfile = (): void => {
    try {
      const json = JSON.stringify(getSettings(), null, 2)
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'trashee-profile.trashee'
      link.click()
      URL.revokeObjectURL(url)
      playUiSound('confirm')
      showToast('Профиль .trashee сохранён')
    } catch {
      playUiSound('error')
      showToast('Не удалось экспортировать профиль')
    }
  }

  const importProfile = async (file: File): Promise<void> => {
    try {
      const text = await file.text()
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid profile format')
      }
      updateSettings(sanitizeSettings(parsed))
      playUiSound('confirm')
      showToast('Профиль .trashee импортирован')
    } catch {
      playUiSound('error')
      showToast('Не удалось прочитать файл профиля .trashee')
    }
  }

  const readMediaFile = (file: File, maxBytes: number, onLoad: (url: string) => void): void => {
    if (file.size > maxBytes) {
      showToast(`Файл слишком большой (макс. ${Math.round(maxBytes / 1048576)} МБ)`)
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') onLoad(reader.result)
    }
    reader.readAsDataURL(file)
  }

  return (
    <motion.section
      className="settings-section"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.14, type: 'spring', stiffness: 260, damping: 26 }}
    >
      <h3 className="section-title">Тонкая кастомизация</h3>
      <div className="settings-card">
        <Row title="Сценарии" hint="Быстро переключают эквалайзер, волну, фон и атмосферу." stacked>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {LISTENING_SCENARIOS.map((scenario) => (
              <button
                key={scenario.id}
                type="button"
                className="chip"
                title={scenario.description}
                onClick={() => {
                  updateSettings(scenario.patch)
                  playUiSound('tap')
                  showToast(`Сценарий: ${scenario.label}`)
                }}
              >
                {scenario.label}
              </button>
            ))}
          </div>
        </Row>

        <Row
          title="Профиль (.trashee)"
          hint="Полный экспорт и импорт всех настроек плеера в JSON-файл."
        >
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="chip on" onClick={exportProfile}>
              Экспорт
            </button>
            <button type="button" className="chip" onClick={() => profileFileRef.current?.click()}>
              Импорт
            </button>
            <input
              ref={profileFileRef}
              type="file"
              accept=".trashee,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void importProfile(file)
              }}
            />
          </div>
        </Row>

        <Row
          title="Видеообложки Яндекса"
          hint="Показывает зацикленное видео на фоне, если оно есть у трека."
        >
          <Switch
            label="Видеообложки Яндекса"
            checked={s.videoCovers}
            onChange={(v) => updateSettings({ videoCovers: v })}
          />
        </Row>

        <Row
          title="Авто-тема по времени суток"
          hint="Добавляет мягкий оттенок утра, дня, заката или ночи."
        >
          <Switch
            label="Авто-тема по времени суток"
            checked={s.autoDayNight}
            onChange={(v) => updateSettings({ autoDayNight: v })}
          />
        </Row>

        <Row
          title="Выравнивание громкости"
          hint="Предпочтение нормализации громкости между треками."
        >
          <Switch
            label="Выравнивание громкости"
            checked={s.normalizeVolume}
            onChange={(v) => updateSettings({ normalizeVolume: v })}
          />
        </Row>

        <Row
          title="Пресеты раскладки"
          hint="Готовые стили интерфейса плюс обмен коротким кодом."
          stacked
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {BUILTIN_LAYOUT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="chip"
                title={preset.description}
                onClick={() => {
                  updateSettings(preset.patch)
                  playUiSound('tap')
                  showToast(`Пресет: ${preset.label}`)
                }}
              >
                {preset.label}
              </button>
            ))}
            <button type="button" className="chip on" onClick={() => void exportLayout()}>
              Копировать код
            </button>
            <button type="button" className="chip" onClick={() => void importLayout()}>
              Импорт кода
            </button>
          </div>
        </Row>

        <Row title="Режим акцента">
          <Segmented<AccentMode>
            label="Режим акцента"
            options={[
              { value: 'cover', label: 'Обложка' },
              { value: 'duotone', label: 'Дуотон' },
              { value: 'fixed', label: 'Свой' }
            ]}
            value={s.accentMode}
            onChange={(v) => updateSettings({ accentMode: v })}
          />
        </Row>

        {s.accentMode === 'fixed' && (
          <Row title="Свой акцентный цвет">
            <input
              type="color"
              value={s.fixedAccent}
              onChange={(e) => updateSettings({ fixedAccent: e.target.value })}
              style={{
                width: 44,
                height: 28,
                padding: 0,
                border: '1px solid rgba(255,255,255,0.16)',
                borderRadius: 8,
                background: 'transparent',
                cursor: 'pointer'
              }}
            />
          </Row>
        )}

        <Row title="Фон приложения">
          <Segmented<BgMode>
            label="Фон приложения"
            options={[
              { value: 'ambient', label: 'Меш' },
              { value: 'liquid', label: 'Жидкий' },
              { value: 'blur', label: 'Обложка' },
              { value: 'oled', label: 'OLED' },
              { value: 'custom', label: 'Свой' }
            ]}
            value={s.bgMode}
            onChange={(v) => updateSettings({ bgMode: v })}
          />
        </Row>

        {s.bgMode === 'custom' && (
          <Row title="Своя картинка / видео фона" hint="До 1.8 МБ, хранится локально.">
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="chip" onClick={() => bgFileRef.current?.click()}>
                Выбрать файл
              </button>
              {s.bgCustomUrl && (
                <button
                  type="button"
                  className="chip"
                  onClick={() => updateSettings({ bgCustomUrl: '' })}
                >
                  Убрать
                </button>
              )}
              <input
                ref={bgFileRef}
                type="file"
                accept="image/*,video/mp4,video/webm"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (!file) return
                  readMediaFile(file, 1_800_000, (url) => {
                    updateSettings({ bgCustomUrl: url })
                    showToast('Фон обновлён')
                  })
                }}
              />
            </div>
          </Row>
        )}

        <Row title="Прозрачность стекла">
          <RangeField
            label="Прозрачность стекла"
            value={Math.round(s.glassOpacity * 100)}
            min={20}
            max={100}
            format={(v) => `${v}%`}
            onChange={(v) => updateSettings({ glassOpacity: v / 100 })}
          />
        </Row>

        <Row title="Сила размытия">
          <RangeField
            label="Сила размытия"
            value={s.glassBlurPx}
            min={0}
            max={40}
            format={(v) => `${v} px`}
            onChange={(v) => updateSettings({ glassBlurPx: v })}
          />
        </Row>

        <Row title="Скругление углов">
          <Segmented<UiRadius>
            label="Скругление"
            options={[
              { value: 'sharp', label: 'Острые' },
              { value: 'rounded', label: 'Мягкие' },
              { value: 'pill', label: 'Капсула' }
            ]}
            value={s.uiRadius}
            onChange={(v) => updateSettings({ uiRadius: v })}
          />
        </Row>

        <Row title="Толщина бордеров">
          <RangeField
            label="Бордер"
            value={Math.round(s.glassBorder * 10)}
            min={0}
            max={20}
            format={(v) => `${(v / 10).toFixed(1)} px`}
            onChange={(v) => updateSettings({ glassBorder: v / 10 })}
          />
        </Row>

        <Row title="Шрифт интерфейса">
          <Segmented<UiFont>
            label="Шрифт"
            options={[
              { value: 'system', label: 'SF Pro' },
              { value: 'inter', label: 'Inter' },
              { value: 'mono', label: 'Mono' },
              { value: 'serif', label: 'Serif' }
            ]}
            value={s.uiFont}
            onChange={(v) => updateSettings({ uiFont: v })}
          />
        </Row>

        <Row title="Плотность списков">
          <Segmented<ListDensity>
            label="Плотность"
            options={[
              { value: 'compact', label: 'Компакт' },
              { value: 'normal', label: 'Обычный' },
              { value: 'comfortable', label: 'Крупный' }
            ]}
            value={s.listDensity}
            onChange={(v) => updateSettings({ listDensity: v })}
          />
        </Row>

        <Row title="Анимация обложки">
          <Segmented<CoverAnim>
            label="Обложка"
            options={[
              { value: 'static', label: 'Статика' },
              { value: 'tilt', label: '3D-наклон' },
              { value: 'vinyl', label: 'Винил' },
              { value: 'bass', label: 'Под бас' }
            ]}
            value={s.coverAnim}
            onChange={(v) => updateSettings({ coverAnim: v })}
          />
        </Row>

        <Row title="Размер текста песни">
          <Segmented<LyricsSize>
            label="Размер текста"
            options={[
              { value: 'sm', label: 'S' },
              { value: 'md', label: 'M' },
              { value: 'lg', label: 'L' }
            ]}
            value={s.lyricsSize}
            onChange={(v) => updateSettings({ lyricsSize: v })}
          />
        </Row>

        <Row title="Выравнивание текста">
          <Segmented<LyricsAlign>
            label="Выравнивание"
            options={[
              { value: 'left', label: 'Слева' },
              { value: 'center', label: 'По центру' }
            ]}
            value={s.lyricsAlign}
            onChange={(v) => updateSettings({ lyricsAlign: v })}
          />
        </Row>

        <Row title="Стиль караоке">
          <Segmented<LyricsStyle>
            label="Стиль караоке"
            options={[
              { value: 'karaoke', label: 'Волна' },
              { value: 'glow', label: 'Свечение' },
              { value: 'blur', label: 'Блюр строк' }
            ]}
            value={s.lyricsStyle}
            onChange={(v) => updateSettings({ lyricsStyle: v })}
          />
        </Row>

        <Row title="Кнопки под плеером" hint="Нажми, чтобы скрыть или показать." stacked>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {ACTION_LABELS.map((item) => {
              const hidden = s.playerHiddenActions.includes(item.id)
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`chip${hidden ? '' : ' on'}`}
                  onClick={() => togglePlayerAction(item.id)}
                >
                  {item.label}
                </button>
              )
            })}
          </div>
        </Row>

        <Row title="Пакет звуков интерфейса">
          <Segmented<UiSoundPack>
            label="Звуки интерфейса"
            options={[
              { value: 'glass', label: 'Стекло' },
              { value: 'vinyl', label: 'Винил' },
              { value: 'cassette', label: 'Кассета' },
              { value: 'mech', label: 'Механика' }
            ]}
            value={s.uiSoundPack}
            onChange={(v) => {
              updateSettings({ uiSoundPack: v })
              setTimeout(() => playUiSound('confirm'), 30)
            }}
          />
        </Row>

        <Row title="Свой звук запуска" hint="MP3 или WAV до 1.8 МБ.">
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="chip" onClick={() => soundFileRef.current?.click()}>
              Загрузить
            </button>
            {s.customStartupSound && (
              <button
                type="button"
                className="chip"
                onClick={() => updateSettings({ customStartupSound: '' })}
              >
                Сбросить
              </button>
            )}
            <input
              ref={soundFileRef}
              type="file"
              accept="audio/mpeg,audio/wav,audio/mp3,audio/ogg"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) return
                readMediaFile(file, 1_800_000, (url) => {
                  updateSettings({ customStartupSound: url })
                  showToast('Свой звук запуска сохранён')
                })
              }}
            />
          </div>
        </Row>

        <Row title="Двойной клик по треку">
          <Segmented<DoubleClickTrackAction>
            label="Двойной клик по треку"
            options={[
              { value: 'play', label: 'Играть' },
              { value: 'queue', label: 'Следующим' },
              { value: 'like', label: 'Лайк' },
              { value: 'similar', label: 'Похожие' }
            ]}
            value={s.doubleClickTrackAction}
            onChange={(v) => updateSettings({ doubleClickTrackAction: v })}
          />
        </Row>

        <Row title="Двойной клик по обложке">
          <Segmented<DoubleClickCoverAction>
            label="Двойной клик по обложке"
            options={[
              { value: 'ambient', label: 'Экран' },
              { value: 'toggle', label: 'Пауза' },
              { value: 'lyrics', label: 'Текст' },
              { value: 'quote', label: 'Цитата' }
            ]}
            value={s.doubleClickCoverAction}
            onChange={(v) => updateSettings({ doubleClickCoverAction: v })}
          />
        </Row>

        <Row title="Палитра иконки trashee">
          <Segmented<AppIconTheme>
            label="Палитра иконки"
            options={ICON_OPTIONS}
            value={s.appIconTheme}
            onChange={(v) => updateSettings({ appIconTheme: v })}
          />
        </Row>

        <Row title="Notch: задержка раскрытия">
          <RangeField
            label="Задержка Notch"
            value={s.notchHoverDelayMs}
            min={0}
            max={800}
            step={20}
            format={(v) => `${v} мс`}
            onChange={(v) => updateSettings({ notchHoverDelayMs: v })}
          />
        </Row>

        <Row title="Notch: обложка">
          <Switch
            label="Обложка в Notch"
            checked={s.notchShowArt}
            onChange={(v) => updateSettings({ notchShowArt: v })}
          />
        </Row>
        <Row title="Notch: спектр">
          <Switch
            label="Спектр в Notch"
            checked={s.notchShowSpectrum}
            onChange={(v) => updateSettings({ notchShowSpectrum: v })}
          />
        </Row>
        <Row title="Notch: таймер">
          <Switch
            label="Таймер в Notch"
            checked={s.notchShowTimer}
            onChange={(v) => updateSettings({ notchShowTimer: v })}
          />
        </Row>
        <Row title="Notch: кнопка лайка">
          <Switch
            label="Лайк в Notch"
            checked={s.notchShowLike}
            onChange={(v) => updateSettings({ notchShowLike: v })}
          />
        </Row>

        <Row title="Новогодняя тема" hint="Тёплая гирлянда сверху и мягкий снегопад поверх фона.">
          <Switch
            label="Новогодняя тема"
            checked={s.newYearTheme}
            onChange={(v) => updateSettings({ newYearTheme: v })}
          />
        </Row>

        <Row
          title="Погодные эффекты"
          hint={(() => {
            if (s.weatherMode === 'auto' && cachedWeather) {
              return `Сейчас: ${cachedWeather.city} · ${cachedWeather.tempC > 0 ? `+${cachedWeather.tempC}` : cachedWeather.tempC}°C · ${cachedWeather.label}`
            }
            if (s.weatherMode === 'auto' && s.weatherGeoConsent === 'denied') {
              return 'Геолокация отключена — укажи город вручную или выбери эффект.'
            }
            return 'Подстраивает атмосферу под погоду (Open-Meteo, без ключей).'
          })()}
          stacked
        >
          <Segmented<WeatherMode>
            label="Погодные эффекты"
            options={[
              { value: 'auto', label: 'Погода' },
              { value: 'snow', label: 'Снег' },
              { value: 'rain', label: 'Дождь' },
              { value: 'storm', label: 'Гроза' },
              { value: 'fog', label: 'Туман' },
              { value: 'stars', label: 'Звёзды' },
              { value: 'off', label: 'Выкл' }
            ]}
            value={s.weatherMode}
            onChange={(v) => updateSettings({ weatherMode: v })}
          />
        </Row>

        <Row title="Город для погоды" hint="Оставь пустым для автоопределения по IP.">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="text"
              className="settings-text-input"
              placeholder="Авто по IP"
              value={s.weatherCity}
              onChange={(e) => {
                clearWeatherCache()
                updateSettings({ weatherCity: e.target.value })
              }}
              style={{ width: 160 }}
            />
            {s.weatherGeoConsent !== 'pending' && (
              <button
                type="button"
                className="chip"
                onClick={() => updateSettings({ weatherGeoConsent: 'pending' })}
              >
                Спросить снова
              </button>
            )}
          </div>
        </Row>
      </div>
    </motion.section>
  )
}
