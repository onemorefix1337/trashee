/* eslint-disable react-refresh/only-export-components */
import './assets/main.css'
import './assets/roadmap.css'
import { installTauriBridge } from './lib/tauri-bridge'
import { installWebviewGuard } from './lib/webview-guard'

import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'

const App = lazy(() => import('./App'))
const HudOverlay = lazy(() => import('./components/HudOverlay'))
const UpdateOverlay = lazy(() => import('./components/UpdateOverlay'))

installTauriBridge()
installWebviewGuard()

// Lets CSS tell macOS (traffic lights on the left) from Windows and Linux.
document.documentElement.dataset.platform = window.api.platform

const params = new URLSearchParams(window.location.search)
const isUpdateOverlay =
  Boolean(
    (window as unknown as { __TRASHEE_UPDATE_OVERLAY__?: boolean }).__TRASHEE_UPDATE_OVERLAY__
  ) || params.get('update') === '1'
const isHudWindow =
  Boolean((window as unknown as { __TRASHEE_HUD__?: boolean }).__TRASHEE_HUD__) ||
  params.get('hud') === '1'

if (isUpdateOverlay) {
  document.documentElement.dataset.updateOverlay = 'true'
} else if (isHudWindow) {
  document.documentElement.dataset.hud = 'true'
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>
      {isUpdateOverlay ? <UpdateOverlay /> : isHudWindow ? <HudOverlay /> : <App />}
    </Suspense>
  </StrictMode>
)
