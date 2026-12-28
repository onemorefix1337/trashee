import { useEffect, useState, type JSX, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { miniShortcut } from '../../../shared/mini'
import {
  SIDEBAR_NAV_IDS,
  SPEEDS,
  closeToTrayOn,
  type MotionLevel,
  type SidebarNavId
} from '../../../shared/settings'
import {
  WHISPER_LANGUAGES,
  WHISPER_TIERS,
  type WhisperLanguage,
  type WhisperTier
} from '../../../shared/whisper'
import { ENROLL_PHRASES, VOICE_COMMANDS, type SpeakerStrictness } from '../../../shared/voice'
import type { Account, Quality } from '../../../shared/types'
import { formatBytes as sizeText, removeOffline, useCacheInfo } from '../store/offline'
import {
  setMiniAnchor,
  setMiniLook,
  toggleMini,
  useMiniAnchor,
  useMiniLook,
  useMiniVisible
} from '../store/mini'
import { DEFAULT_MINI_LOOK, MINI_LIMITS } from '../../../shared/mini'
import {
  isTauri,
  rustBackup,
  rustCache,
  rustHud,
  rustScrobble,
  rustSystem
} from '../lib/tauri-bridge'
import { trackWord } from '../lib/cover'
import { getSettings, updateSettings, useSettings } from '../store/settings'
import { showToast } from '../store/toast'
import { formatBytes, useAppInfo, useUpdate } from '../store/update'
import AudioRackPanel from './AudioRackPanel'
import CustomizationSection from './CustomizationSection'
import PositionPicker from './PositionPicker'
import RangeField from './RangeField'
import { PairingCode } from './SyncSettings'
import { useSyncSettings } from '../store/syncSettings'
import {
  cancelEnrollment,
  cancelVoiceDownload,
  deleteVoiceProfile,
  removeVoiceModel,
  retryVoice,
  setSpeakerCheck,
  setVoiceEnabled,
  startEnrollment,
  useVoice
} from '../store/voice'
import {
  cancelWhisperDownload,
  clearWhisperCache,
  downloadWhisperModel,
  refreshWhisperStatus,
  removeWhisperModel,
  useWhisper
} from '../store/whisper'
import Segmented from './Segmented'
import Switch from './Switch'

const QUALITY_OPTIONS: { value: Quality; label: string }[] = [
  { value: 'nq', label: 'Экономное' },
  { value: 'hq', label: 'Высокое' },
  { value: 'lossless', label: 'Без потерь' }
]

const MOTION_OPTIONS: { value: MotionLevel; label: string }[] = [
  { value: 'full', label: 'Полные' },
  { value: 'reduced', label: 'Поменьше' },
  { value: 'off', label: 'Выключены' }
]

const SPEED_OPTIONS = SPEEDS.map((value) => ({
  value,
  label: value === 1 ? 'Обычная' : `×${value}`
}))

const shortcuts = (): [string, string][] => [
  ['Пробел', 'Пауза и воспроизведение'],
  ['← →', 'Перемотка на 5 секунд'],
  ['⌘/Ctrl + ← →', 'Предыдущий и следующий трек'],
  ['⌘/Ctrl + K', 'Поиск'],
  ['L', 'Лайк текущему треку'],
  ['D', 'Не нравится: пропустить трек'],
  ['Alt + ←', 'Назад по страницам'],
  [miniShortcut(window.api.platform).label, 'Мини-плеер поверх всех окон, из любого приложения'],
  ['Медиаклавиши', 'Работают и когда окно не в фокусе']
]

const PLATFORMS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }

const formatDate = (iso: string): string => {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}

function updateHint(update: ReturnType<typeof useUpdate>): string {
  const version = update.info?.version
  switch (update.status) {
    case 'checking':
      return 'Проверяем…'
    case 'available':
      return `Доступна версия ${version}${update.info?.size ? `, ${formatBytes(update.info.size)}` : ''}.`
    case 'downloading':
      return `Скачиваем версию ${version}: ${update.total ? Math.round((update.received / update.total) * 100) : 0}%`
    case 'ready':
      return update.info?.restart
        ? `Устанавливаем версию ${version}…`
        : `Версия ${version} скачана.`
    case 'error':
      return update.error ?? 'Не удалось проверить.'
    case 'none':
      return `Установлена последняя версия. Проверено в ${new Date(update.checkedAt ?? Date.now()).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}.`
    default:
      return 'Ещё не проверяли с этого запуска.'
  }
}

function CacheSection({ index }: { index: number }): JSX.Element {
  const prefetchNext = useSettings((s) => s.prefetchNext)
  const { info, reload } = useCacheInfo()
  const saved = info?.collections ?? []

  return (
    <Section title="Кеш и загрузки" index={index}>
      <Row
        title="Подгружать следующий трек"
        hint="Со второй половины трека следующий скачивается заранее, и переход к нему без ожидания."
      >
        <Switch
          label="Подгружать следующий трек"
          checked={prefetchNext}
          onChange={(checked) => updateSettings({ prefetchNext: checked })}
        />
      </Row>
      <Row
        title="Кеш прослушанного"
        hint="Подгруженные треки. Самые старые удаляются сами, когда набирается 400 МБ."
      >
        <div className="setting-buttons">
          <span className="setting-value">{info ? sizeText(info.stream) : '…'}</span>
          <motion.button
            className="chip"
            disabled={!info || info.stream === 0}
            onClick={() => void window.api.clearStreamCache().then(reload)}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.93 }}
          >
            Очистить
          </motion.button>
        </div>
      </Row>
      <Row
        title="Сохранено офлайн"
        hint="Плейлисты и альбомы целиком: треки, тексты и обложки. Сохраняются кнопкой на странице плейлиста."
      >
        <div className="setting-buttons">
          <span className="setting-value">
            {info ? `${saved.length ? `${saved.length} · ` : ''}${sizeText(info.offline)}` : '…'}
          </span>
          {saved.length > 0 && (
            <motion.button
              className="chip danger"
              onClick={() => void window.api.removeAllOffline().then(reload)}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.93 }}
            >
              Удалить всё
            </motion.button>
          )}
        </div>
      </Row>
      {saved.map((entry) => (
        <Row
          key={entry.key}
          title={entry.title}
          hint={[trackWord(entry.trackCount), entry.subtitle].filter(Boolean).join(' · ')}
        >
          <motion.button
            className="chip"
            onClick={() => removeOffline(entry.key, entry.title)}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.93 }}
          >
            Убрать
          </motion.button>
        </Row>
      ))}
    </Section>
  )
}

