import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createInterface, type Interface } from 'node:readline'
import {
  PROTOCOL_VERSION,
  nativeMessageSchema,
  nativeResponseSchema,
  baselineCaptureResultSchema,
  displayApplyRequestSchema,
  displayApplyResultSchema,
  displayRequestSchema,
  displayRestoreResultSchema,
  displaySettingsSchema,
  displayStateSchema,
  foregroundCurrentResultSchema,
  foregroundApplicationsResultSchema,
  foregroundWindowPresentRequestSchema,
  foregroundWindowPresentResultSchema,
  displayListResultSchema,
  displayCapabilitiesResultSchema,
  displayTopologyRefreshResultSchema,
  heartbeatResultSchema,
  restoreAllResultSchema,
  serviceBaselinesRestoredDataSchema,
  serviceHealthSchema,
  systemInfoSchema,
  type BaselineCaptureResult,
  type DisplayApplyResult,
  type NativeEvent,
  type ForegroundApplication,
  type Display,
  type DisplayCapabilities,
  type DisplayCapabilityReport,
  type DisplayTopologyRefreshResult,
  type HeartbeatResult,
  type DisplayRestoreResult,
  type DisplaySettings,
  type DisplayState,
  type NativeResponse,
  type RestoreAllResult,
  type ServiceHealth,
  type SystemInfo
} from './protocol.js'

interface PendingRequest {
  resolve: (response: NativeResponse) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

export interface NativeClientOptions {
  executablePath: string
  executableArguments?: readonly string[]
  detached?: boolean
  requestTimeoutMs?: number
  startupTimeoutMs?: number
  heartbeatIntervalMs?: number
}

interface ResolvedNativeClientOptions {
  executablePath: string
  executableArguments: readonly string[]
  detached: boolean
  requestTimeoutMs: number
  startupTimeoutMs: number
  heartbeatIntervalMs: number
}

export interface NativeClientEvents {
  event: [event: NativeEvent]
  diagnostic: [message: string]
  failure: [error: Error]
  exit: [code: number | null, signal: NodeJS.Signals | null]
}

export class NativeServiceError extends Error {
  readonly code: string
  readonly command: string
  readonly requestId: string
  readonly nativeMessage: string

  constructor(code: string, message: string, command: string, requestId: string) {
    super(`${code}: ${message}`)
    this.name = 'NativeServiceError'
    this.code = code
    this.command = command
    this.requestId = requestId
    this.nativeMessage = message
  }
}

export class NativeServiceCompatibilityError extends Error {
  constructor() {
    super('DisplayService failed its startup health/version handshake.')
    this.name = 'NativeServiceCompatibilityError'
  }
}

export class NativeClient extends EventEmitter<NativeClientEvents> {
  readonly #options: ResolvedNativeClientOptions
  readonly #pending = new Map<string, PendingRequest>()
  #process?: ChildProcessWithoutNullStreams
  #lines?: Interface
  #diagnostics?: Interface
  #readyAnnounced = false
  #startupError?: Error
  #negotiated = false
  #heartbeatTimer?: NodeJS.Timeout
  readonly #potentialBaselineDisplayIds = new Set<string>()

  constructor(options: NativeClientOptions) {
    super()
    this.#options = {
      executableArguments: [],
      detached: false,
      requestTimeoutMs: 5_000,
      startupTimeoutMs: 10_000,
      heartbeatIntervalMs: 2_000,
      ...options
    }
  }

  get running(): boolean {
    return this.#process !== undefined && this.#process.exitCode === null
  }

  get potentialBaselineDisplayIds(): readonly string[] {
    return [...this.#potentialBaselineDisplayIds]
  }

  async start(): Promise<SystemInfo> {
    if (this.running) {
      return this.#negotiate()
    }

    const child = spawn(this.#options.executablePath, [...this.#options.executableArguments], {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: this.#options.detached,
      windowsHide: true
    })
    this.#process = child
    this.#readyAnnounced = false
    this.#startupError = undefined
    this.#lines = createInterface({ input: child.stdout })
    this.#lines.on('line', (line) => this.#handleLine(line))
    this.#diagnostics = createInterface({ input: child.stderr })
    this.#diagnostics.on('line', (line) => this.emit('diagnostic', line))
    child.once('error', (error) => {
      this.#startupError = error
      this.#fail(error)
      this.emit('failure', error)
    })
    child.once('exit', (code, signal) => {
      this.#fail(
        new Error(`DisplayService exited (code=${String(code)}, signal=${String(signal)})`)
      )
      this.emit('exit', code, signal)
    })

