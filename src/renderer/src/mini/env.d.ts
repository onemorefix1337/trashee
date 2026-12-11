import type { MiniApi } from '../../../shared/api'

declare global {
  interface Window {
    mini: MiniApi
  }
}

export {}