function AboutSection({ index }: { index: number }): JSX.Element {
  const info = useAppInfo()
  const update = useUpdate()
  const busy = update.status === 'checking' || update.status === 'downloading'
  const hasUpdate = ['available', 'downloading', 'ready'].includes(update.status) && update.info

  return (
    <Section title="О приложении" index={index}>
      <Row title="Версия" hint={info && !info.packaged ? 'Запущено из исходников.' : undefined}>
        <span className="setting-value">{info?.version ?? '…'}</span>
      </Row>
      <Row title="Сборка" hint="Название сборки пригодится, если захочешь сообщить об ошибке.">
        <span className="setting-value">
          {info ? `${info.commit} · ${formatDate(info.builtAt)}` : '…'}
        </span>
      </Row>
      <Row title="Система">
        <span className="setting-value">
          {info ? `${PLATFORMS[info.platform] ?? info.platform} · ${info.arch}` : '…'}
        </span>
      </Row>
      <Row title="Движок" hint="Нативный бэкенд на Rust и системный WebView.">
        <span className="setting-value">
          {info ? `${info.electron || 'Tauri 2'} · ${info.node || 'Rust'}` : '…'}
        </span>
      </Row>
      <Row title="Обновления" hint={updateHint(update)}>
        <div className="setting-buttons">
          {hasUpdate && (
            <motion.button
              className="chip accent"
              onClick={() => void window.api.update.show()}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.93 }}
            >
              Обновить до {update.info?.version}
            </motion.button>
          )}
          <motion.button
            className="chip"
            disabled={busy}
            onClick={() => void window.api.update.check()}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.93 }}
          >
            {update.status === 'checking' ? 'Проверяем…' : 'Проверить обновления'}
          </motion.button>
        </div>
      </Row>
      <Row
        title="Автообновление"
        hint="Проверяет, скачивает, устанавливает новые версии и перезапускает trashee сам."
      >
        <Switch
          label="Автообновление"
          checked={update.auto}
          onChange={(checked) => void window.api.update.setAuto(checked)}
        />
      </Row>
    </Section>
  )
}

/** The microphone's level on a log scale, with a mark where sound starts to count as speech. */
function LevelMeter({ level, threshold }: { level: number; threshold: number }): JSX.Element {
  const percent = (value: number): number =>
    Math.max(0, Math.min(100, ((Math.log10(Math.max(value, 1e-4)) + 4) / 4) * 100))
  return (
    <div className="voice-meter" aria-hidden="true">
      <div
        className={`voice-meter-fill${level >= threshold ? ' over' : ''}`}
        style={{ transform: `scaleX(${percent(level) / 100})` }}
      />
      <div className="voice-meter-mark" style={{ left: `${percent(threshold)}%` }} />
    </div>
  )
}

const STRICTNESS_OPTIONS: { value: SpeakerStrictness; label: string }[] = [
  { value: 'soft', label: 'Мягко' },
  { value: 'normal', label: 'Обычно' },
  { value: 'strict', label: 'Строго' }
]

const sensitivityText = (value: number): string =>
  `${value < 34 ? 'Низкая' : value < 67 ? 'Средняя' : 'Высокая'} · ${value}`

