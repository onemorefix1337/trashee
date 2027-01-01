export type BassMode = 'natural' | 'pure_sub' | 'subwoofer'

export interface DspSettings {
  enabled: boolean
  outputGainDb: number
  pan: number
  limiterEnabled: boolean
  normalizeEnabled: boolean
  normalizeVolume: boolean
  bassEnabled: boolean
  bassMode: BassMode
  bassGainDb: number
  bassFreqHz: number
  bassMono: boolean
  clarityEnabled: boolean
  clarityGainDb: number
  tubeEnabled: boolean
  tubeDrive: number
  tubeMix: number
  stereoWidth: number
  crossfeedEnabled: boolean
  crossfeedLevel: number
  reverbEnabled: boolean
  reverbRoom: number
  reverbDamp: number
  reverbMix: number
  crossfadeSec: number
}

export const DEFAULT_DSP: DspSettings = {
  enabled: true,
  outputGainDb: 0,
  pan: 0,
  limiterEnabled: true,
  normalizeEnabled: false,
  normalizeVolume: false,
  bassEnabled: false,
  bassMode: 'natural',
  bassGainDb: 4,
  bassFreqHz: 70,
  bassMono: false,
  clarityEnabled: false,
  clarityGainDb: 3,
  tubeEnabled: false,
  tubeDrive: 0.35,
  tubeMix: 0.45,
  stereoWidth: 1,
  crossfeedEnabled: false,
  crossfeedLevel: 0.35,
  reverbEnabled: false,
  reverbRoom: 0.55,
  reverbDamp: 0.45,
  reverbMix: 0.22,
  crossfadeSec: 0
}

export interface DspPreset {
  id: string
  label: string
  speed?: number
  patch: Partial<DspSettings>
}

export const DSP_PRESETS: DspPreset[] = [
  {
    id: 'studio',
    label: 'Studio',
    speed: 1,
    patch: { ...DEFAULT_DSP, limiterEnabled: true }
  },
  {
    id: 'bass_boost',
    label: 'Bass Boost',
    speed: 1,
    patch: {
      bassEnabled: true,
      bassMode: 'natural',
      bassGainDb: 6,
      bassFreqHz: 75,
      bassMono: true,
      clarityEnabled: true,
      clarityGainDb: 2,
      limiterEnabled: true
    }
  },
  {
    id: 'pure_sub',
    label: 'Pure Sub',
    speed: 1,
    patch: {
      bassEnabled: true,
      bassMode: 'subwoofer',
      bassGainDb: 8.5,
      bassFreqHz: 60,
      bassMono: true,
      tubeEnabled: false,
      reverbEnabled: false,
      limiterEnabled: true
    }
  },
  {
    id: 'tube_warmth',
    label: 'Tube Warmth',
    speed: 1,
    patch: {
      tubeEnabled: true,
      tubeDrive: 0.55,
      tubeMix: 0.52,
      bassEnabled: true,
      bassMode: 'natural',
      bassGainDb: 3,
      clarityEnabled: true,
      clarityGainDb: 2.5,
      stereoWidth: 1.12
    }
  },
  {
    id: 'slowed_reverb',
    label: 'Slowed + Reverb',
    speed: 0.85,
    patch: {
      reverbEnabled: true,
      reverbRoom: 0.78,
      reverbDamp: 0.35,
      reverbMix: 0.42,
      bassEnabled: true,
      bassMode: 'pure_sub',
      bassGainDb: 4.5,
      stereoWidth: 1.24,
      tubeEnabled: true,
      tubeDrive: 0.25,
      tubeMix: 0.3
    }
  },
  {
    id: 'nightcore',
    label: 'Nightcore',
    speed: 1.22,
    patch: {
      clarityEnabled: true,
      clarityGainDb: 4.5,
      bassEnabled: true,
      bassMode: 'natural',
      bassGainDb: 3,
      reverbEnabled: false,
      stereoWidth: 1.15
    }
  },
  {
    id: 'late_night',
    label: 'Late Night',
    speed: 1,
    patch: {
      normalizeEnabled: true,
      crossfeedEnabled: true,
      crossfeedLevel: 0.5,
      bassEnabled: true,
      bassMode: 'natural',
      bassGainDb: 2.5,
      clarityEnabled: false,
      outputGainDb: -2,
      limiterEnabled: true
    }
  },
  {
    id: 'wide_stage',
    label: 'Wide Stage',
    speed: 1,
    patch: {
      stereoWidth: 1.42,
      clarityEnabled: true,
      clarityGainDb: 3.5,
      reverbEnabled: true,
      reverbRoom: 0.62,
      reverbDamp: 0.48,
      reverbMix: 0.18,
      crossfeedEnabled: false
    }
  },
  {
    id: 'crossfeed',
    label: 'Crossfeed',
    speed: 1,
    patch: {
      crossfeedEnabled: true,
      crossfeedLevel: 0.6,
      stereoWidth: 1.0,
      reverbEnabled: false,
      limiterEnabled: true
    }
  }
]

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))

