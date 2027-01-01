import assert from 'node:assert/strict'
import test from 'node:test'
import { LISTENING_SCENARIOS } from './scenarios.ts'
import { DEFAULT_SETTINGS, EQ_PRESETS, sanitizeSettings } from './settings.ts'

test('LISTENING_SCENARIOS defines the four expected presets', () => {
  assert.deepEqual(
    LISTENING_SCENARIOS.map((s) => ({ id: s.id, label: s.label })),
    [
      { id: 'focus', label: 'Фокус' },
      { id: 'night', label: 'Ночь' },
      { id: 'road', label: 'Дорога' },
      { id: 'workout', label: 'Тренировка' }
    ]
  )
})

test('every scenario patch survives sanitizeSettings cleanly', () => {
  for (const scenario of LISTENING_SCENARIOS) {
    const merged = sanitizeSettings({ ...DEFAULT_SETTINGS, ...scenario.patch })
    for (const [key, value] of Object.entries(scenario.patch)) {
      assert.deepEqual(
        merged[key as keyof typeof merged],
        value,
        `scenario ${scenario.id} field ${key}`
      )
    }
    const preset = EQ_PRESETS.find((p) => p.id === scenario.patch.eqPreset)
    assert.ok(preset, `scenario ${scenario.id} eqPreset exists`)
    assert.deepEqual(scenario.patch.eqGains, preset.gains)
  }
})