function WhisperSection(): JSX.Element {
  const tier = useSettings((s) => s.whisperTier)
  const language = useSettings((s) => s.whisperLanguage)
  const auto = useSettings((s) => s.whisperAuto)
  const status = useWhisper((s) => s.status)
  const progress = useWhisper((s) => s.progress)

  useEffect(() => {
    void refreshWhisperStatus()
  }, [])

  const activeTierInfo = WHISPER_TIERS.find((t) => t.id === tier) ?? WHISPER_TIERS[1]
  const activeModel = status?.models.find((m) => m.id === tier)

  const engineHint = (): string => {
    if (!status) return 'Проверяю локальный движок whisper-cli…'
    if (!status.cliAvailable) {
      return window.api.platform === 'darwin'
        ? 'Не найден whisper-cli. Установи через Terminal: brew install whisper-cpp'
        : 'Не найден whisper-cli. Помести whisper-cli.exe в папку whisper/bin внутри данных trashee.'
    }
    const parts = [`Найден: ${status.cliPath ?? 'whisper-cli'}`]
    parts.push(
      status.ffmpegAvailable
        ? 'ffmpeg готов (поддержка .m4a/.aac/.webm)'
        : 'ffmpeg не найден (поддерживаются только .flac/.mp3/.ogg/.wav)'
    )
    return parts.join(' · ')
  }

  return (
    <Section title="Тексты песен (Whisper)" index={4}>
      <Row title="Локальный движок" hint={engineHint()}>
        <div className="setting-buttons">
          <span className="setting-value">
            {status?.cliAvailable ? 'Готов' : status ? 'Не найден' : '…'}
          </span>
          <motion.button
            className="chip"
            type="button"
            onClick={() => void refreshWhisperStatus()}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.93 }}
          >
            Проверить
          </motion.button>
        </div>
      </Row>

      <Row
        title="Режим мощности"
        hint={`${activeTierInfo.modelLabel} (${activeTierInfo.sizeText}) — ${activeTierInfo.hint}`}
      >
        <Segmented<WhisperTier>
          label="Режим Whisper"
          options={WHISPER_TIERS.map((t) => ({ value: t.id, label: t.label }))}
          value={tier}
          onChange={(value) => updateSettings({ whisperTier: value })}
        />
      </Row>

      <Row
        title="Язык распознавания"
        hint="«Авто» сам определяет язык трека, но явный выбор чуть точнее и быстрее."
      >
        <Segmented<WhisperLanguage>
          label="Язык Whisper"
          options={WHISPER_LANGUAGES}
          value={language}
          onChange={(value) => updateSettings({ whisperLanguage: value })}
        />
      </Row>

      <Row
        title="Автоматически при отсутствии синхры"
        hint={
          activeModel?.status === 'ready'
            ? 'Если онлайн-источники не нашли синхронный текст, trashee сам запустит локальное распознавание.'
            : 'Сначала скачай модель для выбранного режима ниже.'
        }
      >
        <Switch
          label="Автоматическое распознавание текстов"
          checked={auto}
          onChange={(checked) => updateSettings({ whisperAuto: checked })}
        />
      </Row>

      {WHISPER_TIERS.map((info) => {
        const model = status?.models.find((m) => m.id === info.id)
        const isDownloading = model?.status === 'downloading'
        const isReady = model?.status === 'ready'
        const pct =
          isDownloading && model.total > 0
            ? Math.min(100, Math.round((model.received / model.total) * 100))
            : 0
        const hint = isDownloading
          ? `Скачиваю: ${formatBytes(model.received)} из ${formatBytes(model.total)} (${pct}%)`
          : isReady
            ? `${info.modelLabel} · скачано (${formatBytes(model.total)})`
            : model?.status === 'error'
              ? (model.error ?? 'Ошибка скачивания')
              : `${info.modelLabel} · ${info.sizeText}`
        return (
          <Row key={info.id} title={`Модель: ${info.label}`} hint={hint}>
            <div className="setting-buttons">
              {isDownloading ? (
                <motion.button
                  className="chip"
                  type="button"
                  onClick={() => cancelWhisperDownload(info.id)}
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.93 }}
                >
                  Отменить
                </motion.button>
              ) : isReady ? (
                <motion.button
                  className="chip danger"
                  type="button"
                  onClick={() => void removeWhisperModel(info.id)}
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.93 }}
                >
                  Удалить
                </motion.button>
              ) : (
                <motion.button
                  className="chip accent"
                  type="button"
                  disabled={!isTauri}
                  onClick={() => void downloadWhisperModel(info.id)}
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.93 }}
                >
                  Скачать
                </motion.button>
              )}
            </div>
          </Row>
        )
      })}

      <Row
        title="Кеш распознанных текстов"
        hint={
          progress?.status === 'running'
            ? `Сейчас распознаётся трек (${progress.percent ?? 0}%).`
            : 'Локально сохранённые LRC от Whisper. Они подставляются мгновенно при повторном прослушивании.'
        }
      >
        <motion.button
          className="chip"
          type="button"
          onClick={() => void clearWhisperCache()}
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.93 }}
        >
          Очистить кеш
        </motion.button>
      </Row>
    </Section>
  )
}

