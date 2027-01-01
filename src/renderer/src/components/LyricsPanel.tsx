import { Suspense, lazy, useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { motion } from 'motion/react'
import { LYRIC_LEAD_SECONDS, activeLine, karaokeWords } from '../../../shared/lrc'
import type { Lyrics, Track } from '../../../shared/types'
import { cachedLyrics, loadLyrics, subscribeLyrics } from '../lib/lyrics'
import { isTauri } from '../lib/tauri-bridge'
import { seek, usePlayer } from '../store/player'
import { getSettings, updateSettings, useSettings } from '../store/settings'
import {
  cancelWhisperTranscription,
  getWhisperStatus,
  transcribeWithWhisper,
  useWhisper
} from '../store/whisper'
const QuoteCardDialog = lazy(() => import('./QuoteCardDialog'))

const USER_SCROLL_PAUSE_MS = 3500

interface Load {
  id: string
  lyrics: Lyrics | null
  failed: boolean
}

const opacityFor = (distance: number): number =>
  distance === 0 ? 1 : distance === 1 ? 0.6 : distance === 2 ? 0.42 : 0.3

function KaraokeText({
  line,
  nextTime,
  offsetSec
}: {
  line: { time: number; text: string; words?: { time: number; end: number; text: string }[] }
  nextTime?: number
  offsetSec: number
}): JSX.Element {
  const position = usePlayer((s) => s.position + LYRIC_LEAD_SECONDS + offsetSec)
  const words = karaokeWords(line, nextTime, position)
  if (words.length === 0) return <>♪</>
  return (
    <span className="karaoke-line">
      {words.map((word, idx) => {
        const pct = Math.round(word.progress * 100)
        const state = word.progress >= 1 ? 'done' : word.progress > 0 ? 'now' : 'wait'
        return (
          <span
            key={idx}
            className={`karaoke-word ${state}`}
            style={{ '--kp': `${pct}%` } as CSSProperties}
          >
            {word.text}
            {idx < words.length - 1 ? ' ' : ''}
          </span>
        )
      })}
    </span>
  )
}

/** Lyrics of the current track: synced lines follow the song and can be clicked to seek, plain text just scrolls. */
export default function LyricsPanel({ track }: { track: Track }): JSX.Element {
  const [load, setLoad] = useState<Load | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [lyricsTick, setLyricsTick] = useState(0)
  const [copiedText, setCopiedText] = useState(false)
  const [quoteOpen, setQuoteOpen] = useState(false)
  const autoTriedRef = useRef<string>('')
  const whisperAuto = useSettings((s) => s.whisperAuto)
  const whisperTier = useSettings((s) => s.whisperTier)
  const lyricsSize = useSettings((s) => s.lyricsSize)
  const lyricsAlign = useSettings((s) => s.lyricsAlign)
  const lyricsStyle = useSettings((s) => s.lyricsStyle)
  const offsetSec = useSettings((s) => s.lyricsOffsets[track.id] ?? 0)
  const shiftOffset = (delta: number): void => {
    const nextVal = Math.max(-10, Math.min(10, Math.round((offsetSec + delta) * 10) / 10))
    const nextMap = { ...getSettings().lyricsOffsets }
    if (Math.abs(nextVal) < 0.001) delete nextMap[track.id]
    else nextMap[track.id] = nextVal
    updateSettings({ lyricsOffsets: nextMap })
  }
  const whisperProgress = useWhisper((s) =>
    s.progress && s.progress.trackId === track.id ? s.progress : null
  )
  const box = useRef<HTMLDivElement>(null)
  const lineRefs = useRef<(HTMLElement | null)[]>([])
  const pausedUntil = useRef(0)

  useEffect(() => {
    return subscribeLyrics((id) => {
      if (id === track.id || id === '*') setLyricsTick((n) => n + 1)
    })
  }, [track.id])

  useEffect(() => {
    if (cachedLyrics(track.id)) return
    let stale = false
    loadLyrics(track)
      .then((lyrics) => !stale && setLoad({ id: track.id, lyrics, failed: false }))
      .catch(() => !stale && setLoad({ id: track.id, lyrics: null, failed: true }))
    return () => {
      stale = true
    }
  }, [track, attempt])

  const own = load?.id === track.id ? load : null
  // lyricsTick forces re-read when Whisper streams new lines into the shared cache
  void lyricsTick
  const lyrics = cachedLyrics(track.id) ?? own?.lyrics ?? null
  const failed = own?.failed === true && !lyrics
  const lines = lyrics?.synced ?? null
  const active = usePlayer((s) =>
    lines ? activeLine(lines, s.position + LYRIC_LEAD_SECONDS + offsetSec) : -1
  )
  const transcribing =
    whisperProgress?.status === 'starting' || whisperProgress?.status === 'running'

  useEffect(() => {
    if (!isTauri || !whisperAuto || !lyrics || lines || lyrics.instrumental || transcribing) return
    if (autoTriedRef.current === track.id) return
    const st = getWhisperStatus()
    const ready =
      st?.cliAvailable && st.models.some((m) => m.id === whisperTier && m.status === 'ready')
    if (!ready) return
    autoTriedRef.current = track.id
    void transcribeWithWhisper(track, false)
  }, [track, lyrics, lines, whisperAuto, whisperTier, transcribing])

  const scrollRaf = useRef(0)

  useEffect(() => {
    if (scrollRaf.current) {
      cancelAnimationFrame(scrollRaf.current)
      scrollRaf.current = 0
    }
    if (box.current) box.current.scrollTop = 0
    pausedUntil.current = 0
  }, [track.id])

  useEffect(() => {
    const container = box.current
    const line = lineRefs.current[active]
    if (!container || !line || active < 0 || Date.now() < pausedUntil.current) return

    if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current)
    const targetTop = Math.max(
      0,
      line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2
    )
    const startTop = container.scrollTop
    const delta = targetTop - startTop
    if (Math.abs(delta) < 1) return

    const durationMs = 460
    const startMs = performance.now()
    const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3)

    const step = (now: number): void => {
      const p = Math.min(1, (now - startMs) / durationMs)
      container.scrollTop = startTop + delta * easeOutCubic(p)
      if (p < 1) {
        scrollRaf.current = requestAnimationFrame(step)
      } else {
        scrollRaf.current = 0
      }
    }
    scrollRaf.current = requestAnimationFrame(step)

    return () => {
      if (scrollRaf.current) {
        cancelAnimationFrame(scrollRaf.current)
        scrollRaf.current = 0
      }
    }
  }, [active])

  const pauseFollowing = (): void => {
    pausedUntil.current = Date.now() + USER_SCROLL_PAUSE_MS
    if (scrollRaf.current) {
      cancelAnimationFrame(scrollRaf.current)
      scrollRaf.current = 0
    }
  }

  let body: JSX.Element
  if (failed) {
    body = (
      <div className="lyrics-note">
        <p className="muted">Не удалось загрузить текст</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            className="chip"
            onClick={() => {
              setLoad(null)
              setAttempt((n) => n + 1)
            }}
          >
            Повторить
          </button>
          {isTauri && (
            <button
              className="chip accent"
              type="button"
              disabled={transcribing}
              onClick={() => void transcribeWithWhisper(track, true)}
            >
              Распознать (Whisper)
            </button>
          )}
        </div>
      </div>
    )
  } else if (!lyrics && !transcribing) {
    body = (
      <div className="lyrics-loading" aria-hidden="true">
        {[62, 80, 48, 70, 56].map((width, i) => (
          <div key={i} className="bar shimmer" style={{ width: `${width}%` }} />
        ))}
      </div>
    )
  } else if (lines && lines.length > 0) {
    body = (
      <>
        {lines.map((line, i) => {
          const isCur = i === active
          const distance = active < 0 ? 1 : Math.abs(i - active)
          const targetOpacity =
            active < 0 ? 0.45 : isCur ? 1 : i === active + 1 ? 0.64 : opacityFor(distance)
          return (
            <motion.p
              key={`${i}-${line.time}`}
              ref={(element) => {
                lineRefs.current[i] = element
              }}
              className={`lyric-line${isCur ? ' active' : ''}${i < active ? ' past' : ''}${line.text ? '' : ' gap'}`}
              animate={{
                opacity: targetOpacity,
                scale: isCur ? 1.045 : 1,
                x: isCur && lyricsAlign === 'left' ? 6 : 0
              }}
              transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
              onClick={() => seek(Math.max(0, line.time - offsetSec))}
            >
              {isCur && line.text && lyricsStyle === 'karaoke' ? (
                <KaraokeText line={line} nextTime={lines[i + 1]?.time} offsetSec={offsetSec} />
              ) : (
                line.text || '♪'
              )}
            </motion.p>
          )
        })}
      </>
    )
  } else if (lyrics?.text) {
    body = <p className="lyrics-plain">{lyrics.text}</p>
  } else if (transcribing) {
    body = (
      <div className="lyrics-note">
        <p className="muted">
          Распознаю текст локально…{whisperProgress?.percent ? ` ${whisperProgress.percent}%` : ''}
        </p>
        <button className="chip" type="button" onClick={cancelWhisperTranscription}>
          Отменить
        </button>
      </div>
    )
  } else {
    body = (
      <div className="lyrics-note">
        <p className="muted">
          {lyrics?.instrumental ? 'Инструментальный трек, слов нет' : 'Для этого трека текста нет'}
        </p>
        {isTauri && !lyrics?.instrumental && (
          <button
            className="chip accent"
            type="button"
            onClick={() => void transcribeWithWhisper(track, true)}
          >
            Распознать (Whisper)
          </button>
        )}
      </div>
    )
  }
  const hasText = lyrics !== null && ((lines !== null && lines.length > 0) || !!lyrics.text)

  const copyLyrics = (): void => {
    const raw = lines
      ? lines
          .map((line) => line.text.trim())
          .filter(Boolean)
          .join('\n')
      : (lyrics?.text ?? '').trim()
    if (!raw) return
    void window.api.copy(raw).then(() => {
      setCopiedText(true)
      window.setTimeout(() => setCopiedText(false), 1800)
    })
  }

  const quoteLines = lines
    ? lines.map((l) => l.text.trim()).filter(Boolean)
    : (lyrics?.text ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)

  return (
    <div
      ref={box}
      className={`lyrics${lines ? ' synced' : ''} size-${lyricsSize} align-${lyricsAlign} style-${lyricsStyle}`}
      onWheel={pauseFollowing}
      onTouchMove={pauseFollowing}
    >
      {transcribing && hasText && (
        <div
          className="lyrics-note"
          style={{ padding: '8px 0 12px', flexDirection: 'row', gap: 10 }}
        >
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            Whisper распознаёт дальше…
            {whisperProgress?.percent ? ` ${whisperProgress.percent}%` : ''}
          </p>
          <button className="chip" type="button" onClick={cancelWhisperTranscription}>
            Стоп
          </button>
        </div>
      )}
      {body}
      {hasText && (
        <div className="lyrics-foot">
          {lyrics?.source && (
            <p className="lyrics-source">
              Источник:{' '}
              {lyrics.source.url ? (
                <a href={lyrics.source.url} target="_blank" rel="noreferrer">
                  {lyrics.source.name}
                </a>
              ) : (
                lyrics.source.name
              )}
              {lines ? ' · с синхронизацией' : ' · без синхронизации'}
            </p>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {lines && (
              <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <button
                  className="chip"
                  type="button"
                  title="Сдвинуть текст раньше"
                  onClick={() => shiftOffset(-0.1)}
                >
                  −0.1с
                </button>
                <span className="muted" style={{ fontSize: 12, minWidth: 38, textAlign: 'center' }}>
                  {offsetSec > 0 ? `+${offsetSec.toFixed(1)}` : offsetSec.toFixed(1)}с
                </span>
                <button
                  className="chip"
                  type="button"
                  title="Сдвинуть текст позже"
                  onClick={() => shiftOffset(0.1)}
                >
                  +0.1с
                </button>
              </div>
            )}
            {isTauri && !transcribing && (
              <button
                className="chip"
                type="button"
                onClick={() => void transcribeWithWhisper(track, true)}
              >
                Пересчитать (Whisper)
              </button>
            )}
            <button className="chip" type="button" onClick={() => setQuoteOpen(true)}>
              Карточка
            </button>
            <button className="chip" type="button" onClick={copyLyrics}>
              {copiedText ? 'Скопировано' : 'Скопировать текст'}
            </button>
          </div>
        </div>
      )}
      {quoteOpen && (
        <Suspense fallback={null}>
          <QuoteCardDialog
            open={quoteOpen}
            track={track}
            lines={quoteLines}
            onClose={() => setQuoteOpen(false)}
          />
        </Suspense>
      )}
    </div>
  )
}
