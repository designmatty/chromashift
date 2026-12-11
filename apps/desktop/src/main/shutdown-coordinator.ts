import { describeError, type StructuredLogger } from '@main/structured-logger.js'
import {
  showRestoreFailureGuidance,
  type RestoreFailureGuidancePort
} from '@main/restore-failure-guidance.js'

export interface ShutdownActivationPort {
  suspendWrites?(): Promise<void>
  waitForIdle(): Promise<void>
  shutdownRestoreFailed?(): Promise<void>
  shutdownRestoreSucceeded?(): Promise<void>
}

export interface ShutdownNativePort {
  readonly running: boolean
  readonly potentialBaselineDisplayIds?: readonly string[]
  stop(): Promise<void>
}

export interface ShutdownApplicationPort {
  exit(exitCode?: number): void
}

export type ShutdownErrorPort = RestoreFailureGuidancePort

export type ShutdownSource = 'tray' | 'application'
export type ShutdownState = 'idle' | 'restoring' | 'failed' | 'complete'

export class ShutdownCoordinator {
  #state: ShutdownState = 'idle'
  #pending: Promise<boolean> | undefined

  public constructor(
    private readonly activation: ShutdownActivationPort,
    private readonly native: ShutdownNativePort,
    private readonly application: ShutdownApplicationPort,
    private readonly errors: ShutdownErrorPort,
    private readonly logger: StructuredLogger,
    private readonly prepare: () => Promise<boolean> = async () => true
  ) {}

  public get state(): ShutdownState {
    return this.#state
  }

  public get exiting(): boolean {
    return this.#state === 'restoring' || this.#state === 'complete'
  }

  public request(source: ShutdownSource): Promise<boolean> {
    if (this.#state === 'complete') return Promise.resolve(true)
    if (this.#pending !== undefined) return this.#pending

    this.#pending = this.#shutdown(source).finally(() => {
      this.#pending = undefined
    })
    return this.#pending
  }

  async #shutdown(source: ShutdownSource): Promise<boolean> {
    this.#state = 'restoring'
    try {
      if (!(await this.prepare())) {
        this.#state = 'idle'
        return false
      }
    } catch (error) {
      this.#state = 'failed'
      this.logger.write({
        level: 'error',
        eventName: 'UnsavedChangesQuitFailed',
        ...describeError(error)
      })
      this.errors.show()
      await this.errors.showError(
        'Profile could not be updated',
        'Your changes could not be saved. ChromaShift will keep running. Open the app to review your changes and try again.'
      )
      return false
    }
    this.logger.write({
      level: 'information',
      eventName: 'ApplicationExitRequested',
      source
    })

    while (true) {
      try {
        await this.activation.suspendWrites?.()
        await this.activation.waitForIdle()
        await this.native.stop()
        if ((this.native.potentialBaselineDisplayIds?.length ?? 0) > 0) {
          throw new Error(
            'DisplayService is unavailable and baseline restoration cannot be confirmed.'
          )
        }
        try {
          await this.activation.shutdownRestoreSucceeded?.()
        } catch (persistError) {
          this.logger.write({
            level: 'error',
            eventName: 'ChromaShiftRecoveryStatePersistFailed',
            ...describeError(persistError)
          })
        }
        this.#state = 'complete'
        this.logger.write({
          level: 'information',
          eventName: 'ApplicationExiting',
          source,
          baselineRestored: true
        })
        this.application.exit(0)
        return true
      } catch (error) {
        this.#state = 'failed'
        const details = describeError(error)
        this.logger.write({
          level: 'critical',
          eventName: 'ApplicationExitBlocked',
          source,
          reason: 'baselineRestoreFailed',
          ...details
        })
        try {
          await this.activation.shutdownRestoreFailed?.()
        } catch (persistError) {
          this.logger.write({
            level: 'error',
            eventName: 'ChromaShiftRecoveryStatePersistFailed',
            ...describeError(persistError)
          })
        }
        const action = await showRestoreFailureGuidance(this.errors)
        if (action !== 'retry') return false
        this.#state = 'restoring'
      }
    }
  }
}
