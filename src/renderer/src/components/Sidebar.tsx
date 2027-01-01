import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { AnimatePresence, LayoutGroup, motion, useAnimationControls } from 'motion/react'
import { refKey } from '../../../shared/collections'
import type { Account, Pin } from '../../../shared/types'
import { coverUrl } from '../lib/cover'
import { useRichBlur } from '../lib/motion'
import { isTauri } from '../lib/tauri-bridge'
import type { SidebarDock, SidebarNavId } from '../../../shared/settings'
import { usePins } from '../store/library'
import { navigate, openCollection, openSearch, useRoute, type Route } from '../store/nav'
import { toggleMini, useMiniVisible } from '../store/mini'
import { currentTrack, startWave, usePlayer } from '../store/player'
import { updateSettings, useSettings } from '../store/settings'
import AccountMenu from './AccountMenu'
import {
  ChevronIcon,
  GearIcon,
  LibraryIcon,
  MagnetDockIcon,
  MiniPlayerIcon,
  SearchIcon,
  SoundStatsIcon,
  WaveIcon
} from './Icons'
import Logo from './Logo'

const NAV_SPRING = { type: 'spring', stiffness: 420, damping: 34 } as const
const DOCK_SPRING = { type: 'spring', stiffness: 420, damping: 32, mass: 0.85 } as const
const DOCK_LABELS: Record<SidebarDock, string> = {
  left: 'Слева',
  right: 'Справа',
  top: 'Сверху',
  bottom: 'Снизу'
}
const DOCK_ENTRY: Record<SidebarDock, { x: number; y: number }> = {
  left: { x: -28, y: 0 },
  right: { x: 28, y: 0 },
  top: { x: 0, y: -24 },
  bottom: { x: 0, y: 24 }
}

interface SnapTarget {
  dock: SidebarDock
  detached: boolean
}

function resolveSnapTarget(
  rect: DOMRect,
  clientX: number,
  clientY: number,
  currentDock: SidebarDock
): SnapTarget {
  const x = Math.max(0, Math.min(rect.width, clientX - rect.left))
  const y = Math.max(0, Math.min(rect.height, clientY - rect.top))
  const nx = x / Math.max(1, rect.width)
  const ny = y / Math.max(1, rect.height)

  // Normalized distance to each edge (0 = on edge, 0.5 = center), with slight hysteresis
  // so grabbing the top grip of a side rail does not accidentally snap to the top edge.
  const candidates: { dock: SidebarDock; norm: number; dist: number }[] = [
    { dock: 'left', norm: nx, dist: x },
    { dock: 'right', norm: 1 - nx, dist: rect.width - x },
    { dock: 'top', norm: ny, dist: y },
    { dock: 'bottom', norm: 1 - ny, dist: rect.height - y }
  ]
  for (const c of candidates) {
    if (c.dock === currentDock) c.norm *= 0.85
  }
  candidates.sort((a, b) => a.norm - b.norm)
  const best = candidates[0]
  // Close to outer border (<= 92px) -> floating; pulled inward -> magnetically attached flush.
  const detached = best.dist <= 92
  return { dock: best.dock, detached }
}

interface NavItemProps {
  label: string
  active: boolean
  /** Lit without the page pill, for switches that are not pages. */
  on?: boolean
  collapsed: boolean
  pillId: string
  onClick: () => void
  draggable?: boolean
  dragOver?: boolean
  onDragStart?: () => void
  onDragOver?: () => void
  onDrop?: () => void
  onDragEnd?: () => void
  children: JSX.Element
}

