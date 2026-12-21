import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_DSP, DSP_PRESETS, sanitizeDsp } from './dsp.ts'

test('sanitizeDsp clamps out-of-range values and falls back on bad mode', () => {
  const clean = sanitizeDsp({
    outputGainDb: 99,
    pan: -5,
    bassMode: 'invalid',
    bassGainDb: 40,
    reverbMix: 5,
    crossfadeSec: 12
  })
  assert.equal(clean.outputGainDb, 6)
  assert.equal(clean.pan, -1)
  assert.equal(clean.bassMode, DEFAULT_DSP.bassMode)
  assert.equal(clean.bassGainDb, 12)
  assert.equal(clean.reverbMix, 0.85)
  assert.equal(clean.crossfadeSec, 8)
})

test('every DSP preset sanitizes cleanly', () => {
  for (const preset of DSP_PRESETS) {
    const merged = sanitizeDsp({ ...DEFAULT_DSP, ...preset.patch })
    assert.ok(merged.stereoWidth >= 0 && merged.stereoWidth <= 2)
    assert.ok(merged.reverbRoom >= 0.05 && merged.reverbRoom <= 0.96)
  }
})
