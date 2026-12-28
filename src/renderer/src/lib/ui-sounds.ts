import { invoke } from '@tauri-apps/api/core'
import startupSoundUrl from '../assets/sounds/startup.mp3'
import ambientPadUrl from '../assets/sounds/ambient-pad.mp3'
import { getSettings } from '../store/settings'

export type UiSoundKind =
  | 'startup'
  | 'hudOpen'
  | 'hudClose'
  | 'tap'
  | 'like'
  | 'dislike'
  | 'confirm'
  | 'handoff'
  | 'voiceStart'
  | 'voiceOk'
  | 'error'
  | 'sleepEnd'

export type SoundscapeKind = 'off' | 'pad' | 'rain' | 'vinyl' | 'cassette'

let ctx: AudioContext | null = null
let activeScape: {
  kind: SoundscapeKind
  setState: (volume: number, ducked: boolean) => void
  stop: () => void
} | null = null

function ensureCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!ctx) ctx = new Ctor()
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {})
  }
  return ctx
}

function playTone(
  ac: AudioContext,
  freq: number,
  startAt: number,
  dur: number,
  gainPeak: number,
  type: OscillatorType = 'sine',
  pan = 0,
  endFreq?: number
): void {
  const osc = ac.createOscillator()
  const gain = ac.createGain()
  const filter = ac.createBiquadFilter()
  filter.type = 'lowpass'
  filter.frequency.setValueAtTime(Math.min(5200, freq * 3.5), startAt)

  osc.type = type
  osc.frequency.setValueAtTime(freq, startAt)
  if (endFreq && endFreq > 0) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, startAt + dur)
  }

  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.linearRampToValueAtTime(gainPeak, startAt + Math.min(0.04, dur * 0.25))
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur)

  osc.connect(filter)
  filter.connect(gain)
  if (typeof ac.createStereoPanner === 'function') {
    const panner = ac.createStereoPanner()
    panner.pan.setValueAtTime(pan, startAt)
    gain.connect(panner)
    panner.connect(ac.destination)
  } else {
    gain.connect(ac.destination)
  }
  osc.start(startAt)
  osc.stop(startAt + dur + 0.04)
}

function playStartupAsset(volume: number): Promise<void> {
  const audio = new Audio(startupSoundUrl)
  audio.volume = Math.min(0.65, Math.max(0.05, volume))
  audio.preload = 'auto'
  return audio.play()
}

const hasTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** Plays a soft glass/crystalline UI feedback cue aligned to trashee's sonic identity. */
export function playUiSound(kind: UiSoundKind): void {
  const s = getSettings()
  if (!s.uiSounds || s.uiSoundsVolume <= 0.01) return
  if (kind === 'startup') {
    const vol = Math.min(0.85, Math.max(0.08, s.uiSoundsVolume * 0.85))
    if (s.customStartupSound) {
      const custom = new Audio(s.customStartupSound)
      custom.volume = Math.min(0.75, Math.max(0.05, vol))
      void custom.play().catch(() => playStartupSynth(s.uiSoundsVolume))
      return
    }
    if (hasTauri) {
      void invoke('ui_play_startup', { volume: vol }).catch(() => {
        void playStartupAsset(vol).catch(() => playStartupSynth(s.uiSoundsVolume))
      })
      return
    }
    void playStartupAsset(vol).catch(() => {
      playStartupSynth(s.uiSoundsVolume)
    })
    return
  }
  const ac = ensureCtx()
  if (!ac) return
  const vol = Math.min(0.45, Math.max(0.02, s.uiSoundsVolume * 0.32))
  const t = ac.currentTime
  const pack = s.uiSoundPack
  const pitch = pack === 'vinyl' ? 0.82 : pack === 'cassette' ? 0.92 : pack === 'mech' ? 1.18 : 1.0
  const wave: OscillatorType =
    pack === 'mech' ? 'square' : pack === 'cassette' ? 'triangle' : 'sine'
  const durMul = pack === 'mech' ? 0.65 : pack === 'vinyl' ? 1.25 : 1.0

  switch (kind) {
    case 'hudOpen':
      playTone(ac, 340 * pitch, t, 0.28 * durMul, vol * 0.26, wave, 0, 680 * pitch)
      playTone(ac, 523.25 * pitch, t + 0.05, 0.34 * durMul, vol * 0.22, wave)
      break
    case 'hudClose':
      playTone(ac, 480 * pitch, t, 0.26 * durMul, vol * 0.2, wave, 0, 260 * pitch)
      break
    case 'tap':
      playTone(
        ac,
        620 * pitch,
        t,
        0.08 * durMul,
        vol * 0.14,
        pack === 'glass' ? 'triangle' : wave,
        0,
        480 * pitch
      )
      break
    case 'like':
      playTone(ac, 523.25 * pitch, t, 0.18 * durMul, vol * 0.24, wave)
      playTone(ac, 659.25 * pitch, t + 0.06, 0.24 * durMul, vol * 0.22, wave)
      break
    case 'dislike':
      playTone(ac, 360 * pitch, t, 0.18 * durMul, vol * 0.18, wave, 0, 260 * pitch)
      break
    case 'confirm':
      playTone(ac, 587.33 * pitch, t, 0.14 * durMul, vol * 0.22, wave)
      playTone(ac, 880.0 * pitch, t + 0.07, 0.22 * durMul, vol * 0.18, wave)
      break
    case 'handoff':
      playTone(ac, 392.0 * pitch, t, 0.32 * durMul, vol * 0.22, wave, -0.75)
      playTone(ac, 523.25 * pitch, t + 0.09, 0.34 * durMul, vol * 0.22, wave, 0.0)
      playTone(ac, 783.99 * pitch, t + 0.18, 0.38 * durMul, vol * 0.2, wave, 0.75)
      break
    case 'voiceStart':
      playTone(ac, 440 * pitch, t, 0.16 * durMul, vol * 0.2, wave, 0, 587.33 * pitch)
      break
    case 'voiceOk':
      playTone(ac, 659.25 * pitch, t, 0.14 * durMul, vol * 0.2, wave)
      break
    case 'error':
      playTone(ac, 210 * pitch, t, 0.12 * durMul, vol * 0.22, 'triangle')
      playTone(ac, 185 * pitch, t + 0.11, 0.16 * durMul, vol * 0.18, 'triangle')
      break
    case 'sleepEnd':
      playTone(ac, 293.66 * pitch, t, 2.8, vol * 0.28, 'sine')
      playTone(ac, 440.0 * pitch, t + 0.2, 2.6, vol * 0.18, 'sine')
      break
  }
}