    try {
      await this.#waitForReady()
      const info = await this.#negotiate()
      this.#startHeartbeat()
      return info
    } catch (error) {
      const startupError = error instanceof Error ? error : new Error(String(error))
      if (child.exitCode === null && !child.killed) child.kill()
      this.#fail(startupError)
      throw startupError
    }
  }

  async #negotiate(): Promise<SystemInfo> {
    this.#negotiated = false
    const info = await this.getSystemInfo()
    if (info.protocolVersion !== PROTOCOL_VERSION) throw new NativeServiceCompatibilityError()
    await this.sendHeartbeat()
    const health = await this.getServiceHealth()
    if (
      info.protocolVersion !== PROTOCOL_VERSION ||
      health.protocolVersion !== PROTOCOL_VERSION ||
      info.serviceVersion !== health.serviceVersion ||
      !health.watchdogArmed
    )
      throw new NativeServiceCompatibilityError()
    this.#negotiated = true
    return info
  }

  async getSystemInfo(): Promise<SystemInfo> {
    return systemInfoSchema.parse(await this.request('system.info'))
  }

  async getServiceHealth(): Promise<ServiceHealth> {
    return serviceHealthSchema.parse(await this.request('service.health'))
  }

  async sendHeartbeat(): Promise<HeartbeatResult> {
    return heartbeatResultSchema.parse(await this.request('service.heartbeat'))
  }

  async getForegroundApplication(): Promise<ForegroundApplication | null> {
    return foregroundCurrentResultSchema.parse(await this.request('foreground.current')).application
  }

  /** Whether the process still has a visible, unowned, uncloaked top-level window. */
  async isApplicationWindowPresent(pid: number): Promise<boolean> {
    const params = foregroundWindowPresentRequestSchema.parse({ pid })
    return foregroundWindowPresentResultSchema.parse(
      await this.request('foreground.windowPresent', params)
    ).present
  }

  async getVisibleApplications(): Promise<ForegroundApplication[]> {
    return foregroundApplicationsResultSchema.parse(await this.request('applications.list'))
      .applications
  }

  async getDisplays(): Promise<Display[]> {
    return displayListResultSchema.parse(await this.request('displays.list')).displays
  }

  async getDisplayCapabilities(displayId: string): Promise<DisplayCapabilities> {
    return (await this.getDisplayCapabilityReport(displayId)).capabilities
  }

  async getDisplayCapabilityReport(displayId: string): Promise<DisplayCapabilityReport> {
    const params = displayRequestSchema.parse({ displayId })
    return displayCapabilitiesResultSchema.parse(await this.request('display.capabilities', params))
  }

  async refreshDisplayTopology(): Promise<DisplayTopologyRefreshResult> {
    return displayTopologyRefreshResultSchema.parse(await this.request('display.topology.refresh'))
  }

  async getDisplayState(displayId: string): Promise<DisplayState> {
    const params = displayRequestSchema.parse({ displayId })
    return displayStateSchema.parse(await this.request('display.state', params))
  }

  async captureBaseline(displayId: string): Promise<BaselineCaptureResult> {
    const params = displayRequestSchema.parse({ displayId })
    const result = baselineCaptureResultSchema.parse(await this.request('baseline.capture', params))
    this.#potentialBaselineDisplayIds.add(displayId)
    return result
  }

  async applyDisplaySettings(
    displayId: string,
    settings: DisplaySettings
  ): Promise<DisplayApplyResult> {
    const params = displayApplyRequestSchema.parse({
      displayId,
      settings: displaySettingsSchema.parse(settings)
    })
    const result = displayApplyResultSchema.parse(await this.request('display.apply', params))
    this.#potentialBaselineDisplayIds.add(displayId)
    return result
  }

  async restoreDisplay(displayId: string): Promise<DisplayRestoreResult> {
    const params = displayRequestSchema.parse({ displayId })
    const result = displayRestoreResultSchema.parse(await this.request('display.restore', params))
    if (result.restored || result.reason === 'baselineNotCaptured') {
      this.#potentialBaselineDisplayIds.delete(displayId)
    }
    return result
  }

  async restoreAllBaselines(): Promise<RestoreAllResult> {
    const result = restoreAllResultSchema.parse(await this.request('baseline.restoreAll'))
    this.#recordRestoration(result)
    return result
  }

  async request(command: string, params?: Record<string, unknown>): Promise<unknown> {
    if (
      !this.#negotiated &&
      [
        'baseline.capture',
        'display.apply',
        'display.restore',
        'baseline.restore',
        'baseline.restoreAll',
        'display.topology.refresh',
        'service.shutdown'
      ].includes(command)
    ) {
      throw new Error(
        'DisplayService health/version handshake has not succeeded. Display writes are blocked.'
      )
    }
    if (!this.running || this.#process === undefined) {
      throw new Error('DisplayService is not running')
    }

    const id = randomUUID()
    const response = new Promise<NativeResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`DisplayService request timed out: ${command}`))
      }, this.#options.requestTimeoutMs)
      this.#pending.set(id, { resolve, reject, timeout })
    })

    this.#process.stdin.write(`${JSON.stringify({ id, command, params })}\n`)
    const message = await response
    if (!message.ok) {
      throw new NativeServiceError(message.error.code, message.error.message, command, id)
    }
    return message.result
  }

  async stop(): Promise<void> {
    this.#stopHeartbeat()
    if (!this.running || this.#process === undefined) {
      if (this.#potentialBaselineDisplayIds.size > 0) {
        throw new Error(
          'DisplayService is unavailable and baseline restoration cannot be confirmed.'
        )
      }
      return
    }

    const child = this.#process
    try {
      const restoration = restoreAllResultSchema.parse(await this.request('service.shutdown'))
      this.#recordRestoration(restoration)
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve()
          return
        }
        const timeout = setTimeout(() => {
          if (child.exitCode === null) child.kill()
          resolve()
        }, this.#options.requestTimeoutMs)
        child.once('exit', () => {
          clearTimeout(timeout)
          resolve()
        })
      })
    } catch (error) {
      // A failed restore deliberately leaves the helper alive so a disconnected
      // display can return and the same immutable baseline can be retried. Keep
      // its watchdog fed while Electron shows the actionable shutdown error.
      if (this.running) {
        this.#startHeartbeat()
        void this.sendHeartbeat().catch((heartbeatError: unknown) => {
          this.emit(
            'diagnostic',
            `DisplayService heartbeat after failed shutdown failed: ${String(heartbeatError)}`
          )
        })
      }
      throw error
    }
  }

  #handleLine(line: string): void {
    let json: unknown
    try {
      json = JSON.parse(line)
    } catch {
      this.emit('diagnostic', `Invalid JSON from DisplayService: ${line}`)
      return
    }

    const parsed = nativeMessageSchema.safeParse(json)
    if (!parsed.success) {
      this.emit('diagnostic', `Invalid protocol message from DisplayService: ${line}`)
      return
    }

    const response = nativeResponseSchema.safeParse(parsed.data)
    if (response.success) {
      const pending = this.#pending.get(response.data.id)
      if (pending !== undefined) {
        clearTimeout(pending.timeout)
        this.#pending.delete(response.data.id)
        pending.resolve(response.data)
      }
      return
    }

    const event = parsed.data as NativeEvent
    if (event.event === 'service.ready') this.#readyAnnounced = true
    if (event.event === 'service.baselinesRestored') {
      const restoration = serviceBaselinesRestoredDataSchema.safeParse(event.data)
      if (restoration.success) this.#recordRestoration(restoration.data)
    }
    this.emit('event', event)
  }

  #waitForReady(): Promise<void> {
    if (this.#readyAnnounced) return Promise.resolve()
    if (this.#startupError !== undefined) return Promise.reject(this.#startupError)

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup()
        reject(new Error('DisplayService did not announce readiness'))
      }, this.#options.startupTimeoutMs)
      const onEvent = (event: NativeEvent): void => {
        if (event.event === 'service.ready') {
          cleanup()
          resolve()
        }
      }
      const onExit = (): void => {
        cleanup()
        reject(new Error('DisplayService exited before it was ready'))
      }
      const onFailure = (error: Error): void => {
        cleanup()
        reject(error)
      }
      const cleanup = (): void => {
        clearTimeout(timeout)
        this.off('event', onEvent)
        this.off('exit', onExit)
        this.off('failure', onFailure)
      }
      this.on('event', onEvent)
      this.on('exit', onExit)
      this.on('failure', onFailure)
    })
  }

  #startHeartbeat(): void {
    this.#stopHeartbeat()
    if (this.#options.heartbeatIntervalMs <= 0) return
    this.#heartbeatTimer = setInterval(() => {
      void this.sendHeartbeat().catch((error: unknown) => {
        this.emit('diagnostic', `DisplayService heartbeat failed: ${String(error)}`)
      })
    }, this.#options.heartbeatIntervalMs)
  }

  #stopHeartbeat(): void {
    if (this.#heartbeatTimer !== undefined) clearInterval(this.#heartbeatTimer)
    this.#heartbeatTimer = undefined
  }

  #recordRestoration(result: RestoreAllResult): void {
    for (const display of result.displays) {
      if (display.restored || display.reason === 'baselineNotCaptured' || display.discarded) {
        this.#potentialBaselineDisplayIds.delete(display.displayId)
      }
    }
  }

  #fail(error: Error): void {
    this.#negotiated = false
    this.#stopHeartbeat()
    for (const request of this.#pending.values()) {
      clearTimeout(request.timeout)
      request.reject(error)
    }
    this.#pending.clear()
    this.#lines?.close()
    this.#lines = undefined
    this.#diagnostics?.close()
    this.#diagnostics = undefined
    this.#process = undefined
    this.#readyAnnounced = false
  }
}
