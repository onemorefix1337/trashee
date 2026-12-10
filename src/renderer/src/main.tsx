import './assets/main.css'
import { installTauriBridge } from './lib/tauri-bridge'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'

installTauriBridge()

// Lets CSS tell macOS (traffic lights on the left) from Windows and Linux.
document.documentElement.dataset.platform = window.api.platform

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
