import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { AudioFallbackManager } from './fallback.ts'

test('AudioFallbackManager correctly detects likely censored tracks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trashee-fb-'))
  try {
    const manager = new AudioFallbackManager(join(dir, 'map.json'))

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
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('AudioFallbackManager resolves direct MP3 stream for censored track', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trashee-fb-'))
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(
      `<li class="tracks__item" data-musmeta='{"artist":"madk1d","title":"Барыга","url":"https://cdn.example/baryga.mp3"}'><div class="track__fulltime">1:31</div></li>`,
      { status: 200, headers: { 'Content-Type': 'text/html' } }
    )) as typeof fetch
  try {
    const manager = new AudioFallbackManager(join(dir, 'map.json'))
    const result = await manager.resolveFallback('test_track', 'madk1d', 'Барыга', 91000, true)
    assert.ok(result)
    assert.equal(result.codec, 'mp3')
    assert.equal(result.url, 'https://cdn.example/baryga.mp3')
    assert.equal(result.isUncensored, true)
    assert.equal(manager.isUncensoredTrack('test_track'), true)
  } finally {
    globalThis.fetch = originalFetch
    rmSync(dir, { recursive: true, force: true })
  }
})