function playStartupSynth(uiSoundsVolume: number): void {
  const ac = ensureCtx()
  if (!ac) return
  const vol = Math.min(0.45, Math.max(0.02, uiSoundsVolume * 0.32))
  const t = ac.currentTime
  playTone(ac, 261.63, t, 2.2, vol * 0.48, 'triangle')
  playTone(ac, 329.63, t + 0.09, 2.3, vol * 0.42, 'sine')
  playTone(ac, 392.0, t + 0.18, 2.5, vol * 0.38, 'sine')
  playTone(ac, 493.88, t + 0.32, 2.6, vol * 0.28, 'sine')
  playTone(ac, 587.33, t + 0.48, 2.7, vol * 0.2, 'sine')
}

function startPadAsset(
  volume: number,
  initialDucked: boolean
): {
  kind: SoundscapeKind
  setState: (v: number, d: boolean) => void
  stop: () => void
} {
  const audio = new Audio(ambientPadUrl)
  audio.loop = true
  audio.preload = 'auto'
  audio.volume = 0
  let stopped = false
  let ducked = initialDucked
  let target = Math.min(0.75, Math.max(0.04, volume * 0.72))
  let fadeTimer: number | null = null

  const clearFade = (): void => {
    if (fadeTimer !== null) {
      window.clearInterval(fadeTimer)
      fadeTimer = null
    }
  }

  const rampTo = (to: number, ms: number, onDone?: () => void): void => {
    clearFade()
    const from = audio.volume
    const steps = Math.max(1, Math.round(ms / 40))
    let step = 0
    fadeTimer = window.setInterval(() => {
      step += 1
      const p = Math.min(1, step / steps)
      audio.volume = Math.max(0, Math.min(1, from + (to - from) * p))
      if (p >= 1) {
        clearFade()
        onDone?.()
      }
    }, 40)
  }

  const startPlayback = (fadeMs: number): void => {
    if (stopped || ducked) return
    void audio
      .play()
      .then(() => {
        if (!stopped && !ducked) rampTo(target, fadeMs)
      })
      .catch(() => {
        // Fallback to procedural pad if media playback is blocked.
        if (!stopped) {
          stopped = true
          clearFade()
          if (activeScape?.kind === 'pad') {
            activeScape = startSynthSoundscape('pad', volume, ducked)
          }
        }
      })
  }

  if (!ducked) {
    startPlayback(1200)
  }

  return {
    kind: 'pad',
    setState: (nextVol: number, nextDucked: boolean) => {
      target = Math.min(0.75, Math.max(0.04, nextVol * 0.72))
      const wasDucked = ducked
      ducked = nextDucked
      if (stopped) return
      if (ducked) {
        if (!audio.paused) {
          rampTo(0, 850, () => {
            if (ducked) audio.pause()
          })
        }
      } else if (wasDucked || audio.paused) {
        startPlayback(1200)
      } else {
        rampTo(target, 240)
      }
    },
    stop: () => {
      stopped = true
      rampTo(0, 600, () => {
        audio.pause()
        audio.currentTime = 0
      })
    }
  }
}