function NavItem({
  label,
  active,
  on,
  collapsed,
  pillId,
  onClick,
  draggable,
  dragOver,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  children
}: NavItemProps): JSX.Element {
  return (
    <motion.button
      className={`nav-item${active ? ' active' : ''}${on ? ' on' : ''}${dragOver ? ' drag-over' : ''}`}
      data-label={label}
      onClick={onClick}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      draggable={draggable}
      onDragStart={
        draggable
          ? (event) => {
              const de = event as unknown as DragEvent
              de.dataTransfer?.setData('text/plain', pillId)
              onDragStart?.()
            }
          : undefined
      }
      onDragOver={
        draggable
          ? (event) => {
              event.preventDefault()
              onDragOver?.()
            }
          : undefined
      }
      onDrop={
        draggable
          ? (event) => {
              event.preventDefault()
              onDrop?.()
            }
          : undefined
      }
      onDragEnd={draggable ? onDragEnd : undefined}
      whileTap={{ scale: 0.96 }}
    >
      {active && <motion.span layoutId={pillId} className="nav-pill" transition={NAV_SPRING} />}
      <span className="nav-icon">{children}</span>
      <AnimatePresence initial={false}>
        {!collapsed && (
          <motion.span
            className="nav-label"
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -6 }}
            transition={{ duration: 0.16 }}
          >
            {label}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  )
}

function PinItem({
  pin,
  index,
  active,
  collapsed
}: {
  pin: Pin
  index: number
  active: boolean
  collapsed: boolean
}): JSX.Element {
  const cover = pin.coverUri ? coverUrl({ coverUri: pin.coverUri }, '100x100') : null
  // A pinned wave can only be started when the server told us its seed.
  const playable = pin.type !== 'wave' || pin.seed !== undefined

  const open = (): void => {
    if (pin.type === 'wave') {
      if (!pin.seed) return
      navigate({ page: 'player' })
      void startWave(pin.seed)
    } else if (pin.ref) {
      openCollection(pin.ref)
    }
  }

  return (
    <motion.button
      className={`pin${active ? ' active' : ''}${pin.type === 'artist' ? ' round' : ''}`}
      title={`${pin.title} · ${pin.subtitle}`}
      onClick={open}
      disabled={!playable}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.2, delay: Math.min(index, 8) * 0.025 }}
      whileTap={{ scale: 0.96 }}
    >
      <span className={`pin-cover${pin.type === 'wave' ? ' wave' : ''}`}>
        {cover ? <img src={cover} alt="" loading="lazy" /> : pin.type === 'wave' ? null : <span />}
      </span>
      {!collapsed && (
        <span className="pin-text">
          <span className="title">{pin.title}</span>
          <span className="artist">{pin.subtitle}</span>
        </span>
      )}
    </motion.button>
  )
}

function isPageRoute(route: Route, page: Route['page']): boolean {
  return route.page === page
}

