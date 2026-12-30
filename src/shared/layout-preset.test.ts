import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_SETTINGS } from './settings.ts'
import {
  BUILTIN_LAYOUT_PRESETS,
  LAYOUT_CODE_PREFIX,
  decodeLayoutCode,
  encodeLayoutCode
} from './layout-preset.ts'

test('layout share code round-trips cleanly', () => {
  const code = encodeLayoutCode({
    ...DEFAULT_SETTINGS,
    bgMode: 'blur',
    uiFont: 'mono',
    uiRadius: 'sharp',
    glassOpacity: 0.55,
    lyricsAlign: 'center',
    lyricsStyle: 'glow',
    appIconTheme: 'neon'
  })
  assert.ok(code.startsWith(LAYOUT_CODE_PREFIX))
  const patch = decodeLayoutCode(code)
  assert.ok(patch)
  assert.equal(patch.bgMode, 'blur')
  assert.equal(patch.uiFont, 'mono')
  assert.equal(patch.uiRadius, 'sharp')
  assert.equal(patch.glassOpacity, 0.55)
  assert.equal(patch.lyricsAlign, 'center')
  assert.equal(patch.lyricsStyle, 'glow')
  assert.equal(patch.appIconTheme, 'neon')
})

test('builtin layout presets are all valid', () => {
  assert.equal(BUILTIN_LAYOUT_PRESETS.length, 5)
  for (const p of BUILTIN_LAYOUT_PRESETS) {
    assert.ok(p.id && p.label && Object.keys(p.patch).length > 3)
  }
  assert.equal(decodeLayoutCode('bad-code'), null)
})