/** Plays or updates loopable ambient beds (deep pad MP3, rain, vinyl crackle, tape hiss). */
export function setSoundscape(kind: SoundscapeKind, volume = 0.25, ducked = false): void {
  if (activeScape?.kind === kind) {
    activeScape.setState(volume, ducked)
    return
  }
  if (activeScape) {
    activeScape.stop()
    activeScape = null
  }
  if (kind === 'off') return
  if (kind === 'pad') {
    activeScape = startPadAsset(volume, ducked)
    return
  }
  activeScape = startSynthSoundscape(kind, volume, ducked)
}

function startSynthSoundscape(
  kind: Exclude<SoundscapeKind, 'off'>,
  volume: number,
  initialDucked: boolean
): { kind: SoundscapeKind; setState: (v: number, d: boolean) => void; stop: () => void } {
  const ac = ensureCtx()
  if (!ac) {
    return { kind, setState: () => {}, stop: () => {} }
  }

  const master = ac.createGain()
  const computeGain = (v: number): number => Math.min(0.35, Math.max(0.02, v * 0.35))
  const targetGain = initialDucked ? 0.0001 : computeGain(volume)
  master.gain.setValueAtTime(0.0001, ac.currentTime)
  if (!initialDucked) {
    master.gain.linearRampToValueAtTime(targetGain, ac.currentTime + 1.2)
  }
  master.connect(ac.destination)

  const disposers: (() => void)[] = []

  if (kind === 'pad') {
    const freqs = [110, 164.81, 196, 246.94]
    freqs.forEach((f, idx) => {
      const osc = ac.createOscillator()
      const filter = ac.createBiquadFilter()
      const g = ac.createGain()
      osc.type = idx % 2 === 0 ? 'sine' : 'triangle'
      osc.frequency.setValueAtTime(f, ac.currentTime)
      filter.type = 'lowpass'
      filter.frequency.setValueAtTime(420 + idx * 120, ac.currentTime)
      g.gain.setValueAtTime(0.18 / freqs.length, ac.currentTime)
      osc.connect(filter)
      filter.connect(g)
      g.connect(master)
      osc.start()
      disposers.push(() => {
        try {
          osc.stop()
          osc.disconnect()
        } catch {
          /* ignore */
        }
      })
    })
  } else {
    const len = ac.sampleRate * 3
    const buf = ac.createBuffer(1, len, ac.sampleRate)
    const data = buf.getChannelData(0)
    let last = 0
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1
      if (kind === 'rain') {
        last = (last + 0.02 * white) / 1.02
        data[i] = last * 3.0
      } else if (kind === 'vinyl') {
        const pop = Math.random() < 0.0012 ? (Math.random() * 2 - 1) * 0.9 : 0
        data[i] = white * 0.015 + pop
      } else {
        // cassette tape hiss
        data[i] = white * 0.055
      }
    }
    const src = ac.createBufferSource()
    src.buffer = buf
    src.loop = true
    const filter = ac.createBiquadFilter()
    filter.type = kind === 'rain' ? 'bandpass' : kind === 'vinyl' ? 'highpass' : 'lowpass'
    filter.frequency.setValueAtTime(
      kind === 'rain' ? 750 : kind === 'vinyl' ? 1600 : 3800,
      ac.currentTime
    )
    src.connect(filter)
    filter.connect(master)
    src.start()
    disposers.push(() => {
      try {
        src.stop()
        src.disconnect()
      } catch {
        /* ignore */
      }
    })
  }

  return {
    kind,
    setState: (nextVol: number, nextDucked: boolean) => {
      const now = ac.currentTime
      const nextGain = nextDucked ? 0.0001 : computeGain(nextVol)
      master.gain.cancelScheduledValues(now)
      master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), now)
      master.gain.linearRampToValueAtTime(nextGain, now + (nextDucked ? 0.85 : 1.1))
    },
    stop: () => {
      const now = ac.currentTime
      master.gain.cancelScheduledValues(now)
      master.gain.setValueAtTime(master.gain.value, now)
      master.gain.linearRampToValueAtTime(0.0001, now + 0.6)
      window.setTimeout(() => {
        disposers.forEach((fn) => fn())
        try {
          master.disconnect()
        } catch {
          /* ignore */
        }
      }, 650)
    }
  }
}
