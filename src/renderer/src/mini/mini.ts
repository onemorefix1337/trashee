import { installTauriMiniBridge, isTauri, rustAudio } from '../lib/tauri-bridge'
import { installWebviewGuard } from '../lib/webview-guard'
import { createBarsWebGL } from '../lib/webgl-vis'
import {
  MINI_LYRICS_HEIGHT,
  miniArtSize,
  type MiniCommand,
  type MiniLook,
  type MiniTrack,
  type NotchGeometry
} from '../../../shared/mini'
import { coverUrl, dominantColor } from '../lib/cover'
import './mini.css'

installTauriMiniBridge()
installWebviewGuard()

const IDLE_TITLE = 'Нет воспроизведения'
const SLIDE_OUT_MS = 160
const HIDE_ANIMATION_MS = 210
const ACCENT_BOOST = 1.9

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

const shell = $('shell')
const artWrap = $('art-wrap')
const artImg = $<HTMLImageElement>('art-img')
const artPlaceholder = $('art-ph')
const eq = $('eq-wrap')
const bars = [...document.querySelectorAll<HTMLElement>('.bar')]
const playButton = $('pbtn')
const likeButton = $('btn-like')
const expandButton = $('expand')
const miniVisCanvas = document.getElementById('mini-vis') as HTMLCanvasElement | null
const VIS_BARS = 40
const miniGlVis = miniVisCanvas ? createBarsWebGL(miniVisCanvas, VIS_BARS) : null
const miniLevels = new Float32Array(VIS_BARS)
let miniAccentRgb: [number, number, number] = [192, 132, 252]
let miniSpectrum: number[] | null = null
let miniVisRaf = 0
let miniIsPlaying = false

function resizeMiniVis(): void {
  if (!miniVisCanvas || !miniGlVis) return
  const ratio = Math.min(window.devicePixelRatio || 1, 2)
  const rect = miniVisCanvas.getBoundingClientRect()
  miniGlVis.resize(
    Math.max(1, Math.round(rect.width * ratio)),
    Math.max(1, Math.round(rect.height * ratio))
  )
}

function drawMiniVis(): void {
  miniVisRaf = 0
  if (!miniGlVis || document.hidden) return
  let peak = 0
  for (let i = 0; i < VIS_BARS; i++) {
    const srcIdx = miniSpectrum
      ? Math.min(miniSpectrum.length - 1, Math.floor((i / VIS_BARS) * miniSpectrum.length))
      : 0
    const target =
      miniIsPlaying && miniSpectrum && miniSpectrum.length > 0
        ? (miniSpectrum[srcIdx] ?? 0) / 255
        : 0
    miniLevels[i] = Math.max(target, miniLevels[i] * 0.88)
    peak = Math.max(peak, miniLevels[i])
  }
  miniGlVis.render(miniLevels, miniAccentRgb, 0)
  if (miniIsPlaying || peak > 0.01) {
    miniVisRaf = requestAnimationFrame(drawMiniVis)
  }
}

if (miniGlVis && miniVisCanvas) {
  new ResizeObserver(resizeMiniVis).observe(miniVisCanvas)
  resizeMiniVis()
  if (isTauri) {
    rustAudio.onSpectrum((bars) => {
      miniSpectrum = bars
      if (!miniVisRaf && !document.hidden) miniVisRaf = requestAnimationFrame(drawMiniVis)
    })
  }
}

/** Fades a line out, swaps its text, and slides it back in; nothing happens if the text is the same. */
function setText(element: HTMLElement, text: string): void {
  if (element.textContent === text) return
  element.classList.remove('slide-in', 'slide-out')
  void element.offsetWidth
  element.classList.add('slide-out')
  setTimeout(() => {
    element.textContent = text
    element.classList.remove('slide-out')
    element.classList.add('slide-in')
  }, SLIDE_OUT_MS)
}

