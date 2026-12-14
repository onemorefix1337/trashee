import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const host = process.env.TAURI_DEV_HOST

const tauriCspPlugin: Plugin = {
  name: 'trashee-tauri-csp',
  transformIndexHtml(html) {
    // Tauri manages CSP via tauri.conf.json (allowing ipc: and http://trashee-media.localhost on Windows)
    return html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/i, '')
  }
}

export default defineConfig({
  root: resolve('src/renderer'),
  clearScreen: false,
  plugins: [react(), tauriCspPlugin],
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src')
    }
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421
        }
      : undefined
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    outDir: resolve('dist-tauri'),
    emptyOutDir: true,
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari14',
    rollupOptions: {
      input: {
        index: resolve('src/renderer/index.html'),
        mini: resolve('src/renderer/mini.html'),
        voice: resolve('src/renderer/voice.html')
      }
    }
  }
})
