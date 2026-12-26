import type { DspSettings } from './dsp'

const EQ_BAND_COUNT = 10
const EQ_LIMIT_DB = 12

export const PRESET_CODE_PREFIX = 'trashee-eq1:'

export interface AudioPresetPayload {
  eqPreset: string
  eqGains: number[]
  dsp?: DspSettings
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i])
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlToBytes(input: string): Uint8Array {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/')
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4))
  const bin = atob(b64 + pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

const clampGain = (value: number): number =>
  Math.max(-EQ_LIMIT_DB, Math.min(EQ_LIMIT_DB, Number.isFinite(value) ? value : 0))

export function encodeAudioPresetCode(payload: AudioPresetPayload): string {
  const json = JSON.stringify({
    v: 1,
    p: payload.eqPreset,
    g: payload.eqGains.slice(0, EQ_BAND_COUNT).map((v) => Math.round(clampGain(v) * 2) / 2),
    d: payload.dsp ? payload.dsp : undefined
  })
  return `${PRESET_CODE_PREFIX}${bytesToBase64Url(new TextEncoder().encode(json))}`
}

export function encodeAudioPresetJson(payload: AudioPresetPayload): string {
  return JSON.stringify(
    {
      eqPreset: payload.eqPreset,
      eqGains: payload.eqGains.slice(0, EQ_BAND_COUNT).map(clampGain),
      ...(payload.dsp ? { dsp: payload.dsp } : {})
    },
    null,
    2
  )
}

export function decodeAudioPreset(rawInput: string): AudioPresetPayload | null {
  const trimmed = rawInput.trim()
  if (!trimmed) return null
  try {
    let parsed: Record<string, unknown>
    if (trimmed.startsWith(PRESET_CODE_PREFIX)) {
      const encoded = trimmed.slice(PRESET_CODE_PREFIX.length).trim()
      const decoded = new TextDecoder().decode(base64UrlToBytes(encoded))
      parsed = JSON.parse(decoded) as Record<string, unknown>
    } else {
      parsed = JSON.parse(trimmed) as Record<string, unknown>
    }
    if (!parsed || typeof parsed !== 'object') return null

    const rawGains = Array.isArray(parsed.eqGains)
      ? parsed.eqGains
      : Array.isArray(parsed.g)
        ? parsed.g
        : null
    const rawPreset =
      typeof parsed.eqPreset === 'string'
        ? parsed.eqPreset
        : typeof parsed.p === 'string'
          ? parsed.p
          : 'custom'
    const rawDsp = parsed.dsp ?? parsed.d

    const eqGains =
      rawGains && rawGains.length === EQ_BAND_COUNT
        ? rawGains.map((v) => clampGain(Number(v)))
        : null
    const dsp = rawDsp && typeof rawDsp === 'object' ? (rawDsp as DspSettings) : undefined

    if (!eqGains && !dsp) return null
    return {
      eqPreset: rawPreset || 'custom',
      eqGains: eqGains ?? new Array<number>(EQ_BAND_COUNT).fill(0),
      ...(dsp ? { dsp } : {})
    }
  } catch {
    return null
  }
}