/** The cover's color, brightened so it reads on the dark card. */
function setAccent(rgb: [number, number, number] | null): void {
  const style = document.documentElement.style
  if (!rgb) {
    style.removeProperty('--ac')
    miniAccentRgb = [192, 132, 252]
    return
  }
  const peak = Math.max(...rgb) || 1
  const gain = Math.min(255 / peak, ACCENT_BOOST)
  const [r, g, b] = rgb.map((channel) => Math.min(255, Math.round(channel * gain)))
  miniAccentRgb = [r, g, b]
  style.setProperty('--ac', `rgb(${r}, ${g}, ${b})`)
}

let activeBackground = 1
function setBackground(url: string | null): void {
  const incoming = $(activeBackground === 1 ? 'bg2' : 'bg1')
  const outgoing = $(activeBackground === 1 ? 'bg1' : 'bg2')
  incoming.style.backgroundImage = url ? `url("${url}")` : 'none'
  incoming.style.opacity = url ? '1' : '0'
  outgoing.style.opacity = '0'
  activeBackground = activeBackground === 1 ? 2 : 1
}

let shownCover: string | null | undefined
function showCover(coverUri: string | undefined): void {
  if (coverUri === shownCover) return
  shownCover = coverUri
  const url = coverUri ? coverUrl({ coverUri }, '200x200') : null

  if (!url) {
    artImg.style.opacity = '0'
    setTimeout(() => {
      if (shownCover === undefined) artPlaceholder.style.opacity = '1'
    }, 320)
    setBackground(null)
    setAccent(null)
    return
  }

  artImg.style.opacity = '0'
  artPlaceholder.style.opacity = '0'
  const probe = new Image()
  probe.onload = () => {
    if (shownCover !== coverUri) return // a newer track already replaced this one
    artImg.src = url
    artImg.style.transition = 'none'
    artImg.style.transform = 'scale(0.85)'
    void artImg.offsetWidth
    artImg.style.transition = 'opacity 0.3s ease, transform 0.35s cubic-bezier(0.34, 1.4, 0.64, 1)'
    artImg.style.opacity = '1'
    artImg.style.transform = 'scale(1)'
    setBackground(url)
    void dominantColor(url).then((rgb) => shownCover === coverUri && setAccent(rgb))
  }
  probe.src = url
}

/** Opacity, size and the open lyrics line, as the main process decided them. */
let lyricsOpen = false
function applyLook(look: MiniLook): void {
  const style = document.documentElement.style
  const shape = look.shape === 'notch' ? 'notch' : 'card'
  document.documentElement.dataset.shape = shape
  style.setProperty('--a', String(look.opacity))
  style.setProperty('--art', `${shape === 'notch' ? 62 : miniArtSize(look.height)}px`)
  style.setProperty('--band', `${MINI_LYRICS_HEIGHT}px`)
  lyricsOpen = look.lyrics
  shell.classList.toggle('lyrics-open', lyricsOpen)
  expandButton.setAttribute('aria-expanded', String(lyricsOpen))
  const label = lyricsOpen ? 'Скрыть строку текста' : 'Показать строку текста'
  expandButton.title = label
  expandButton.setAttribute('aria-label', label)
}

let lastPlaying: boolean | null = null
let lastLiked: boolean | null = null

function render(track: MiniTrack | null): void {
  setText($('track-name'), track?.title || IDLE_TITLE)
  setText($('artist-name'), track?.artist ?? '')
  setText($('lyric-line'), track?.line ?? '')

  const playing = track?.playing === true
  if (playing !== lastPlaying) {
    lastPlaying = playing
    miniIsPlaying = playing
    $('i-play').style.display = playing ? 'none' : ''
    $('i-pause').style.display = playing ? '' : 'none'
    artWrap.classList.toggle('playing', playing)
    if (miniGlVis && isTauri) {
      void rustAudio.setVisualizerActive(playing && !document.hidden)
      if (playing && !miniVisRaf) miniVisRaf = requestAnimationFrame(drawMiniVis)
    }
  }
  bars.forEach((bar) => bar.classList.toggle('p', !playing))
  eq.classList.toggle('on', playing && !!track?.coverUri)

  const liked = track?.liked === true
  if (liked !== lastLiked) {
    lastLiked = liked
    likeButton.classList.toggle('liked', liked)
  }
  showCover(track?.coverUri)
}