/** Spoken commands: the switch, what the microphone is doing, how picky it is, and what can be said. */
function VoiceSection(): JSX.Element {
  const enabled = useSettings((s) => s.voice)
  const sensitivity = useSettings((s) => s.voiceSensitivity)
  const requireWake = useSettings((s) => s.voiceRequireWake)
  const noiseSuppression = useSettings((s) => s.voiceNoiseSuppression)
  const speakerCheck = useSettings((s) => s.voiceSpeakerCheck)
  const strictness = useSettings((s) => s.voiceSpeakerStrictness)
  const phase = useVoice((s) => s.phase)
  const history = useVoice((s) => s.history)
  const error = useVoice((s) => s.error)
  const models = useVoice((s) => s.models)
  const level = useVoice((s) => s.level)
  const threshold = useVoice((s) => s.threshold)
  const profile = useVoice((s) => s.profile)
  const enrollment = useVoice((s) => s.enrollment)

  const status = (): { text: string; action?: { label: string; run: () => void } } | null => {
    if (!enabled) return null
    if (models.speech.status === 'downloading') {
      return {
        text: `Скачиваю модель распознавания: ${formatBytes(models.speech.received)} из ${formatBytes(models.speech.total)}`,
        action: { label: 'Отменить', run: () => cancelVoiceDownload('speech') }
      }
    }
    if (phase === 'error') {
      return { text: error ?? 'Не получилось', action: { label: 'Повторить', run: retryVoice } }
    }
    if (phase === 'starting') return { text: 'Запускаю…' }
    if (phase === 'listening') return { text: 'Слушаю' }
    return null
  }
  const current = status()

  const speakerHint = (): string => {
    if (models.speaker.status === 'downloading') {
      return `Скачиваю модель голоса: ${formatBytes(models.speaker.received)} из ${formatBytes(models.speaker.total)}`
    }
    if (models.speaker.status === 'error')
      return models.speaker.error ?? 'Модель голоса не скачалась'
    return 'Команды чужим голосом не выполняются. Один раз нужно записать свой голос: пять фраз вслух. Скачается модель голоса, около 40 МБ. Это бета: может иногда не узнать тебя, особенно в шуме или в другом микрофоне.'
  }

  return (
    <Section title="Голос" index={4}>
      <Row
        title="Голосовое управление"
        hint="Скажи «trashee, дальше» или просто «дальше». Всё распознаётся на компьютере, без интернета, звук нигде не сохраняется. В наушниках надёжнее: колонки слышны микрофону."
      >
        <Switch label="Голосовое управление" checked={enabled} onChange={setVoiceEnabled} />
      </Row>
      {current && (
        <Row title="Состояние" hint={current.text}>
          {current.action && (
            <button className="chip" onClick={current.action.run}>
              {current.action.label}
            </button>
          )}
        </Row>
      )}
      {enabled && history.length > 0 && (
        <Row
          title="Последнее услышанное"
          hint="Что расслышал и что из этого вышло. Если команды не срабатывают, здесь видно почему."
          stacked
        >
          <ul className="voice-history">
            {history.map((entry, i) => (
              <li key={i}>
                <span>«{entry.text}»</span>
                <span className="muted">{entry.verdict}</span>
              </li>
            ))}
          </ul>
        </Row>
      )}
      <Row
        title="Чувствительность"
        hint="Выше — слышит тише и дальше от микрофона, но чаще срабатывает зря. Полоска — громкость микрофона: звук за чертой идёт в распознавание."
        stacked
      >
        <RangeField
          label="Чувствительность микрофона"
          value={sensitivity}
          min={0}
          max={100}
          format={sensitivityText}
          onChange={(value) => updateSettings({ voiceSensitivity: value })}
        />
        {enabled && phase === 'listening' && <LevelMeter level={level} threshold={threshold} />}
      </Row>
      <Row
        title="Только со словом «trashee»"
        hint="Одно «дальше» без него не сработает. Меньше случайных срабатываний, если рядом говорят или играет что-то с речью."
      >
        <Switch
          label="Только со словом trashee"
          checked={requireWake}
          onChange={(checked) => updateSettings({ voiceRequireWake: checked })}
        />
      </Row>
      <Row
        title="Подавление шума"
        hint="Шумоподавление системы для микрофона. Если голос слышно плохо или он искажается, попробуй выключить."
      >
        <Switch
          label="Подавление шума"
          checked={noiseSuppression}
          onChange={(checked) => updateSettings({ voiceNoiseSuppression: checked })}
        />
      </Row>
      <Row title="Только мой голос · бета" hint={speakerHint()}>
        <Switch
          label="Только мой голос"
          checked={speakerCheck && profile !== null}
          onChange={setSpeakerCheck}
        />
      </Row>
      {enrollment && (
        <Row
          title={`Прочитай вслух (${enrollment.step + 1} из ${ENROLL_PHRASES.length})`}
          hint={`«${enrollment.phrase}». Обычным голосом, как будешь давать команды. Следующая фраза появится, когда эту услышу.`}
        >
          <button className="chip" onClick={cancelEnrollment}>
            Отменить
          </button>
        </Row>
      )}
      {profile && !enrollment && (
        <>
          <Row
            title="Голос записан"
            hint={`Образцов: ${profile.samples}, свой порог сходства ${Math.round(profile.threshold * 100)}%. Подстраивается под твой голос с каждой узнанной командой. Если перестал узнавать, перезапиши с тем микрофоном, что обычно.`}
          >
            <div className="row-buttons">
              <button className="chip" onClick={() => void startEnrollment()}>
                Перезаписать
              </button>
              <button className="chip" onClick={deleteVoiceProfile}>
                Удалить
              </button>
            </div>
          </Row>
          <Row
            title="Насколько строго"
            hint="Строже — меньше шансов, что сработает чужой голос, но чаще не узнаёт тебя."
          >
            <Segmented
              label="Строгость проверки голоса"
              options={STRICTNESS_OPTIONS}
              value={strictness}
              onChange={(value) => updateSettings({ voiceSpeakerStrictness: value })}
            />
          </Row>
        </>
      )}
      <Row
        title="Команды"
        hint="Одна команда без лишних слов сработает сама. Со словом «trashee» можно говорить свободнее: «trashee, поставь на паузу». Команда внутри разговора, вопроса или с «не» не выполняется."
        stacked
      >
        <ul className="voice-commands">
          {VOICE_COMMANDS.map((command) => (
            <li key={command.type}>
              <span>{command.label}</span>
              <span className="muted">{command.phrases.slice(0, 3).join(', ')}</span>
            </li>
          ))}
        </ul>
      </Row>
      {models.speech.status === 'ready' && !enabled && (
        <Row
          title="Модель распознавания"
          hint={`Занимает ${formatBytes(models.speech.total)}. Скачается снова, когда включишь голос.`}
        >
          <button className="chip" onClick={() => removeVoiceModel('speech')}>
            Удалить
          </button>
        </Row>
      )}
      {models.speaker.status === 'ready' && !speakerCheck && !enrollment && (
        <Row
          title="Модель голоса"
          hint={`Занимает ${formatBytes(models.speaker.total)}. Скачается снова, когда включишь «Только мой голос».`}
        >
          <button className="chip" onClick={() => removeVoiceModel('speaker')}>
            Удалить
          </button>
        </Row>
      )}
    </Section>
  )
}

function Section({
  title,
  index,
  children
}: {
  title: string
  index: number
  children: ReactNode
}): JSX.Element {
  return (
    <motion.section
      className="settings-section"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.05 + index * 0.06, type: 'spring', stiffness: 260, damping: 26 }}
    >
      <h3 className="section-title">{title}</h3>
      <div className="settings-card">{children}</div>
    </motion.section>
  )
}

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

