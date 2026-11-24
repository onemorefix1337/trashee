import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AudioFallbackManager } from './fallback.ts'

test('AudioFallbackManager correctly detects likely censored tracks', () => {
  const manager = new AudioFallbackManager()

  assert.equal(manager.isLikelyCensored('Хаски', 'Панелька'), true)
  assert.equal(manager.isLikelyCensored('Хаски', 'Пуля-дура'), true)
  assert.equal(manager.isLikelyCensored('Oxxxymiron', 'Город под подошвой'), true)
  assert.equal(manager.isLikelyCensored('Оксимирон', 'Последний звонок'), true)
  assert.equal(manager.isLikelyCensored('ЛСП', 'Монетка'), true)
  assert.equal(manager.isLikelyCensored('Noize MC', 'Чайлдфри'), true)
  assert.equal(manager.isLikelyCensored('Порнофильмы', 'Я так соскучился'), true)
  assert.equal(manager.isLikelyCensored('Кишлак', 'Слезы'), true)

  // Normal track without censorship
  assert.equal(manager.isLikelyCensored('Кино', 'Группа крови'), false)
  assert.equal(manager.isLikelyCensored('Чайковский', 'Лебединое озеро'), false)

  // When alwaysPreferUncensored is enabled, everything is checked
  manager.setAlwaysPreferUncensored(true)
  assert.equal(manager.isLikelyCensored('Кино', 'Группа крови'), true)
  assert.equal(manager.getAlwaysPreferUncensored(), true)
})

test('AudioFallbackManager resolves direct MP3 stream for censored track', async () => {
  const manager = new AudioFallbackManager()
  const result = await manager.resolveFallback('test_track', 'madk1d', 'Барыга', 91000, true)
  assert.ok(result)
  assert.equal(result.codec, 'mp3')
  assert.ok(result.url.startsWith('https://'))
  assert.equal(result.isUncensored, true)
  assert.equal(manager.isUncensoredTrack('test_track'), true)
})
