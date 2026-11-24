import { exec, execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

export interface ZapretConfig {
  enabled: boolean
  mode: 'local' | 'system'
  port: number
}

export interface ZapretStatus {
  enabled: boolean
  mode: 'local' | 'system'
  running: boolean
  port: number
  error?: string
}

const DEFAULT_CONFIG: ZapretConfig = {
  enabled: false,
  mode: 'local',
  port: 23819
}

export class ZapretManager {
  private config: ZapretConfig = { ...DEFAULT_CONFIG }
  private configFile: string
  private isRunning = false
  private listeners = new Set<(running: boolean, proxyUrl: string | null) => void>()

  constructor(customConfigPath?: string) {
    if (customConfigPath) {
      this.configFile = customConfigPath
    } else {
      try {
        this.configFile = join(app.getPath('userData'), 'zapret.json')
      } catch {
        this.configFile = join(process.cwd(), 'zapret.json')
      }
    }
    this.load()
  }

  private load(): void {
    try {
      if (existsSync(this.configFile)) {
        this.config = { ...DEFAULT_CONFIG, ...JSON.parse(readFileSync(this.configFile, 'utf-8')) }
      }
    } catch {
      this.config = { ...DEFAULT_CONFIG }
    }
  }

  private save(): void {
    try {
      writeFileSync(this.configFile, JSON.stringify(this.config, null, 2), 'utf-8')
    } catch {
      // Ignore
    }
  }

  private notifyListeners(): void {
    const url = this.getProxyUrl()
    for (const cb of this.listeners) {
      try {
        cb(this.isRunning, url)
      } catch (err) {
        console.error('[ZapretManager] Listener error:', err)
      }
    }
  }

  onStateChange(cb: (running: boolean, proxyUrl: string | null) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  getScriptPath(): string {
    const candidates = [
      join(app.getAppPath(), '..', 'app.asar.unpacked', 'resources', 'bin', 'zapret-helper.sh'),
      join(
        process.resourcesPath || '',
        'app.asar.unpacked',
        'resources',
        'bin',
        'zapret-helper.sh'
      ),
      join(process.resourcesPath || '', 'bin', 'zapret-helper.sh'),
      join(__dirname, '../../resources/bin/zapret-helper.sh'),
      join(process.cwd(), 'resources', 'bin', 'zapret-helper.sh')
    ]
    for (const p of candidates) {
      if (existsSync(p)) return p
    }
    return candidates[candidates.length - 1]
  }

  async checkRunning(): Promise<boolean> {
    const script = this.getScriptPath()
    const wasRunning = this.isRunning
    try {
      const { stdout } = await execFileAsync(script, ['status'])
      this.isRunning = stdout.includes('RUNNING')
    } catch {
      this.isRunning = false
    }
    if (this.isRunning !== wasRunning) {
      this.notifyListeners()
    }
    return this.isRunning
  }

  getStatus(): ZapretStatus {
    return {
      enabled: this.config.enabled,
      mode: this.config.mode,
      running: this.isRunning,
      port: this.config.port
    }
  }

  getProxyUrl(): string | null {
    if (!this.isRunning) return null
    return `socks5://127.0.0.1:${this.config.port}`
  }

  async start(mode?: 'local' | 'system'): Promise<{ success: boolean; error?: string }> {
    if (mode) this.config.mode = mode
    this.config.enabled = true
    this.save()

    const script = this.getScriptPath()
    const port = String(this.config.port)

    try {
      // 1. Start SOCKS daemon
      await execFileAsync(script, ['start-socks', port])
      this.isRunning = true

      // 2. If system mode requested, ask for sudo to configure system network proxy
      if (this.config.mode === 'system') {
        const cmd = `osascript -e 'do shell script "${script} enable-system ${port}" with administrator privileges'`
        await execAsync(cmd)
      }

      this.notifyListeners()
      return { success: true }
    } catch (err: unknown) {
      this.isRunning = false
      this.notifyListeners()
      const msg = err instanceof Error ? err.message : String(err)
      return { success: false, error: msg }
    }
  }

  async stop(): Promise<{ success: boolean; error?: string }> {
    this.config.enabled = false
    this.save()

    const script = this.getScriptPath()

    try {
      if (this.config.mode === 'system') {
        try {
          const cmd = `osascript -e 'do shell script "${script} disable-system" with administrator privileges'`
          await execAsync(cmd)
        } catch {
          // If user cancels sudo prompt on stop, attempt non-sudo disable as fallback
          try {
            await execFileAsync(script, ['disable-system'])
          } catch {
            // Ignore
          }
        }
      }

      await execFileAsync(script, ['stop-socks'])
      this.isRunning = false
      this.notifyListeners()
      return { success: true }
    } catch (err: unknown) {
      this.isRunning = false
      this.notifyListeners()
      const msg = err instanceof Error ? err.message : String(err)
      return { success: false, error: msg }
    }
  }

  async setMode(mode: 'local' | 'system'): Promise<void> {
    if (this.config.mode === mode) return
    const wasRunning = this.isRunning
    if (wasRunning) {
      await this.stop()
    }
    this.config.mode = mode
    this.save()
    if (wasRunning) {
      await this.start(mode)
    }
  }

  async autoStartIfEnabled(): Promise<void> {
    // Check if daemon is already running from previous instance
    await this.checkRunning()
    if (this.config.enabled && !this.isRunning) {
      await this.start(this.config.mode)
    }
  }
}

export const zapretManager = new ZapretManager()