export default function SettingsPage({
  account,
  onLogout
}: {
  account: Account
  onLogout: () => void
}): JSX.Element {
  const quality = useSettings((s) => s.quality)
  const speed = useSettings((s) => s.speed)
  const motionLevel = useSettings((s) => s.motion)
  const sidebarDock = useSettings((s) => s.sidebarDock)
  const sidebarDetached = useSettings((s) => s.sidebarDetached)
  const visualizer = useSettings((s) => s.visualizer)
  const dynamicColors = useSettings((s) => s.dynamicColors)
  const closeToTray = useSettings((s) => s.closeToTray)
  const discord = useSettings((s) => s.discord)
  const syncEnabled = useSettings((s) => s.sync)
  const { sync, pairing, startPairing, stopPairing } = useSyncSettings()
  // Discord needs an application registered by whoever builds the app; without one the row stays hidden.
  const [discordAvailable, setDiscordAvailable] = useState(false)
  const [preferUncensored, setPreferUncensored] = useState(false)
  const [hudHotkey, setHudHotkey] = useState(
    window.api.platform === 'darwin' ? 'CommandOrControl+Shift+Space' : 'Alt+Space'
  )
  const [recordingHotkey, setRecordingHotkey] = useState(false)
  const [autostart, setAutostart] = useState(false)

  useEffect(() => {
    void window.api.discordAvailable().then(setDiscordAvailable)
    void window.api.getPreferUncensored().then(setPreferUncensored)
    if (isTauri) {
      void rustHud
        .getHotkey()
        .then((hk) => hk && setHudHotkey(hk))
        .catch(() => {})
      void rustSystem
        .autostartGet()
        .then(setAutostart)
        .catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!recordingHotkey) return
    const formatKey = (event: KeyboardEvent): string | null => {
      const code = event.code
      const modifiers: string[] = []
      if (event.metaKey || event.ctrlKey) modifiers.push('CommandOrControl')
      if (event.altKey) modifiers.push('Alt')
      if (event.shiftKey) modifiers.push('Shift')
      if (modifiers.length === 0) return null
      if (/^(Meta|Control|Alt|Shift)(Left|Right)?$/.test(code)) return null
      let mainKey = ''
      if (code === 'Space') mainKey = 'Space'
      else if (code.startsWith('Key')) mainKey = code.slice(3)
      else if (code.startsWith('Digit')) mainKey = code.slice(5)
      else if (/^F\d{1,2}$/.test(code)) mainKey = code
      else if (code.startsWith('Arrow')) mainKey = code.slice(5)
      else if (['Tab', 'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight'].includes(code))
        mainKey = code
      else if (event.key.length === 1) mainKey = event.key.toUpperCase()
      return mainKey ? [...modifiers, mainKey].join('+') : null
    }
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecordingHotkey(false)
        return
      }
      const next = formatKey(event)
      if (!next) return
      setRecordingHotkey(false)
      void rustHud
        .setHotkey(next)
        .then((applied) => {
          setHudHotkey(applied)
          showToast(`Хоткей HUD: ${applied}`)
        })
        .catch((e) => showToast(String(e)))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recordingHotkey])
  const miniVisible = useMiniVisible()
  const miniAnchor = useMiniAnchor()
  const miniLook = useMiniLook()

  return (
    <div className="page settings">
      <div className="page-head">
        <motion.h2
          className="page-title"
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ type: 'spring', stiffness: 240, damping: 24 }}
        >
          Настройки
        </motion.h2>
      </div>

      <Section title="Звук" index={0}>
        <Row
          title="Качество"
          hint={
            account.hasPlus
              ? 'Меняется со следующего трека.'
              : 'Без Яндекс Плюса «Без потерь» может не сработать, тогда Яндекс отдаст лучшее из доступного.'
          }
        >
          <Segmented
            label="Качество звука"
            options={QUALITY_OPTIONS}
            value={quality}
            onChange={(value) => updateSettings({ quality: value })}
          />
        </Row>
        <Row
          title="Оригиналы без цензуры"
          hint="Автоматически заменяет замученные и подвергнутые цензуре слова в треках на оригинальные Explicit-мастеры без купюр."
        >
          <Switch
            label="Оригиналы без цензуры"
            checked={preferUncensored}
            onChange={(checked) => {
              setPreferUncensored(checked)
              void window.api.setPreferUncensored(checked)
            }}
          />
        </Row>
        <Row title="Скорость" hint="Тон остаётся прежним.">
          <Segmented
            label="Скорость воспроизведения"
            options={SPEED_OPTIONS}
            value={speed}
            onChange={(value) => updateSettings({ speed: value })}
          />
        </Row>
        <Row
          title="Аудио-рэк и эквалайзер"
          hint="Модульный DSP (в духе ViPER) без root. Двойной клик по полосе сбрасывает её."
          stacked
        >
          <AudioRackPanel />
        </Row>
      </Section>

      <Section title="Внешний вид" index={1}>
        <Row title="Анимации" hint="Если интерфейс тормозит, поставь «Поменьше» или «Выключены».">
          <Segmented
            label="Анимации"
            options={MOTION_OPTIONS}
            value={motionLevel}
            onChange={(value) => updateSettings({ motion: value })}
          />
        </Row>
        <Row title="Визуализатор" hint="Спектр звука внизу окна.">
          <Switch
            label="Визуализатор"
            checked={visualizer}
            onChange={(checked) => updateSettings({ visualizer: checked })}
          />
        </Row>
        <Row title="Цвета по обложке" hint="Фон и акценты подстраиваются под текущий трек.">
          <Switch
            label="Цвета по обложке"
            checked={dynamicColors}
            onChange={(checked) => updateSettings({ dynamicColors: checked })}
          />
        </Row>
        <Row
          title="Позиция панели"
          hint="Также можно перетащить за полоску-ручку к любому краю окна."
        >
          <Segmented
            label="Позиция панели"
            options={[
              { value: 'left', label: 'Слева' },
              { value: 'right', label: 'Справа' },
              { value: 'top', label: 'Сверху' },
              { value: 'bottom', label: 'Снизу' }
            ]}
            value={sidebarDock}
            onChange={(value) => updateSettings({ sidebarDock: value })}
          />
        </Row>
        <Row title="Парящая панель" hint="Выключите, чтобы примагнитить панель вплотную к окну.">
          <Switch
            label="Парящая панель"
            checked={sidebarDetached}
            onChange={(checked) => updateSettings({ sidebarDetached: checked })}
          />
        </Row>
        <SidebarItemsRow />
        <ExtraVisualAndAudioRows />
      </Section>

      <CustomizationSection />

      <Section title="Окно" index={2}>
        <Row
          title={
            window.api.platform === 'darwin'
              ? 'Играть после закрытия окна'
              : 'Сворачивать в трей при закрытии'
          }
          hint={
            window.api.platform === 'darwin'
              ? 'Крестик прячет окно, музыка продолжает играть. Вернуть окно можно из Dock или значка в строке меню.'
              : 'Крестик прячет окно, музыка продолжает играть. Вернуть окно и управлять музыкой можно из значка в трее.'
          }
        >
          <Switch
            label="Сворачивать в трей при закрытии"
            checked={closeToTrayOn(closeToTray, window.api.platform)}
            onChange={(checked) => updateSettings({ closeToTray: checked })}
          />
        </Row>
        {isTauri && (
          <Row
            title="Запускать при входе в систему"
            hint="Автоматически открывать trashee после входа в систему."
          >
            <Switch
              label="Запускать при входе в систему"
              checked={autostart}
              onChange={(checked) => {
                setAutostart(checked)
                void rustSystem.autostartSet(checked).catch((e) => {
                  setAutostart(!checked)
                  showToast(String(e))
                })
              }}
            />
          </Row>
        )}
        {isTauri && (
          <Row
            title="Spatial HUD (поверх окон)"
            hint={`Открывается поверх любого рабочего стола по ${hudHotkey}.`}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Segmented
                label="Клавиша Spatial HUD"
                options={[
                  { value: 'Alt+Space', label: 'Alt+Space' },
                  { value: 'CommandOrControl+Shift+Space', label: 'Ctrl+Shift+Space' },
                  { value: 'Alt+Shift+Space', label: 'Alt+Shift+Space' }
                ]}
                value={hudHotkey}
                onChange={(nextHk) => {
                  void rustHud
                    .setHotkey(nextHk)
                    .then((applied) => {
                      setHudHotkey(applied)
                      showToast(`Хоткей HUD: ${applied}`)
                    })
                    .catch((e) => showToast(String(e)))
                }}
              />
              <button
                className={`chip${recordingHotkey ? ' accent' : ''}`}
                onClick={() => setRecordingHotkey((v) => !v)}
              >
                {recordingHotkey ? 'Нажми сочетание…' : 'Своя клавиша'}
              </button>
              <button className="chip accent" onClick={() => void rustHud.openFromMain()}>
                Открыть HUD
              </button>
            </div>
          </Row>
        )}
      </Section>

      <Section title="Синхронизация" index={3}>
        <Row
          title="Телефон рядом"
          hint="Передавать музыку между компьютером и телефоном в одной сети и управлять одним с другого. Пока выключено, компьютер ничего не слушает в сети."
        >
          <Switch
            label="Синхронизация с телефоном"
            checked={syncEnabled}
            onChange={(checked) => updateSettings({ sync: checked })}
          />
        </Row>
        {sync.enabled && (
          <Row
            title="Подключить телефон"
            hint="Нужен trashee на телефоне, подключённом к той же Wi-Fi сети. Токен Яндекса между устройствами не передаётся."
            stacked={pairing !== null}
          >
            {pairing ? (
              <>
                <PairingCode pairing={pairing} onExpired={stopPairing} />
                <button className="chip" onClick={stopPairing}>
                  Отменить
                </button>
              </>
            ) : (
              <button className="chip accent" onClick={() => void startPairing()}>
                Показать код
              </button>
            )}
          </Row>
        )}
        {sync.enabled &&
          sync.devices.map((device) => (
            <Row key={device.id} title={device.name} hint={device.online ? 'В сети' : 'Не в сети'}>
              <button className="chip" onClick={() => window.api.syncForget(device.id)}>
                Забыть
              </button>
            </Row>
          ))}
      </Section>

      <Section title="Интеграции" index={4}>
        <Row
          title="Статус в Discord"
          hint={
            discordAvailable
              ? 'В профиле Discord будет видно, что ты слушаешь, с обложкой и полоской времени.'
              : 'В профиле Discord будет видно, что ты слушаешь, с обложкой и полоской времени. Нужен запущенный клиент Discord.'
          }
        >
          <Switch
            label="Статус в Discord"
            checked={discord}
            onChange={(checked) => updateSettings({ discord: checked })}
          />
        </Row>
      </Section>

      <VoiceSection />
      <WhisperSection />

      <Section title="Мини-плеер" index={5}>
        <Row
          title="Поверх всех окон"
          hint="Обложка, трек и кнопки управления в маленькой карточке или компактной капсуле Notch."
        >
          <Switch label="Мини-плеер" checked={miniVisible} onChange={toggleMini} />
        </Row>
        <Row
          title="Форма мини-плеера"
          hint="Notch закрепляется по верхнему центру (на MacBook сливается с вырезом) и раскрывается при наведении."
        >
          <Segmented
            label="Форма мини-плеера"
            options={[
              { value: 'card', label: 'Карточка' },
              { value: 'notch', label: 'Notch' }
            ]}
            value={miniLook.shape === 'notch' ? 'notch' : 'card'}
            onChange={(shape) => setMiniLook({ shape })}
          />
        </Row>
        {miniLook.shape !== 'notch' && (
          <Row
            title="Положение"
            hint="Выбор места возвращает карточку на него после перетаскивания."
          >
            <PositionPicker value={miniAnchor} onChange={setMiniAnchor} />
          </Row>
        )}
        <Row title="Прозрачность" hint="Фон карточки. Текст и кнопки остаются чёткими.">
          <RangeField
            label="Прозрачность мини-плеера"
            value={Math.round((1 - miniLook.opacity) * 100)}
            min={0}
            max={Math.round((1 - MINI_LIMITS.opacity.min) * 100)}
            format={(value) => `${value}%`}
            onChange={(value) => setMiniLook({ opacity: 1 - value / 100 })}
          />
        </Row>
        <Row title="Ширина">
          <RangeField
            label="Ширина мини-плеера"
            value={miniLook.width}
            min={MINI_LIMITS.width.min}
            max={MINI_LIMITS.width.max}
            format={(value) => `${value} px`}
            onChange={(value) => setMiniLook({ width: value })}
          />
        </Row>
        <Row title="Высота">
          <RangeField
            label="Высота мини-плеера"
            value={miniLook.height}
            min={MINI_LIMITS.height.min}
            max={MINI_LIMITS.height.max}
            format={(value) => `${value} px`}
            onChange={(value) => setMiniLook({ height: value })}
          />
        </Row>
        <Row
          title="Строка текста"
          hint="Стрелка внизу карточки открывает одну строчку текста под кнопками. Её можно включить и здесь."
        >
          <Switch
            label="Строка текста в мини-плеере"
            checked={miniLook.lyrics}
            onChange={(checked) => setMiniLook({ lyrics: checked })}
          />
        </Row>
        <Row title="Вернуть как было" hint="Стандартные размер и прозрачность.">
          <button
            className="chip"
            onClick={() =>
              setMiniLook({
                opacity: DEFAULT_MINI_LOOK.opacity,
                width: DEFAULT_MINI_LOOK.width,
                height: DEFAULT_MINI_LOOK.height
              })
            }
          >
            Сбросить
          </button>
        </Row>
      </Section>

      <CacheSection index={6} />

      <Section title="Горячие клавиши" index={7}>
        {shortcuts().map(([keys, action]) => (
          <div key={keys} className="setting-row shortcut">
            <kbd>{keys}</kbd>
            <span className="muted">{action}</span>
          </div>
        ))}
      </Section>

      <AdvancedRoadmapSection />

      <Section title="Аккаунт" index={8}>
        <Row title={account.login} hint={account.hasPlus ? 'Яндекс Плюс' : 'Без подписки'}>
          <motion.button
            className="chip danger"
            onClick={onLogout}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.93 }}
          >
            Выйти
          </motion.button>
        </Row>
      </Section>

      <AboutSection index={9} />

      <p className="muted small about">
        trashee — неофициальный клиент Яндекс Музыки. Он использует закрытое API сервиса, которое
        Яндекс может изменить.
      </p>
    </div>
  )
}

