import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_DSP } from './dsp.ts'
import {
  PRESET_CODE_PREFIX,
  decodeAudioPreset,
  encodeAudioPresetCode,
  encodeAudioPresetJson
} from './audio-preset.ts'

test('round-trips short share code with EQ and DSP', () => {
  const code = encodeAudioPresetCode({
    eqPreset: 'custom',
    eqGains: [4, 3, 2, 0, -1, 0, 2, 3, 4, 5],
    dsp: { ...DEFAULT_DSP, enabled: true, bassGainDb: 6, crossfadeSec: 3.5 }
  })
  assert.ok(code.startsWith(PRESET_CODE_PREFIX))
  const decoded = decodeAudioPreset(code)
  assert.ok(decoded)
  assert.equal(decoded.eqPreset, 'custom')
  assert.deepEqual(decoded.eqGains, [4, 3, 2, 0, -1, 0, 2, 3, 4, 5])
  assert.equal(decoded.dsp?.enabled, true)
  assert.equal(decoded.dsp?.bassGainDb, 6)
  assert.equal(decoded.dsp?.crossfadeSec, 3.5)
})

test('decodes legacy JSON format and clamps invalid gains', () => {
  const json = encodeAudioPresetJson({
    eqPreset: 'bass',
    eqGains: [99, -99, 1, 2, 3, 4, 5, 6, 7, 8]
  })
  const decoded = decodeAudioPreset(json)
  assert.ok(decoded)
  assert.equal(decoded.eqPreset, 'bass')
  assert.equal(decoded.eqGains[0], 12)
  assert.equal(decoded.eqGains[1], -12)
})

test('returns null for garbage input', () => {
  assert.equal(decodeAudioPreset(''), null)
  assert.equal(decodeAudioPreset('not-a-preset'), null)
  assert.equal(decodeAudioPreset(`${PRESET_CODE_PREFIX}!!!`), null)
})
