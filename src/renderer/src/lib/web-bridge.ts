import type { Api } from '../../../shared/api'

/**
 * Browser / PWA bridge foundation for web.trashee.ru.
 * Uses a configurable stateless CORS proxy (`window.__TRASHEE_PROXY__`) while keeping
 * the user's OAuth token strictly client-side in localStorage.
 */
export function getWebProxyBase(): string {
  const custom = (window as unknown as { __TRASHEE_PROXY__?: string }).__TRASHEE_PROXY__
  return custom ? custom.replace(/\/+$/, '') : '/api/ym'
}

export function isWebMode(): boolean {
  return typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)
}

export function createWebUnsupportedNotice(feature: string): () => never {
  return () => {
    throw new Error(`${feature} недоступно в веб-версии — используйте нативный trashee.`)
  }
}

export const WEB_LIMITATIONS: string[] = [
  'Нет глобального хоткея поверх всех окон',
  'Нет системного трея и автозапуска ОС',
  'Нет Discord Rich Presence',
  'Нет UDP-поиска устройств для LAN Sync',
  'Офлайн-кэш ограничен квотой браузера'
]

export type WebBridgeConfig = {
  proxyBase: string
  tokenKey: string
}

export const DEFAULT_WEB_CONFIG: WebBridgeConfig = {
  proxyBase: '/api/ym',
  tokenKey: 'trashee.web.token'
}

export type PartialWebApi = Pick<Api, 'platform' | 'copy' | 'openExternal'>

export function createWebHelpers(): PartialWebApi {
  return {
    platform: 'linux',
    copy: async (text: string): Promise<void> => {
      await navigator.clipboard.writeText(text).catch(() => {})
    },
    openExternal: async (url: string): Promise<void> => {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
}
