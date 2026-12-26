type Editable = HTMLInputElement | HTMLTextAreaElement

const isEditable = (target: EventTarget | null): target is Editable => {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return false
  if (target.disabled || target.readOnly) return false
  return (
    target instanceof HTMLTextAreaElement ||
    !/^(range|checkbox|radio|file|button|submit)$/.test(target.type)
  )
}

let activeMenu: HTMLElement | null = null

function closeMenu(): void {
  if (!activeMenu) return
  activeMenu.remove()
  activeMenu = null
}

function showInputMenu(input: Editable, x: number, y: number): void {
  closeMenu()
  const menu = document.createElement('div')
  menu.className = 'wv-menu'
  menu.setAttribute('role', 'menu')

  const start = input.selectionStart ?? 0
  const end = input.selectionEnd ?? 0
  const hasSelection = end > start

  const addItem = (label: string, enabled: boolean, run: () => void | Promise<void>): void => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'wv-menu-item'
    btn.disabled = !enabled
    btn.textContent = label
    btn.addEventListener('mousedown', (ev) => ev.preventDefault())
    btn.addEventListener('click', () => {
      closeMenu()
      input.focus()
      void run()
    })
    menu.appendChild(btn)
  }

  addItem('Вырезать', hasSelection, async () => {
    const selected = input.value.slice(start, end)
    await writeClipboard(selected)
    replaceRange(input, start, end, '')
  })

  addItem('Копировать', hasSelection, async () => {
    await writeClipboard(input.value.slice(start, end))
  })

  addItem('Вставить', true, async () => {
    try {
      const clip = await navigator.clipboard.readText()
      if (clip) replaceRange(input, start, end, clip)
    } catch {
      document.execCommand('paste')
    }
  })

  addItem('Выделить всё', input.value.length > 0, () => {
    input.select()
  })

  document.body.appendChild(menu)
  const rect = menu.getBoundingClientRect()
  const left = Math.min(x, Math.max(8, window.innerWidth - rect.width - 8))
  const top = Math.min(y, Math.max(8, window.innerHeight - rect.height - 8))
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
  activeMenu = menu
}

async function writeClipboard(text: string): Promise<void> {
  if (!text) return
  if (window.api?.copy) {
    await window.api.copy(text).catch(() => {})
    return
  }
  await navigator.clipboard.writeText(text).catch(() => {})
}

function replaceRange(input: Editable, start: number, end: number, text: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  const next = input.value.slice(0, start) + text + input.value.slice(end)
  if (setter) setter.call(input, next)
  else input.value = next
  const caret = start + text.length
  input.setSelectionRange(caret, caret)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

let installed = false

/** Suppresses browser-like Edge/WebKit menus, image drags, zoom shortcuts, and devtools keys. */
export function installWebviewGuard(): void {
  if (installed) return
  installed = true

  window.addEventListener(
    'contextmenu',
    (event) => {
      if (event.defaultPrevented) {
        closeMenu()
        return
      }
      event.preventDefault()
      if (isEditable(event.target)) {
        showInputMenu(event.target, event.clientX, event.clientY)
      } else {
        closeMenu()
      }
    },
    false
  )

  window.addEventListener('pointerdown', (event) => {
    if (activeMenu && !(event.target instanceof Node && activeMenu.contains(event.target))) {
      closeMenu()
    }
  })

  window.addEventListener('blur', closeMenu)

  window.addEventListener(
    'dragstart',
    (event) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('[data-draggable="true"]')) return
      event.preventDefault()
    },
    true
  )

  window.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey || event.metaKey) event.preventDefault()
    },
    { passive: false }
  )

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') closeMenu()

      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()

      if (
        event.key === 'F3' ||
        event.key === 'F5' ||
        event.key === 'F7' ||
        event.key === 'F12' ||
        (mod && ['r', 'p', 's', 'u', 'g', 'h', 'j', '=', '+', '-', '0'].includes(key)) ||
        (event.ctrlKey && event.shiftKey && ['i', 'j', 'c', 'r'].includes(key)) ||
        (event.metaKey && event.altKey && ['i', 'j', 'c', 'u'].includes(key))
      ) {
        event.preventDefault()
      }
    },
    true
  )
}
