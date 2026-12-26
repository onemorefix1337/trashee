import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { DSP_PRESETS } from '../../../shared/dsp'
import { isTauri, rustHud } from '../lib/tauri-bridge'
import { playUiSound } from '../lib/ui-sounds'
import { updateDsp } from '../store/dsp'
import { usePins } from '../store/library'
import { navigate, openCollection, openSearch } from '../store/nav'
import { clearUpcoming, playTracks, startWave, toggle } from '../store/player'
import { updateSettings } from '../store/settings'
import { showToast } from '../store/toast'
import { HUD_REQUESTED_VIEW_KEY } from '../store/uiMode'

interface PaletteItem {
  id: string
  label: string
  group: string
  hint?: string
  run: () => void
}

export default function CommandPalette({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const [trackResults, setTrackResults] = useState<
    { id: string; title: string; subtitle: string; run: () => void }[]
  >([])
  const inputRef = useRef<HTMLInputElement>(null)
  const pins = usePins()

  useEffect(() => {
    if (!open) return
    const t = window.setTimeout(() => {
      setQuery('')
      setSelected(0)
      setTrackResults([])
      inputRef.current?.focus()
    }, 10)
    return () => window.clearTimeout(t)
  }, [open])

  useEffect(() => {
    if (!open) return
    const q = query.trim()
    if (q.length < 2) {
      queueMicrotask(() => setTrackResults([]))
      return
    }
    let stale = false
    const timer = window.setTimeout(() => {
      void window.api
        .search(q)
        .then((list) => {
          if (stale) return
          setTrackResults(
            list.slice(0, 6).map((tr, idx) => ({
              id: `tr-${tr.id}-${idx}`,
              title: tr.title,
              subtitle: tr.artists.map((a) => a.name).join(', '),
              run: () => {
                playTracks(list, idx)
                navigate({ page: 'player' })
              }
            }))
          )
        })
        .catch(() => {})
    }, 180)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [open, query])

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      { id: 'wave', group: 'Действия', label: 'Запустить Мою волну', run: () => void startWave() },
      { id: 'toggle', group: 'Действия', label: 'Пауза / Продолжить', run: () => toggle() },
      {
        id: 'clear-q',
        group: 'Действия',
        label: 'Очистить очередь',
        run: () => {
          clearUpcoming()
          showToast('Очередь очищена')
        }
      },
      {
        id: 'go-player',
        group: 'Навигация',
        label: 'Открыть плеер',
        run: () => navigate({ page: 'player' })
      },
      { id: 'go-search', group: 'Навигация', label: 'Поиск музыки', run: () => openSearch() },
      {
        id: 'go-library',
        group: 'Навигация',
        label: 'Коллекция и любимое',
        run: () => navigate({ page: 'library' })
      },
      {
        id: 'go-stats',
        group: 'Навигация',
        label: 'Мой звук (статистика)',
        run: () => navigate({ page: 'stats' })
      },
      {
        id: 'go-settings',
        group: 'Навигация',
        label: 'Настройки и аудио-рэк',
        run: () => navigate({ page: 'settings' })
      }
    ]
    if (isTauri) {
      base.push(
        {
          id: 'open-hud',
          group: 'Окна',
          label: 'Открыть Spatial HUD',
          run: () => void rustHud.openFromMain()
        },
        {
          id: 'open-ambient',
          group: 'Окна',
          label: 'Полноэкранный режим (Экран / Ambient)',
          run: () => {
            try {
              localStorage.setItem(HUD_REQUESTED_VIEW_KEY, 'ambient')
            } catch {
              /* ignore */
            }
            void rustHud.openFromMain()
          }
        }
      )
    }
    for (const p of DSP_PRESETS) {
      base.push({
        id: `dsp-${p.id}`,
        group: 'Звук (DSP)',
        label: `Профиль: ${p.label}`,
        run: () => {
          updateDsp({ enabled: true, ...p.patch })
          if (p.speed !== undefined) updateSettings({ speed: p.speed })
          showToast(`Аудио-профиль: ${p.label}`)
        }
      })
    }
    for (const pin of pins.slice(0, 12)) {
      if (!pin.ref) continue
      const targetRef = pin.ref
      base.push({
        id: `pin-${pin.key}`,
        group: 'Закреплённое',
        label: pin.title,
        hint: pin.subtitle,
        run: () => openCollection(targetRef)
      })
    }

    const q = query.trim().toLowerCase()
    const filtered = q
      ? base.filter((i) => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q))
      : base
    const tracksAsItems: PaletteItem[] = trackResults.map((tr) => ({
      id: tr.id,
      group: 'Треки',
      label: tr.title,
      hint: tr.subtitle,
      run: tr.run
    }))
    return [...tracksAsItems, ...filtered]
  }, [pins, query, trackResults])

  useEffect(() => {
    queueMicrotask(() => setSelected(0))
  }, [query])

  const execute = (item: PaletteItem | undefined): void => {
    if (!item) return
    playUiSound('tap')
    onClose()
    item.run()
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="cmdk-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
        >
          <motion.div
            className="cmdk-panel"
            initial={{ opacity: 0, y: -16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.97 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={inputRef}
              className="cmdk-input"
              placeholder="Команда, трек, плейлист или аудио-профиль…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  onClose()
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setSelected((i) => Math.min(items.length - 1, i + 1))
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setSelected((i) => Math.max(0, i - 1))
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  execute(items[selected])
                }
              }}
            />
            <div className="cmdk-list">
              {items.length === 0 ? (
                <div className="cmdk-empty">Ничего не найдено</div>
              ) : (
                items.map((item, i) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`cmdk-item${i === selected ? ' active' : ''}`}
                    onMouseEnter={() => setSelected(i)}
                    onClick={() => execute(item)}
                  >
                    <span className="cmdk-group">{item.group}</span>
                    <span className="cmdk-label">{item.label}</span>
                    {item.hint && <span className="cmdk-hint">{item.hint}</span>}
                  </button>
                ))
              )}
            </div>
            <div className="cmdk-foot">
              <span>↑↓ выбор</span>
              <span>Enter запустить</span>
              <span>Esc закрыть</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
