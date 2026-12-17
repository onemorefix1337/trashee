import './assets/main.css'
import { installTauriBridge } from './lib/tauri-bridge'
import { installWebviewGuard } from './lib/webview-guard'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import HudOverlay from './components/HudOverlay'

installTauriBridge()
installWebviewGuard()

// Lets CSS tell macOS (traffic lights on the left) from Windows and Linux.
document.documentElement.dataset.platform = window.api.platform

const isHudWindow =
  Boolean((window as unknown as { __TRASHEE_HUD__?: boolean }).__TRASHEE_HUD__) ||
  new URLSearchParams(window.location.search).get('hud') === '1'
if (isHudWindow) {
  document.documentElement.dataset.hud = 'true'
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isHudWindow ? <HudOverlay /> : <App />}</StrictMode>
)