const NAV_ITEM_LABELS: Record<SidebarNavId, string> = {
  player: 'Плеер / Волна',
  search: 'Поиск',
  library: 'Коллекция',
  stats: 'Мой звук'
}

function SidebarItemsRow(): JSX.Element {
  const order = useSettings((s) => s.sidebarOrder)
  const hidden = useSettings((s) => s.sidebarHidden)
  const move = (idx: number, delta: number): void => {
    const nextIdx = idx + delta
    if (nextIdx < 0 || nextIdx >= order.length) return
    const next = [...order]
    const [item] = next.splice(idx, 1)
    next.splice(nextIdx, 0, item)
    updateSettings({ sidebarOrder: next })
  }
  const toggle = (id: SidebarNavId): void => {
    if (id === 'player') return
    const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]
    updateSettings({ sidebarHidden: next })
  }
  return (
    <Row
      title="Пункты панели"
      hint="Порядок также можно менять перетаскиванием иконок прямо в боковой панели."
      stacked
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
        {order.map((id, idx) => {
          const isHidden = hidden.includes(id)
          return (
            <div
              key={id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '6px 10px',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.04)'
              }}
            >
              <span style={{ opacity: isHidden ? 0.45 : 1, fontSize: 13 }}>
                {NAV_ITEM_LABELS[id]}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="chip"
                  disabled={idx === 0}
                  onClick={() => move(idx, -1)}
                  aria-label="Выше"
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="chip"
                  disabled={idx === order.length - 1}
                  onClick={() => move(idx, 1)}
                  aria-label="Ниже"
                >
                  ↓
                </button>
                {id !== 'player' && (
                  <button
                    type="button"
                    className={`chip${isHidden ? '' : ' on'}`}
                    onClick={() => toggle(id)}
                  >
                    {isHidden ? 'Скрыт' : 'Показан'}
                  </button>
                )}
              </div>
            </div>
          )
        })}
        <div>
          <button
            type="button"
            className="chip"
            onClick={() =>
              updateSettings({ sidebarOrder: [...SIDEBAR_NAV_IDS], sidebarHidden: [] })
            }
          >
            Сбросить порядок
          </button>
        </div>
      </div>
    </Row>
  )
}

