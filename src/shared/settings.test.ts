import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_SETTINGS,
  EQ_BANDS,
  EQ_PRESETS,
  closeToTrayOn,
  sanitizeSettings
} from './settings.ts'

test('garbage falls back to the defaults', () => {
  for (const junk of [
    null,
    undefined,
    42,
    'text',
    [],
    { quality: 'ultra', motion: 7, speed: 'fast' }
  ]) {
    assert.deepEqual(sanitizeSettings(junk), DEFAULT_SETTINGS)
  }
})

test('valid settings survive a round trip', () => {
  const saved = {
    quality: 'lossless',
    motion: 'reduced',
    visualizer: false,
    dynamicColors: false,
    sidebarCollapsed: true,
    sidebarDock: 'bottom',
    sidebarDetached: false,
    sidebarOrder: ['library', 'player', 'stats', 'search'],
    sidebarHidden: ['stats'],
    closeToTray: false,
    discord: true,
    voice: true,
    voiceSensitivity: 70,
    voiceRequireWake: true,
    voiceNoiseSuppression: false,
    voiceSpeakerCheck: true,
    voiceSpeakerStrictness: 'strict',
    sync: true,
    prefetchNext: false,
    speed: 1.25,
    eqPreset: 'bass',
    eqGains: EQ_PRESETS[1].gains,
    visualizerStyle: 'wave',
    glassStyle: 'solid',
    ambientTheme: 'vinyl',
    keepAwakeAmbient: false,
    uiSounds: false,
    uiSoundsVolume: 0.45,
    quietAutostart: false,
    soundscape: 'rain',
    cacheLimitMb: 1024,
    waveMood: 'calm',
    waveDiversity: 'discover',
    waveLanguage: 'russian',
    whisperTier: 'ultra',
    whisperLanguage: 'ru',
    whisperAuto: true,
    accentMode: 'duotone',
    fixedAccent: '#ff6b8b',
    bgMode: 'liquid',
    bgCustomUrl: '',
    glassOpacity: 0.65,
    glassBlurPx: 30,
    uiRadius: 'pill',
    glassBorder: 1.5,
    uiFont: 'mono',
    listDensity: 'compact',
    coverAnim: 'vinyl',
    lyricsSize: 'lg',
    lyricsAlign: 'center',
    lyricsStyle: 'glow',
    lyricsOffsets: { '123': 0.5 },
    playerHiddenActions: ['sleep'],
    uiSoundPack: 'vinyl',
    customStartupSound: '',
    doubleClickTrackAction: 'queue',
    doubleClickCoverAction: 'quote',
    appIconTheme: 'neon',
    notchHoverDelayMs: 200,
    notchShowArt: false,
    notchShowSpectrum: true,
    notchShowTimer: true,
    notchShowLike: false,
    audioDeviceProfiles: {
      headphones: {
        label: 'Наушники',
        eqPreset: 'bass',
        eqGains: EQ_PRESETS[1].gains
      }
    },
    weatherMode: 'snow',
    weatherGeoConsent: 'granted',
    weatherCity: 'Москва',
    newYearTheme: true,
    videoCovers: false,
    autoDayNight: true,
    normalizeVolume: true
  }
  assert.deepEqual(sanitizeSettings(JSON.parse(JSON.stringify(saved))), saved)
})

test('equalizer gains are clamped and must cover every band', () => {
  const loud = sanitizeSettings({ eqGains: EQ_BANDS.map(() => 99) })
  assert.ok(loud.eqGains.every((gain) => gain === 12))

  assert.deepEqual(sanitizeSettings({ eqGains: [1, 2, 3] }).eqGains, DEFAULT_SETTINGS.eqGains)
  assert.deepEqual(
    sanitizeSettings({ eqGains: EQ_BANDS.map(() => 'x') }).eqGains,
    DEFAULT_SETTINGS.eqGains
  )
})

test('playback speed is kept in a sane range', () => {
  assert.equal(sanitizeSettings({ speed: 100 }).speed, 3)
  assert.equal(sanitizeSettings({ speed: 0 }).speed, 0.5)
  assert.equal(sanitizeSettings({ speed: NaN }).speed, 1)
})

test('every preset has one gain per band', () => {
  for (const preset of EQ_PRESETS) assert.equal(preset.gains.length, EQ_BANDS.length, preset.id)
})

test('fetching the next track ahead is on unless the user turned it off', () => {
  assert.equal(sanitizeSettings({}).prefetchNext, true)
  assert.equal(sanitizeSettings({ prefetchNext: false }).prefetchNext, false)
  assert.equal(sanitizeSettings({ prefetchNext: 'no' }).prefetchNext, true)
})

test('closing to the tray follows the choice, and without one it is on except on Linux', () => {
  assert.equal(closeToTrayOn(null, 'darwin'), true)
  assert.equal(closeToTrayOn(null, 'win32'), true)
  assert.equal(closeToTrayOn(null, 'linux'), false)
  assert.equal(closeToTrayOn(false, 'darwin'), false)
  assert.equal(closeToTrayOn(true, 'linux'), true)
  assert.equal(sanitizeSettings({ closeToTray: 'yes' }).closeToTray, null)
})

test('voice sensitivity is kept between 0 and 100 and strictness must be a known one', () => {
  assert.equal(sanitizeSettings({ voiceSensitivity: 250 }).voiceSensitivity, 100)
  assert.equal(sanitizeSettings({ voiceSensitivity: -3 }).voiceSensitivity, 0)
  assert.equal(sanitizeSettings({ voiceSensitivity: 'loud' }).voiceSensitivity, 50)
  assert.equal(
    sanitizeSettings({ voiceSpeakerStrictness: 'paranoid' }).voiceSpeakerStrictness,
    'normal'
  )
})

test('sidebar order and hidden items are deduplicated and keep player visible', () => {
  const out = sanitizeSettings({
    sidebarOrder: ['stats', 'bad', 'stats', 'search'],
    sidebarHidden: ['player', 'stats', 'bad', 'stats']
  })
  assert.deepEqual(out.sidebarOrder, ['stats', 'search', 'player', 'library'])
  assert.deepEqual(out.sidebarHidden, ['stats'])
})

test('videoCovers, autoDayNight and normalizeVolume fall back to defaults', () => {
  assert.equal(DEFAULT_SETTINGS.videoCovers, true)
  assert.equal(DEFAULT_SETTINGS.autoDayNight, false)
  assert.equal(DEFAULT_SETTINGS.normalizeVolume, false)

  const sanitized = sanitizeSettings({
    videoCovers: 'nope',
    autoDayNight: 1,
    normalizeVolume: 'yes'
  })
  assert.equal(sanitized.videoCovers, true)
  assert.equal(sanitized.autoDayNight, false)
  assert.equal(sanitized.normalizeVolume, false)
})