function send(command: MiniCommand): void {
  window.mini.command(command)
}

document.querySelectorAll<HTMLElement>('[data-cmd]').forEach((button) => {
  button.addEventListener('click', () => {
    const command = button.dataset.cmd as MiniCommand
    if (command === 'toggle') {
      playButton.classList.remove('pop')
      void playButton.offsetWidth
      playButton.classList.add('pop')
    }
    send(command)
  })
})
expandButton.addEventListener('click', () => window.mini.setLyrics(!lyricsOpen))
$('open').addEventListener('click', () => send('open'))
$('close').addEventListener('click', () => window.mini.close())

window.addEventListener(
  'dblclick',
  (event) => {
    event.preventDefault()
    event.stopPropagation()
  },
  true
)

function applyNotchGeom(geom: NotchGeometry): void {
  const root = document.documentElement
  root.dataset.hasNotch = geom.hasNotch ? 'true' : 'false'
  root.style.setProperty('--notch-w', `${Math.round(geom.width)}px`)
  root.style.setProperty('--notch-h', `${Math.round(geom.height)}px`)
}

let notchHoverTimer: number | null = null

function readMiniPrefs(): {
  hoverDelayMs: number
  showArt: boolean
  showSpectrum: boolean
  showLike: boolean
} {
  try {
    const raw = JSON.parse(localStorage.getItem('trashee.settings') || '{}') as Record<
      string,
      unknown
    >
    return {
      hoverDelayMs: typeof raw.notchHoverDelayMs === 'number' ? raw.notchHoverDelayMs : 120,
      showArt: raw.notchShowArt !== false,
      showSpectrum: raw.notchShowSpectrum !== false,
      showLike: raw.notchShowLike !== false
    }
  } catch {
    return { hoverDelayMs: 120, showArt: true, showSpectrum: true, showLike: true }
  }
}

function applyMiniPrefs(): void {
  const prefs = readMiniPrefs()
  artWrap.style.display = prefs.showArt ? '' : 'none'
  likeButton.style.display = prefs.showLike ? '' : 'none'
  if (miniVisCanvas) miniVisCanvas.style.display = prefs.showSpectrum ? '' : 'none'
}

window.addEventListener('storage', (e) => {
  if (e.key === 'trashee.settings') applyMiniPrefs()
})

function applyNotchHover(hovered: boolean): void {
  if (notchHoverTimer !== null) {
    window.clearTimeout(notchHoverTimer)
    notchHoverTimer = null
  }
  const delay = hovered ? readMiniPrefs().hoverDelayMs : 0
  if (delay > 0) {
    notchHoverTimer = window.setTimeout(() => {
      notchHoverTimer = null
      document.documentElement.dataset.hovered = 'true'
    }, delay)
  } else {
    document.documentElement.dataset.hovered = hovered ? 'true' : 'false'
  }
}

applyMiniPrefs()

window.mini.onLook(applyLook)
window.mini.onState(render)
window.mini.onNotchGeom?.(applyNotchGeom)
window.mini.onNotchHover?.(applyNotchHover)
window.mini.onShow(() => {
  shell.classList.remove('out')
  shell.style.animation = 'none'
  void shell.offsetWidth
  shell.style.animation = ''
  if (miniGlVis && isTauri && miniIsPlaying) {
    void rustAudio.setVisualizerActive(true)
    if (!miniVisRaf) miniVisRaf = requestAnimationFrame(drawMiniVis)
  }
})
window.mini.onHide(() => {
  if (miniGlVis && isTauri) void rustAudio.setVisualizerActive(false)
  shell.classList.add('out')
  setTimeout(() => window.mini.hidden(), HIDE_ANIMATION_MS)
})
document.addEventListener('visibilitychange', () => {
  if (!miniGlVis || !isTauri) return
  const active = miniIsPlaying && !document.hidden
  void rustAudio.setVisualizerActive(active)
  if (active && !miniVisRaf) miniVisRaf = requestAnimationFrame(drawMiniVis)
})

render(null)