function ExtraVisualAndAudioRows(): JSX.Element {
  const visualizerStyle = useSettings((s) => s.visualizerStyle)
  const glassStyle = useSettings((s) => s.glassStyle)
  const ambientTheme = useSettings((s) => s.ambientTheme)
  const uiSounds = useSettings((s) => s.uiSounds)
  const uiSoundsVolume = useSettings((s) => s.uiSoundsVolume)
  const quietAutostart = useSettings((s) => s.quietAutostart)
  const soundscape = useSettings((s) => s.soundscape)

  return (
    <>
      <Row title="Стиль визуализатора" hint="Меняет форму спектра в плеере и HUD.">
        <Segmented
          label="Стиль визуализатора"
          options={[
            { value: 'bars', label: 'Полосы' },
            { value: 'wave', label: 'Волна' },
            { value: 'radial', label: 'Кольцо' },
            { value: 'minimal', label: 'Линия' }
          ]}
          value={visualizerStyle}
          onChange={(v) => updateSettings({ visualizerStyle: v })}
        />
      </Row>
      <Row title="Стиль стекла" hint="Плотность блюра и контрастность панелей.">
        <Segmented
          label="Стиль стекла"
          options={[
            { value: 'soft', label: 'Мягкое' },
            { value: 'crystal', label: 'Стекло' },
            { value: 'solid', label: 'Плотное' }
          ]}
          value={glassStyle}
          onChange={(v) => updateSettings({ glassStyle: v })}
        />
      </Row>
      <Row title="Тема полноэкранного режима" hint="Оформление «Экрана» (Ambient).">
        <Segmented
          label="Тема Ambient"
          options={[
            { value: 'stage', label: 'Сцена' },
            { value: 'vinyl', label: 'Винил' },
            { value: 'cassette', label: 'Кассета' },
            { value: 'clock', label: 'Часы' }
          ]}
          value={ambientTheme}
          onChange={(v) => updateSettings({ ambientTheme: v })}
        />
      </Row>
      <Row title="Звуки интерфейса" hint="Мягкие стеклянные отклики и звук холодного запуска.">
        <Switch
          label="Звуки интерфейса"
          checked={uiSounds}
          onChange={(v) => updateSettings({ uiSounds: v })}
        />
      </Row>
      {uiSounds && (
        <Row title="Громкость UI-звуков">
          <RangeField
            label="Громкость UI-звуков"
            value={Math.round(uiSoundsVolume * 100)}
            min={5}
            max={100}
            step={5}
            format={(v) => `${v}%`}
            onChange={(v) => updateSettings({ uiSoundsVolume: v / 100 })}
          />
        </Row>
      )}
      <Row title="Тихий автозапуск" hint="Не играть звук запуска, если приложение открылось само.">
        <Switch
          label="Тихий автозапуск"
          checked={quietAutostart}
          onChange={(v) => updateSettings({ quietAutostart: v })}
        />
      </Row>
      <Row
        title="Фоновый саундскейп"
        hint="«Пад» — твой 60-сек эмбиент MP3 по кругу, остальные режимы — синтез."
      >
        <Segmented
          label="Саундскейп"
          options={[
            { value: 'off', label: 'Выкл' },
            { value: 'pad', label: 'Пад' },
            { value: 'rain', label: 'Дождь' },
            { value: 'vinyl', label: 'Винил' },
            { value: 'cassette', label: 'Лента' }
          ]}
          value={soundscape}
          onChange={(v) => updateSettings({ soundscape: v })}
        />
      </Row>
    </>
  )
}

