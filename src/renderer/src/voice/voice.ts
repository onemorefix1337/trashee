import { invoke } from '@tauri-apps/api/core'
import { listen as tauriListen } from '@tauri-apps/api/event'
import { interpret, type VoiceConfig, type VoiceEvent } from '../../../shared/voice'
import { startRecognizer, type Recognizer, type Utterance } from '../lib/voice-recognizer'
import { loadSpeakerEngine, type SpeakerEngine } from '../lib/voice-speaker'
import { installWebviewGuard } from '../lib/webview-guard'

installWebviewGuard()

interface VoiceWindowBridge {
  config: () => Promise<VoiceConfig>
  onConfig: (callback: (config: VoiceConfig) => void) => () => void
  modelBytes: () => Promise<Uint8Array | null>
  speakerPack: () => Promise<{ model: Uint8Array; runtime: Uint8Array } | null>
  report: (event: VoiceEvent) => void
}

const voiceBridge: VoiceWindowBridge = window.voice ?? {
  config: () => invoke<VoiceConfig>('voice_config_get'),
  onConfig: (callback) => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    void tauriListen<VoiceConfig>('voice:config', (ev) => {
      if (!cancelled) callback(ev.payload)
    }).then((fn) => {
      if (cancelled) fn()
      else unlisten = fn
    })
    return () => {
      cancelled = true
      unlisten?.()
    }
  },
  modelBytes: () =>
    invoke<ArrayBuffer>('voice_model_bytes')
      .then((buf) => new Uint8Array(buf))
      .catch(() => null),
  speakerPack: () =>
    Promise.all([
      invoke<ArrayBuffer>('voice_speaker_model_bytes'),
      invoke<ArrayBuffer>('voice_speaker_runtime_bytes')
    ])
      .then(([model, runtime]) => ({
        model: new Uint8Array(model),
        runtime: new Uint8Array(runtime)
      }))
      .catch(() => null),
  report: (event) => {
    void invoke('voice_report', { event })
  }
}

/** A sample of the user's voice for learning it has to be at least this long ("Пауза" said quickly is about this). */
const MIN_SAMPLE_SECONDS = 0.5

let config: VoiceConfig | null = null
let recognizer: Recognizer | null = null
let speaker: Promise<SpeakerEngine | null> | null = null

const friendly = (error: unknown): string => {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : ''
  return name === 'NotAllowedError' || name === 'NotFoundError' || name === 'NotReadableError'
    ? 'Микрофон недоступен. Проверь, что он подключён и разрешён для trashee.'
    : message || 'Не удалось включить микрофон'
}

/** The voice model is loaded the first time it is needed, and only once. */
function speakerEngine(): Promise<SpeakerEngine | null> {
  speaker ??= voiceBridge
    .speakerPack()
    .then((pack) => {
      // Not downloaded yet: ask again next time instead of remembering that there is none.
      if (!pack) speaker = null
      return pack ? loadSpeakerEngine(pack) : null
    })
    .catch((error: unknown) => {
      speaker = null
      voiceBridge.report({
        kind: 'error',
        message: `Модель голоса не загрузилась: ${friendly(error)}`
      })
      return null
    })
  return speaker ?? Promise.resolve(null)
}

async function onUtterance({ text, words, audio }: Utterance): Promise<void> {
  const current = config
  if (!current) return
  const seconds = audio.length / 16000

  if (current.mode === 'enroll') {
    if (seconds < MIN_SAMPLE_SECONDS) return
    const embedding = await (await speakerEngine())?.embed(audio)
    if (embedding) voiceBridge.report({ kind: 'sample', embedding: Array.from(embedding), seconds })
    return
  }

  // The voice is only fingerprinted when it said a command: no work for ordinary talk. The app compares it.
  let embedding: number[] | null = null
  if (
    current.checkSpeaker &&
    interpret(text, words, { requireWake: false, minConfidence: 0 }).action
  ) {
    const vector = await (await speakerEngine())?.embed(audio)
    embedding = vector ? Array.from(vector) : null
  }
  voiceBridge.report({ kind: 'heard', text, words, embedding, seconds })
}

async function apply(next: VoiceConfig): Promise<void> {
  const before = config
  config = next
  if (!recognizer || !before) return
  if (before.sensitivity !== next.sensitivity) recognizer.setSensitivity(next.sensitivity)
  if (before.noiseSuppression !== next.noiseSuppression) {
    await recognizer.setNoiseSuppression(next.noiseSuppression).catch((error: unknown) => {
      voiceBridge.report({ kind: 'error', message: friendly(error) })
    })
  }
  if ((next.checkSpeaker || next.mode === 'enroll') && !speaker) void speakerEngine()
}

/** Starts listening as soon as the page loads, and tells the app how it went. */
async function listen(): Promise<void> {
  try {
    config = await voiceBridge.config()
    if (!config) throw new Error('Нет настроек')
    voiceBridge.onConfig((next) => void apply(next))
    const model = await voiceBridge.modelBytes()
    if (!model) throw new Error('Модель не найдена')
    if (config.checkSpeaker || config.mode === 'enroll') void speakerEngine()
    recognizer = await startRecognizer({
      model,
      sensitivity: config.sensitivity,
      noiseSuppression: config.noiseSuppression,
      onUtterance: (utterance) => void onUtterance(utterance),
      onLevel: (level, threshold) => voiceBridge.report({ kind: 'level', level, threshold }),
      onFailure: (message) => voiceBridge.report({ kind: 'error', message })
    })
    voiceBridge.report({ kind: 'listening' })
  } catch (error) {
    voiceBridge.report({ kind: 'error', message: friendly(error) })
  }
}

void listen()
