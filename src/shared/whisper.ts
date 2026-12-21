import type { LyricLine } from './types'

export type WhisperTier = 'lite' | 'balanced' | 'ultra'
export type WhisperLanguage = 'auto' | 'ru' | 'en'

export interface WhisperTierInfo {
  id: WhisperTier
  label: string
  modelLabel: string
  hint: string
  sizeText: string
}

export const WHISPER_TIERS: WhisperTierInfo[] = [
  {
    id: 'lite',
    label: 'Слабый ПК',
    modelLabel: 'base · q5_1',
    hint: 'Минимум памяти и нагрузки, работает быстро даже на старом процессоре, но может ошибаться на сложном вокале.',
    sizeText: '~60 МБ'
  },
  {
    id: 'balanced',
    label: 'Мощный ПК',
    modelLabel: 'large-v3-turbo · q5_0',
    hint: 'Лучший баланс скорости и точности для русского и английского. Рекомендуется для большинства ПК и Mac.',
    sizeText: '~574 МБ'
  },
  {
    id: 'ultra',
    label: 'Очень мощный ПК',
    modelLabel: 'large-v3 · q5_0',
    hint: 'Максимальное качество распознавания на сложном вокале, быстром рэпе и плотных миксах. Требует GPU или мощный CPU.',
    sizeText: '~1.1 ГБ'
  }
]

export const WHISPER_TIER_IDS: WhisperTier[] = ['lite', 'balanced', 'ultra']
export const WHISPER_LANGUAGES: { value: WhisperLanguage; label: string }[] = [
  { value: 'auto', label: 'Авто' },
  { value: 'ru', label: 'Русский' },
  { value: 'en', label: 'English' }
]

export interface WhisperModelState {
  id: WhisperTier
  label: string
  file: string
  status: 'missing' | 'downloading' | 'ready' | 'error'
  received: number
  total: number
  error?: string
}

export interface WhisperStatus {
  cliAvailable: boolean
  cliPath?: string
  ffmpegAvailable: boolean
  models: WhisperModelState[]
  activeTrackId?: string
}

export interface WhisperProgressEvent {
  trackId: string
  tier: string
  status: 'starting' | 'running' | 'done' | 'cancelled' | 'error'
  lines: LyricLine[]
  percent?: number
  error?: string
}