function AdvancedRoadmapSection(): JSX.Element {
  const waveMood = useSettings((s) => s.waveMood)
  const waveDiversity = useSettings((s) => s.waveDiversity)
  const waveLanguage = useSettings((s) => s.waveLanguage)
  const cacheLimitMb = useSettings((s) => s.cacheLimitMb)
  const [scrobbleOn, setScrobbleOn] = useState(false)
  const [lbToken, setLbToken] = useState('')

  useEffect(() => {
    if (!isTauri) return
    void rustCache
      .getLimitMb()
      .then((mb) => updateSettings({ cacheLimitMb: mb }))
      .catch(() => {})
    void rustScrobble
      .getConfig()
      .then((cfg) => {
        setScrobbleOn(cfg.enabled)
        setLbToken(cfg.listenbrainzToken)
      })
      .catch(() => {})
  }, [])

  const saveScrobble = (enabled: boolean, token: string): void => {
    setScrobbleOn(enabled)
    setLbToken(token)
    if (isTauri) {
      void rustScrobble.setConfig({ enabled, listenbrainzToken: token }).catch(() => {})
    }
  }

  const exportBackup = async (): Promise<void> => {
    if (!isTauri) return
    const payload = await rustBackup.exportAll(getSettings())
    await window.api.copy(JSON.stringify(payload, null, 2))
    showToast('Резервная копия скопирована в буфер (JSON)')
  }

  const importBackup = async (): Promise<void> => {
    if (!isTauri) return
    try {
      const raw = await navigator.clipboard.readText()
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const restored = await rustBackup.importAll(parsed)
      if (restored && typeof restored === 'object') {
        updateSettings(restored)
      }
      showToast('Резервная копия импортирована')
    } catch {
      showToast('В буфере нет корректного JSON-бэкапа')
    }
  }

  return (
    <Section title="Волна, кэш и данные" index={7}>
      <Row title="Настроение «Моей волны»">
        <Segmented
          label="Настроение волны"
          options={[
            { value: 'all', label: 'Любое' },
            { value: 'active', label: 'Бодрое' },
            { value: 'calm', label: 'Спокойное' },
            { value: 'fun', label: 'Весёлое' },
            { value: 'sad', label: 'Грустное' }
          ]}
          value={waveMood}
          onChange={(v) => updateSettings({ waveMood: v })}
        />
      </Row>
      <Row title="Характер подбора">
        <Segmented
          label="Характер волны"
          options={[
            { value: 'default', label: 'Баланс' },
            { value: 'favorite', label: 'Любимое' },
            { value: 'discover', label: 'Новое' },
            { value: 'popular', label: 'Хиты' }
          ]}
          value={waveDiversity}
          onChange={(v) => updateSettings({ waveDiversity: v })}
        />
      </Row>
      <Row title="Язык треков">
        <Segmented
          label="Язык волны"
          options={[
            { value: 'any', label: 'Любой' },
            { value: 'russian', label: 'Русский' },
            { value: 'not-russian', label: 'Иностранный' }
          ]}
          value={waveLanguage}
          onChange={(v) => updateSettings({ waveLanguage: v })}
        />
      </Row>
      {isTauri && (
        <>
          <Row title="Лимит автокэша" hint="Старые треки удаляются автоматически.">
            <Segmented
              label="Лимит кэша"
              options={[
                { value: 500, label: '500 МБ' },
                { value: 1024, label: '1 ГБ' },
                { value: 2048, label: '2 ГБ' },
                { value: 5120, label: '5 ГБ' }
              ]}
              value={cacheLimitMb}
              onChange={(mb) => {
                updateSettings({ cacheLimitMb: mb })
                void rustCache.setLimitMb(mb).catch(() => {})
              }}
            />
          </Row>
          <Row
            title="Скробблинг (ListenBrainz)"
            hint="Очередь повторов сохраняется локально при потере сети."
          >
            <Switch
              label="Скробблинг"
              checked={scrobbleOn}
              onChange={(v) => saveScrobble(v, lbToken)}
            />
          </Row>
          {scrobbleOn && (
            <Row title="Токен ListenBrainz">
              <input
                type="password"
                className="text-input"
                placeholder="User token"
                value={lbToken}
                onChange={(e) => saveScrobble(scrobbleOn, e.target.value)}
              />
            </Row>
          )}
          <Row title="Резервная копия" hint="Настройки, DSP, хоткей и история (без OAuth-токена).">
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="chip" onClick={() => void exportBackup()}>
                Экспорт JSON
              </button>
              <button type="button" className="chip" onClick={() => void importBackup()}>
                Импорт
              </button>
            </div>
          </Row>
        </>
      )}
    </Section>
  )
}