export function sanitizeDsp(raw: unknown): DspSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const bool = (k: keyof DspSettings, fb: boolean): boolean =>
    typeof src[k] === 'boolean' ? (src[k] as boolean) : fb
  const num = (k: keyof DspSettings, fb: number, min: number, max: number): number =>
    typeof src[k] === 'number' && Number.isFinite(src[k]) ? clamp(src[k] as number, min, max) : fb
  const mode = src.bassMode
  return {
    enabled: bool('enabled', DEFAULT_DSP.enabled),
    outputGainDb: num('outputGainDb', DEFAULT_DSP.outputGainDb, -12, 6),
    pan: num('pan', DEFAULT_DSP.pan, -1, 1),
    limiterEnabled: bool('limiterEnabled', DEFAULT_DSP.limiterEnabled),
    normalizeEnabled: bool('normalizeEnabled', DEFAULT_DSP.normalizeEnabled),
    normalizeVolume: bool('normalizeVolume', DEFAULT_DSP.normalizeVolume),
    bassEnabled: bool('bassEnabled', DEFAULT_DSP.bassEnabled),
    bassMode:
      mode === 'natural' || mode === 'pure_sub' || mode === 'subwoofer'
        ? mode
        : DEFAULT_DSP.bassMode,
    bassGainDb: num('bassGainDb', DEFAULT_DSP.bassGainDb, 0, 12),
    bassFreqHz: num('bassFreqHz', DEFAULT_DSP.bassFreqHz, 40, 140),
    bassMono: bool('bassMono', DEFAULT_DSP.bassMono),
    clarityEnabled: bool('clarityEnabled', DEFAULT_DSP.clarityEnabled),
    clarityGainDb: num('clarityGainDb', DEFAULT_DSP.clarityGainDb, 0, 10),
    tubeEnabled: bool('tubeEnabled', DEFAULT_DSP.tubeEnabled),
    tubeDrive: num('tubeDrive', DEFAULT_DSP.tubeDrive, 0, 1),
    tubeMix: num('tubeMix', DEFAULT_DSP.tubeMix, 0, 1),
    stereoWidth: num('stereoWidth', DEFAULT_DSP.stereoWidth, 0, 2),
    crossfeedEnabled: bool('crossfeedEnabled', DEFAULT_DSP.crossfeedEnabled),
    crossfeedLevel: num('crossfeedLevel', DEFAULT_DSP.crossfeedLevel, 0, 1),
    reverbEnabled: bool('reverbEnabled', DEFAULT_DSP.reverbEnabled),
    reverbRoom: num('reverbRoom', DEFAULT_DSP.reverbRoom, 0.05, 0.96),
    reverbDamp: num('reverbDamp', DEFAULT_DSP.reverbDamp, 0, 0.95),
    reverbMix: num('reverbMix', DEFAULT_DSP.reverbMix, 0, 0.85),
    crossfadeSec: num('crossfadeSec', DEFAULT_DSP.crossfadeSec, 0, 8)
  }
}