export default function Sidebar({
  account,
  onLogout,
  vibrancyEnabled = true
}: {
  account: Account
  onLogout: () => void
  vibrancyEnabled?: boolean
}): JSX.Element {
  const route = useRoute()
  const pins = usePins()
  const collapsed = useSettings((s) => s.sidebarCollapsed)
  const dock = useSettings((s) => s.sidebarDock)
  const detached = useSettings((s) => s.sidebarDetached)
  const sidebarOrder = useSettings((s) => s.sidebarOrder)
  const sidebarHidden = useSettings((s) => s.sidebarHidden)
  const richBlur = useRichBlur()
  const playing = usePlayer((s) => currentTrack(s) !== undefined)
  const miniVisible = useMiniVisible()
  const openKey = route.page === 'collection' ? refKey(route.ref) : null
  const isHorizontal = dock === 'top' || dock === 'bottom'
  const effectiveCollapsed = collapsed && !isHorizontal
  const [navDragFrom, setNavDragFrom] = useState<SidebarNavId | null>(null)
  const [navDragOver, setNavDragOver] = useState<SidebarNavId | null>(null)
  const visibleNavIds = useMemo(
    () => sidebarOrder.filter((id) => !sidebarHidden.includes(id)),
    [sidebarOrder, sidebarHidden]
  )
  const reorderNav = (from: SidebarNavId, to: SidebarNavId): void => {
    if (from === to) return
    const next = [...sidebarOrder]
    const fromIdx = next.indexOf(from)
    const toIdx = next.indexOf(to)
    if (fromIdx < 0 || toIdx < 0) return
    next.splice(fromIdx, 1)
    next.splice(toIdx, 0, from)
    updateSettings({ sidebarOrder: next })
  }

  const sidebarRef = useRef<HTMLElement>(null)
  const dragOriginRef = useRef<{ x: number; y: number; active: boolean } | null>(null)
  const snapTargetRef = useRef<SnapTarget | null>(null)
  const prevDockRef = useRef(dock)
  const prevDetachedRef = useRef(detached)
  const controls = useAnimationControls()
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null)
  const [snapTarget, setSnapTarget] = useState<SnapTarget | null>(null)

  useEffect(() => {
    const dockChanged = prevDockRef.current !== dock
    const detachedChanged = prevDetachedRef.current !== detached
    prevDockRef.current = dock
    prevDetachedRef.current = detached
    if (dockChanged) {
      const from = DOCK_ENTRY[dock]
      controls.set({ opacity: 0.35, x: from.x, y: from.y, scale: 0.985 })
      void controls.start({ opacity: 1, x: 0, y: 0, scale: 1, transition: DOCK_SPRING })
    } else if (detachedChanged) {
      controls.set({ scale: 0.982 })
      void controls.start({ scale: 1, x: 0, y: 0, opacity: 1, transition: DOCK_SPRING })
    }
  }, [dock, detached, controls])

  const handleGripPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    controls.stop()
    dragOriginRef.current = { x: e.clientX, y: e.clientY, active: false }
  }

  const handleGripPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const origin = dragOriginRef.current
    if (!origin) return
    const dx = e.clientX - origin.x
    const dy = e.clientY - origin.y
    if (!origin.active) {
      if (Math.hypot(dx, dy) < 5) return
      origin.active = true
    }
    setDragOffset({ x: dx, y: dy })
    const appRect = sidebarRef.current?.closest('.app')?.getBoundingClientRect()
    if (appRect) {
      // Wait for a small travel distance before switching away from the current edge.
      const moved = Math.hypot(dx, dy)
      const next =
        moved < 32 ? { dock, detached } : resolveSnapTarget(appRect, e.clientX, e.clientY, dock)
      snapTargetRef.current = next
      setSnapTarget(next)
    }
  }

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>, commit: boolean): void => {
    const origin = dragOriginRef.current
    const target = snapTargetRef.current
    dragOriginRef.current = null
    snapTargetRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (origin?.active && commit && target) {
      if (target.dock === dock && target.detached === detached) {
        void controls.start({ x: 0, y: 0, scale: 1, opacity: 1, transition: DOCK_SPRING })
      } else {
        updateSettings({ sidebarDock: target.dock, sidebarDetached: target.detached })
      }
    } else if (origin?.active) {
      void controls.start({ x: 0, y: 0, scale: 1, opacity: 1, transition: DOCK_SPRING })
    }
    setDragOffset(null)
    setSnapTarget(null)
  }

  const isDragging = dragOffset !== null

  useEffect(() => {
    const plat = window.api.platform
    const nativeVibrancy = plat === 'darwin' || (plat === 'win32' && richBlur)
    if (!isTauri || !nativeVibrancy) {
      if (isTauri && plat === 'win32') {
        void import('@tauri-apps/api/core')
          .then(({ invoke }) =>
            invoke('set_sidebar_vibrancy', {
              x: 0,
              y: 0,
              width: 0,
              height: 0,
              radius: 18,
              visible: false
            })
          )
          .catch(() => {})
      }
      return
    }
    let rafId = 0
    let disposed = false
    let unlistenMove: (() => void) | null = null
    const send = (payload: {
      x: number
      y: number
      width: number
      height: number
      radius: number
      visible: boolean
    }): void => {
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('set_sidebar_vibrancy', payload))
        .catch(() => {})
    }
    const getLayoutRect = (el: HTMLElement): { x: number; y: number; w: number; h: number } => {
      // Walk offsetParents so parent CSS transforms (scale/translate during open/restore)
      // never distort the native vibrancy rect into a shifted intermediate box.
      let x = 0
      let y = 0
      let cur: HTMLElement | null = el
      while (cur) {
        x += cur.offsetLeft
        y += cur.offsetTop
        cur = cur.offsetParent as HTMLElement | null
      }
      return { x, y, w: el.offsetWidth, h: el.offsetHeight }
    }
    const sync = (): void => {
      if (disposed) return
      const el = sidebarRef.current
      if (!el || !detached || isDragging || !vibrancyEnabled) {
        send({ x: 0, y: 0, width: 0, height: 0, radius: 18, visible: false })
        return
      }
      const { x, y, w, h } = getLayoutRect(el)
      send({ x, y, width: w, height: h, radius: 18, visible: true })
    }
    if (!vibrancyEnabled || !detached || isDragging) {
      send({ x: 0, y: 0, width: 0, height: 0, radius: 18, visible: false })
      return
    }
    const schedule = (): void => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(sync)
    }
    const t0 = window.setTimeout(schedule, 360)
    const t1 = window.setTimeout(schedule, 620)
    const ro = new ResizeObserver(schedule)
    if (sidebarRef.current) ro.observe(sidebarRef.current)
    window.addEventListener('resize', schedule)
    if (plat === 'win32') {
      void import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) => getCurrentWindow().onMoved(schedule))
        .then((fn) => {
          if (disposed) fn()
          else unlistenMove = fn
        })
        .catch(() => {})
    }
    return () => {
      disposed = true
      if (rafId) cancelAnimationFrame(rafId)
      window.clearTimeout(t0)
      window.clearTimeout(t1)
      ro.disconnect()
      window.removeEventListener('resize', schedule)
      unlistenMove?.()
    }
  }, [dock, detached, effectiveCollapsed, isDragging, vibrancyEnabled, richBlur])

  useEffect(() => {
    if (!isTauri || (window.api.platform !== 'darwin' && window.api.platform !== 'win32')) return
    return () => {
      void import('@tauri-apps/api/core')
        .then(({ invoke }) =>
          invoke('set_sidebar_vibrancy', {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            radius: 18,
            visible: false
          })
        )
        .catch(() => {})
    }
  }, [])

  const pillId = `nav-pill-${dock}`

  return (
    <>
      <AnimatePresence>
        {isDragging && snapTarget && (
          <motion.div
            key="dock-preview"
            className={`dock-preview dock-${snapTarget.dock}${snapTarget.detached ? ' detached' : ' attached'}`}
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
          >
            <span className="dock-preview-badge">
              {DOCK_LABELS[snapTarget.dock]} · {snapTarget.detached ? 'парит' : 'вплотную'}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      <LayoutGroup id={`sidebar-${dock}`}>
        <motion.aside
          key={dock}
          ref={sidebarRef}
          animate={
            dragOffset
              ? { x: dragOffset.x * 0.28, y: dragOffset.y * 0.28, scale: 0.985, opacity: 1 }
              : controls
          }
          transition={dragOffset ? { duration: 0 } : DOCK_SPRING}
          className={`sidebar dock-${dock}${detached ? ' is-detached' : ' is-attached'}${effectiveCollapsed ? ' collapsed' : ''}${isHorizontal ? ' horizontal' : ''}${isDragging ? ' dragging' : ''}`}
        >
          <div
            className="sidebar-grip"
            title="Перетащи к любому краю (двойной клик — примагнитить / открепить)"
            aria-label="Переместить панель навигации"
            onPointerDown={handleGripPointerDown}
            onPointerMove={handleGripPointerMove}
            onPointerUp={(e) => finishDrag(e, true)}
            onPointerCancel={(e) => finishDrag(e, false)}
            onDoubleClick={() => updateSettings({ sidebarDetached: !detached })}
          >
            <span className="sidebar-grip-bar" />
          </div>

          <div className="brand">
            <Logo size={26} />
            <AnimatePresence initial={false}>
              {!effectiveCollapsed && !isHorizontal && (
                <motion.span
                  className="brand-name"
                  initial={{ opacity: 0, x: -8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -8 }}
                  transition={{ duration: 0.18 }}
                >
                  trashee
                </motion.span>
              )}
            </AnimatePresence>
          </div>

          <nav className="nav">
            {visibleNavIds.map((id) => {
              const cfg =
                id === 'player'
                  ? {
                      label: playing ? 'Сейчас играет' : 'Моя волна',
                      active: isPageRoute(route, 'player'),
                      onClick: () => navigate({ page: 'player' }),
                      icon: <WaveIcon size={22} />
                    }
                  : id === 'search'
                    ? {
                        label: 'Поиск',
                        active: isPageRoute(route, 'search'),
                        onClick: openSearch,
                        icon: <SearchIcon size={22} />
                      }
                    : id === 'library'
                      ? {
                          label: 'Коллекция',
                          active: isPageRoute(route, 'library'),
                          onClick: () => navigate({ page: 'library' }),
                          icon: <LibraryIcon size={22} />
                        }
                      : {
                          label: 'Мой звук',
                          active: isPageRoute(route, 'stats'),
                          onClick: () => navigate({ page: 'stats' }),
                          icon: <SoundStatsIcon size={22} />
                        }
              return (
                <NavItem
                  key={id}
                  pillId={pillId}
                  label={cfg.label}
                  active={cfg.active}
                  collapsed={effectiveCollapsed || isHorizontal}
                  onClick={cfg.onClick}
                  draggable
                  dragOver={navDragOver === id && navDragFrom !== null && navDragFrom !== id}
                  onDragStart={() => {
                    setNavDragFrom(id)
                    setNavDragOver(id)
                  }}
                  onDragOver={() => setNavDragOver(id)}
                  onDrop={() => {
                    if (navDragFrom) reorderNav(navDragFrom, id)
                    setNavDragFrom(null)
                    setNavDragOver(null)
                  }}
                  onDragEnd={() => {
                    setNavDragFrom(null)
                    setNavDragOver(null)
                  }}
                >
                  {cfg.icon}
                </NavItem>
              )
            })}
          </nav>

          <div className="pins">
            <AnimatePresence initial={false}>
              {pins.length > 0 && !effectiveCollapsed && !isHorizontal && (
                <motion.div
                  key="label"
                  className="pins-label"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                >
                  Закреплённое
                </motion.div>
              )}
            </AnimatePresence>
            <AnimatePresence initial>
              {pins.map((pin, index) => (
                <PinItem
                  key={pin.key}
                  pin={pin}
                  index={index}
                  active={openKey === pin.key}
                  collapsed={effectiveCollapsed || isHorizontal}
                />
              ))}
            </AnimatePresence>
          </div>

          <div className="side-bottom">
            <NavItem
              pillId={pillId}
              label={miniVisible ? 'Скрыть мини-плеер' : 'Мини-плеер'}
              active={false}
              on={miniVisible}
              collapsed={effectiveCollapsed || isHorizontal}
              onClick={toggleMini}
            >
              <MiniPlayerIcon size={22} />
            </NavItem>
            <NavItem
              pillId={pillId}
              label="Настройки"
              active={isPageRoute(route, 'settings')}
              collapsed={effectiveCollapsed || isHorizontal}
              onClick={() => navigate({ page: 'settings' })}
            >
              <GearIcon size={22} />
            </NavItem>
            <AccountMenu
              account={account}
              collapsed={effectiveCollapsed || isHorizontal}
              onLogout={onLogout}
            />
            <div className="side-utility-row">
              <motion.button
                className="collapse-btn dock-toggle-btn"
                onClick={() => updateSettings({ sidebarDetached: !detached })}
                aria-label={detached ? 'Примагнитить панель к окну' : 'Открепить панель'}
                title={detached ? 'Примагнитить к окну' : 'Открепить (парящая панель)'}
                whileHover={{ scale: 1.1 }}
                whileTap={{ scale: 0.88 }}
              >
                <MagnetDockIcon size={17} detached={detached} />
              </motion.button>
              {!isHorizontal && (
                <motion.button
                  className="collapse-btn"
                  onClick={() => updateSettings({ sidebarCollapsed: !collapsed })}
                  aria-label={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
                  title={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.88 }}
                >
                  <ChevronIcon size={18} flip={dock === 'right' ? !collapsed : collapsed} />
                </motion.button>
              )}
            </div>
          </div>
        </motion.aside>
      </LayoutGroup>
    </>
  )
}
