import type { Settings } from './settings'

export interface ListeningScenario {
  id: 'focus' | 'night' | 'road' | 'workout'
  label: string
  description: string
  patch: Partial<Settings>
}

export const LISTENING_SCENARIOS: ListeningScenario[] = [
  {
    id: 'focus',
    label: 'Фокус',
    description: 'Спокойная волна, мягкий дождь, минимум отвлечений.',
    patch: {
      eqPreset: 'vocal',
      eqGains: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
      waveMood: 'calm',
      soundscape: 'rain',
      bgMode: 'ambient',
      glassOpacity: 0.78,
      weatherMode: 'rain',
      coverAnim: 'static',
      motion: 'reduced',
      videoCovers: false
    }
  },
  {
    id: 'night',
    label: 'Ночь',
    description: 'OLED-фон, винил, звёзды и мягкая ночная атмосфера.',
    patch: {
      eqPreset: 'flat',
      eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      waveMood: 'calm',
      soundscape: 'vinyl',
      bgMode: 'oled',
      glassOpacity: 0.86,
      weatherMode: 'stars',
      coverAnim: 'vinyl',
      autoDayNight: true
    }
  },
  {
    id: 'road',
    label: 'Дорога',
    description: 'Бодрый звук, размытая обложка и живые видеообложки.',
    patch: {
      eqPreset: 'rock',
      eqGains: [4, 3, 2, -1, -2, -1, 2, 3, 4, 4],
      waveMood: 'fun',
      soundscape: 'off',
      bgMode: 'blur',
      glassOpacity: 0.66,
      weatherMode: 'fog',
      coverAnim: 'tilt',
      videoCovers: true
    }
  },
  {
    id: 'workout',
    label: 'Тренировка',
    description: 'Усиленный бас, бодрая волна, жидкий фон и пульсация.',
    patch: {
      eqPreset: 'bass',
      eqGains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
      waveMood: 'active',
      soundscape: 'off',
      bgMode: 'liquid',
      glassOpacity: 0.6,
      weatherMode: 'storm',
      coverAnim: 'bass',
      motion: 'full',
      videoCovers: true
    }
  }
]
