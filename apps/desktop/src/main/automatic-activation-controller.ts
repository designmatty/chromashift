import {
  automaticActivationMode,
  manualActivationMode,
  selectActivation,
  type ActivationMode,
  type ActivationTarget,
  type ForegroundApplication,
  type ProfileRepository
} from '@chromashift/core'
import {
  foregroundApplicationChangedDataSchema,
  foregroundApplicationSchema,
  type ForegroundApplication as NativeForegroundApplication,
  type NativeEvent
} from '@chromashift/native-client'
import {
  ActivationCoordinator,
  hasRestoreFailure,
  type ActivationOutcome
} from '@main/activation-coordinator.js'
import { describeError, type StructuredLogger } from '@main/structured-logger.js'

export class AutomaticActivationController {
  readonly #pendingApplications: Array<ForegroundApplication | null> = []
  readonly #listeners = new Set<(state: ActivationControllerState) => void>()
  readonly #outcomeListeners = new Set<(outcome: CompletedActivationOutcome) => void>()
  #enabled = false
  #starting = false
  #currentApplication: ForegroundApplication | null = null
  #mode: ActivationMode = automaticActivationMode
  #currentTarget: ActivationTarget | null = null
  #previewing = false
  #queuedTarget: ActivationTarget | null = null
  #systemTransitioning = false
  #writesSuspended = false
  #pendingIgnoredHandoff = false
  #helperGeneration = 0
  #transitionGeneration = 0
  #disposed = false

  public constructor(
    private readonly repository: ProfileRepository,
    private readonly coordinator: ActivationCoordinator,
    private readonly logger: StructuredLogger,
    private readonly ignoreApplication: (
      application: NativeForegroundApplication
    ) => boolean | string = () => false,
    // Without it, an ignored foreground always keeps the remembered application.
    private readonly isApplicationWindowPresent?: ApplicationWindowPresence
  ) {}

  public get enabled(): boolean {
    return this.#enabled
  }

  public get transitionGeneration(): number {
    return this.#transitionGeneration
  }

  public get state(): ActivationControllerState {
    return {
      enabled: this.#enabled,
      mode: { ...this.#mode },
      currentTarget: this.#currentTarget === null ? null : { ...this.#currentTarget },
      queuedTarget: this.#queuedTarget === null ? null : { ...this.#queuedTarget }
    }
  }

  public subscribe(listener: (state: ActivationControllerState) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  public subscribeOutcomes(listener: (outcome: CompletedActivationOutcome) => void): () => void {
    this.#outcomeListeners.add(listener)
    return () => this.#outcomeListeners.delete(listener)
  }

  public async start(
    currentApplication: ForegroundApplication | null
  ): Promise<CompletedActivationOutcome | null> {
    if (this.#enabled || this.#starting) {
      throw new Error('Automatic activation has already been started.')
    }
    this.#starting = true

    try {
      const configuration = await this.repository.getConfiguration()
      this.logger.write({
        level: 'information',
        eventName: 'ProfileConfigurationLoaded',
        schemaVersion: configuration.schemaVersion,
        profileCount: configuration.profiles.length,
        defaultProfileId: configuration.settings.defaultProfileId
      })

      // An ignored snapshot (ChromaShift or a shell surface) keeps the remembered
      // app while it still has a window; on first startup there is none, so it
      // resolves with no app. Events that arrive meanwhile stay pending and follow.
      if (!this.#isIgnored(currentApplication)) {
        this.#currentApplication = currentApplication
      } else {
        if (this.#pendingApplications.length === 0) this.#pendingIgnoredHandoff = false
        await this.#confirmRememberedApplication('startup')
      }
      let outcome: CompletedActivationOutcome | null = await this.#activateCurrentApplication({
        source: 'automatic',
        origin: 'startup'
      })
      const foreground: ActivationContext = { source: 'automatic', origin: 'foreground' }
      while (this.#pendingApplications.length > 0 || this.#pendingIgnoredHandoff) {
        const pending = this.#pendingApplications.splice(0)
        const hadIgnoredHandoff = this.#pendingIgnoredHandoff
        this.#pendingIgnoredHandoff = false
        for (const application of pending) {
          this.#currentApplication = application
          outcome = await this.#activateCurrentApplication(foreground)
        }
        if (
          hadIgnoredHandoff &&
          this.#pendingApplications.length === 0 &&
          (await this.#confirmRememberedApplication('startup', { ignoreIfPending: true })) &&
          this.#pendingApplications.length === 0
        ) {
          outcome = await this.#activateCurrentApplication(foreground)
        }
      }

      this.#enabled = true
      this.logger.write({
        level: 'information',
        eventName: 'AutomaticActivationEnabled'
      })
      this.#emitState()
      return outcome
    } catch (error) {
      this.#pendingApplications.length = 0
      this.#pendingIgnoredHandoff = false
      this.logger.write({
        level: 'error',
        eventName: 'AutomaticActivationDisabled',
        ...describeError(error)
      })
      throw error
    } finally {
      this.#starting = false
    }
  }

  public async startSuspended(
    currentApplication: ForegroundApplication | null,
    mode: ActivationMode,
    intendedTarget: ActivationTarget | null
  ): Promise<void> {
    if (this.#enabled || this.#starting) {
      throw new Error('Automatic activation has already been started.')
    }
    this.#starting = true
    try {
      const configuration = await this.repository.getConfiguration()
      this.logger.write({
        level: 'information',
        eventName: 'ProfileConfigurationLoaded',
        schemaVersion: configuration.schemaVersion,
        profileCount: configuration.profiles.length,
        defaultProfileId: configuration.settings.defaultProfileId
      })
      // Native recovery while Paused reads the taskbar or ChromaShift's own window;
      // keep the remembered app while it still has a window so Resume returns to it.
      if (!this.#isIgnored(currentApplication)) this.#currentApplication = currentApplication
      else if (this.#pendingApplications.length === 0) this.#pendingIgnoredHandoff = true
      while (this.#pendingApplications.length > 0 || this.#pendingIgnoredHandoff) {
        const latest = this.#pendingApplications.splice(0).at(-1)
        const hadIgnoredHandoff = this.#pendingIgnoredHandoff
        this.#pendingIgnoredHandoff = false
        if (latest !== undefined) this.#currentApplication = latest
        if (hadIgnoredHandoff && this.#pendingApplications.length === 0) {
          await this.#confirmRememberedApplication('startSuspended', { ignoreIfPending: true })
        }
      }
      this.#mode = { ...mode }
      this.#currentTarget = intendedTarget === null ? null : { ...intendedTarget }
      this.#writesSuspended = true
      this.#enabled = true
      this.#emitState()
      this.logger.write({
        level: 'information',
        eventName: 'AutomaticActivationStartedSuspended',
        mode: this.#mode,
        intendedTarget: this.#currentTarget
      })
    } catch (error) {
      this.#pendingApplications.length = 0
      this.#pendingIgnoredHandoff = false
      throw error
    } finally {
      this.#starting = false
    }
  }

  public handleNativeEvent(event: NativeEvent): Promise<CompletedActivationOutcome | void> {
    if (event.event !== 'foregroundApplicationChanged') return Promise.resolve()

    const parsed = foregroundApplicationChangedDataSchema.safeParse(event.data)
    if (!parsed.success) {
      this.logger.write({
        level: 'warning',
        eventName: 'ForegroundApplicationEventRejected',
        issues: parsed.error.issues.map((issue) => issue.message)
      })
      return Promise.resolve()
    }

    const ignored = this.ignoreApplication(parsed.data.application)
    if (ignored) {
      this.logger.write({
        level: 'information',
        eventName: 'ForegroundApplicationIgnored',
        pid: parsed.data.application.pid,
        executable: parsed.data.application.executable,
        path: parsed.data.application.path,
        windowClass: parsed.data.application.windowClass,
        reason: typeof ignored === 'string' ? ignored : 'applicationPolicy'
      })
      if (this.#enabled) return this.#handleIgnoredForeground()
      this.#pendingIgnoredHandoff = true
      return Promise.resolve()
    }

    if (!this.#enabled) {
      this.#pendingApplications.push(parsed.data.application)
      this.#pendingIgnoredHandoff = false
      return Promise.resolve()
    }

    this.#currentApplication = parsed.data.application
    return this.#applyForegroundApplication()
  }

  /**
   * An ignored window keeps the remembered application only while that
   * application still has a window. Otherwise it resolves with no application,
   * the same way a non-ignored event would.
   */
  async #handleIgnoredForeground(): Promise<CompletedActivationOutcome | void> {
    if (!this.#enabled || this.#disposed || this.#currentApplication === null) return
    let cleared: boolean
    try {
      cleared = await this.#confirmRememberedApplication('foreground', { failOnTransition: true })
    } catch (error) {
      // The helper exited, a display transition began, or the controller disposed.
      if (error instanceof SupersededPresenceCheckError) return
      throw error
    }
    if (!cleared || !this.#enabled || this.#disposed) return
    return this.#applyForegroundApplication()
  }

  #applyForegroundApplication(): Promise<CompletedActivationOutcome | void> {
    if (this.#previewing && this.#mode.kind === 'automatic') {
      const application = this.#currentApplication
      return this.repository.getConfiguration().then((configuration) => {
        if (!this.#previewing || this.#currentApplication !== application) return
        const target = selectActivation({
          configuration,
          foregroundApplication: application,
          mode: this.#mode
        }).target
        this.#queuedTarget =
          JSON.stringify(target) === JSON.stringify(this.#currentTarget) ? null : target
        this.#emitState()
      })
    }
    if (this.#previewing || this.#systemTransitioning || this.#writesSuspended) {
      return Promise.resolve()
    }
    return this.#activateCurrentApplication({ source: 'automatic', origin: 'foreground' })
  }

  public async beginPreview(): Promise<readonly string[]> {
    if (!this.#enabled) throw new Error('Display preview is not available.')
    if (this.#systemTransitioning) throw new Error('A display transition is in progress.')
    if (this.#previewing) throw new Error('A display preview is already active.')
    this.#previewing = true
    await this.coordinator.waitForIdle()
    if (this.#writesSuspended || this.coordinator.restorationBlocked) {
      this.#previewing = false
      throw new Error('Restore the pending displays before starting a preview.')
    }
    return this.coordinator.capturedDisplayIds
  }

  /**
   * Keeps the existing hold for a session replacing the active preview, so
   * the live target is never written between them. Admits exactly what
   * beginPreview admits, without releasing and retaking the hold.
   */
  public async continuePreview(): Promise<readonly string[]> {
    if (!this.#previewing) throw new Error('No display preview is active.')
    if (!this.#enabled) throw new Error('Display preview is not available.')
    if (this.#systemTransitioning) throw new Error('A display transition is in progress.')
    await this.coordinator.waitForIdle()
    if (!this.#previewing || this.#writesSuspended || this.coordinator.restorationBlocked) {
      throw new Error('Restore the pending displays before starting a preview.')
    }
    return this.coordinator.capturedDisplayIds
  }

  /**
   * Owned displays whose last activation write was HDR-projected (saturation and
   * hue only). Read after beginPreview or continuePreview drains the queue; the
   * preview hold keeps it unchanged for the session.
   */
  public hdrProjectedDisplayIds(): readonly string[] {
    return this.coordinator.hdrProjectedDisplayIds
  }

  public async cancelPreview(retainedDisplayIds: readonly string[] = []): Promise<void> {
    if (!this.#previewing) return
    this.#previewing = false
    this.#queuedTarget = null
    await this.coordinator.resetAfterExternalRestore(retainedDisplayIds)
    if (this.#writesSuspended) return
    await this.#activateCurrentApplication({ source: 'manual', origin: 'previewRollback' })
  }

  public async confirmPreview(
    profileId: string,
    retainedDisplayIds: readonly string[] = []
  ): Promise<void> {
    if (!this.#previewing) throw new Error('No display preview is active.')
    this.#mode = manualActivationMode(profileId)
    this.#previewing = false
    this.#queuedTarget = null
    await this.coordinator.resetAfterExternalRestore(retainedDisplayIds)
    const outcome = await this.#activateCurrentApplication({
      source: 'manual',
      origin: 'previewConfirmation'
    })
    if (outcome.status === 'failed' || outcome.status === 'partialFailure') {
      throw new Error(outcome.failures.map((failure) => failure.message).join(' '))
    }
  }

  public async refreshAfterConfigurationChange(
    change: ConfigurationChange = 'profileContent'
  ): Promise<void> {
    if (!this.#enabled || this.#previewing || this.#systemTransitioning || this.#writesSuspended)
      return
    // Order-only changes preserve successful-target deduplication and baseline
    // ownership. Content changes reset deduplication while preserving baseline
    // ownership so displays dropped from the live profile are restored.
    if (change !== 'profileOrder') await this.coordinator.resetForConfigurationChange()
    await this.#activateCurrentApplication({
      source: 'automatic',
      origin: 'configurationChange'
    })
  }

  public async selectManualProfile(
    profileId: string,
    context: ActivationContext = { source: 'manual', origin: 'profileSelection' }
  ): Promise<CompletedActivationOutcome> {
    if (!this.#enabled) throw new Error('Profile activation is not available.')
    if (this.#systemTransitioning) throw new Error('A display transition is in progress.')
    const profile = await this.repository.findById(profileId)
    context.assertCurrent?.()
    if (profile === null) throw new Error(`Profile ${profileId} does not exist.`)
    if (!profile.enabled) throw new Error(`Profile ${profile.name} is disabled.`)

    const selectedMode = manualActivationMode(profile.id)
    const select = (): void => {
      this.#mode = selectedMode
      this.logger.write({
        level: 'information',
        eventName: 'ManualProfileOverrideEnabled',
        profileId: profile.id
      })
      this.#emitState()
    }
    return this.#activateCurrentApplication(context, false, select)
  }

  public async enableAutomatic(
    context: ActivationContext = { source: 'manual', origin: 'automaticSelection' }
  ): Promise<CompletedActivationOutcome> {
    context.assertCurrent?.()
    if (!this.#enabled) throw new Error('Automatic activation is not available.')
    if (this.#systemTransitioning) throw new Error('A display transition is in progress.')
    const select = (): void => {
      this.#mode = automaticActivationMode
      this.logger.write({
        level: 'information',
        eventName: 'AutomaticActivationSelected'
      })
      this.#emitState()
    }
    return this.#activateCurrentApplication(context, false, select)
  }

  public async restoreBaseline(
    context: ActivationContext = { source: 'manual', origin: 'originalSettingsRestore' }
  ): Promise<CompletedActivationOutcome> {
    if (!this.#enabled) throw new Error('Display restoration is not available.')
    const outcome = await this.coordinator.restoreBaseline()
    this.#updateTarget(outcome)
    this.logger.write({
      level: outcome.status === 'activated' ? 'information' : 'error',
      eventName: 'TrayBaselineResetCompleted',
      status: outcome.status,
      failures: outcome.failures,
      deferredDisplayIds: outcome.deferredDisplayIds
    })
    return this.#publishOutcome(outcome, context)
  }

  public async suspendWrites(): Promise<void> {
    this.#writesSuspended = true
    await this.coordinator.waitForIdle()
  }

  public markRestorationBlocked(): Promise<void> {
    return this.coordinator.markRestorationBlocked()
  }

  public async setSuspendedIntent(
    mode: ActivationMode,
    target: ActivationTarget | null
  ): Promise<void> {
    if (mode.kind === 'manual') {
      const profile = await this.repository.findById(mode.profileId)
      if (profile === null) throw new Error(`Profile ${mode.profileId} does not exist.`)
      if (!profile.enabled) throw new Error(`Profile ${profile.name} is disabled.`)
    }
    this.#mode = { ...mode }
    this.#currentTarget = target === null ? null : { ...target }
    this.#emitState()
  }

  public async resumeCurrent(
    currentApplication: ForegroundApplication | null | undefined,
    context: ActivationContext = { source: 'manual', origin: 'resume' }
  ): Promise<CompletedActivationOutcome> {
    const expectedTransitionGeneration =
      context.expectedTransitionGeneration ?? this.#transitionGeneration
    const expectedHelperGeneration = this.#helperGeneration
    const assertTransitionCurrent = (): void => {
      if (
        this.#disposed ||
        this.#helperGeneration !== expectedHelperGeneration ||
        this.#transitionGeneration !== expectedTransitionGeneration
      ) {
        throw new SupersededPresenceCheckError('resume')
      }
    }
    assertTransitionCurrent()
    // Resuming from the tray reads the tray or ChromaShift's own window as the
    // foreground. Keep the remembered app, while it still has a window, instead
    // of resolving it to Default.
    if (currentApplication !== undefined) {
      if (!this.#isIgnored(currentApplication)) this.#currentApplication = currentApplication
      // A helper exit or display transition during the check fails Resume, which
      // keeps writes suspended for a retry instead of releasing a newer hold.
      else await this.#confirmRememberedApplication('resume', { failOnTransition: true })
    }
    assertTransitionCurrent()
    return this.#activateCurrentApplication(
      {
        ...context,
        assertCurrent: () => {
          context.assertCurrent?.()
          assertTransitionCurrent()
        }
      },
      true,
      () => {
        // ChromaShiftController validated a fresh topology for this generation.
        this.#systemTransitioning = false
        this.#writesSuspended = false
      }
    )
  }

  /**
   * Checks that the remembered application still has a window and clears it if
   * not. A failed check keeps it; a newer foreground event during the check wins.
   * Throws `SupersededPresenceCheckError` if the helper exited, the controller
   * disposed, or (when requested) a display transition began during the check.
   */
  async #confirmRememberedApplication(
    origin: RememberedApplicationCheckOrigin,
    options: { failOnTransition?: boolean; ignoreIfPending?: boolean } = {}
  ): Promise<boolean> {
    const remembered = this.#currentApplication
    const pid = remembered === null ? null : processId(remembered)
    if (remembered === null || pid === null || this.isApplicationWindowPresent === undefined) {
      return false
    }
    const helperGeneration = this.#helperGeneration
    const transitionGeneration = this.#transitionGeneration
    const assertCurrent = (): void => {
      if (
        this.#disposed ||
        helperGeneration !== this.#helperGeneration ||
        (options.failOnTransition === true && transitionGeneration !== this.#transitionGeneration)
      ) {
        throw new SupersededPresenceCheckError(origin)
      }
    }
    let present: boolean
    try {
      present = await this.isApplicationWindowPresent(pid)
    } catch (error) {
      // The client rejects pending requests and emits its exit in the same turn,
      // so a rejection caused by a helper exit already sees the new generation.
      assertCurrent()
      this.logger.write({
        level: 'warning',
        eventName: 'ForegroundWindowPresenceCheckFailed',
        pid,
        executable: remembered.executable,
        origin,
        ...describeError(error)
      })
      return false
    }
    assertCurrent()
    if (
      this.#currentApplication !== remembered ||
      (options.ignoreIfPending === true && this.#pendingApplications.length > 0) ||
      present
    ) {
      return false
    }
    this.#currentApplication = null
    this.logger.write({
      level: 'information',
      eventName: 'RememberedApplicationCleared',
      pid,
      executable: remembered.executable,
      reason: 'noApplicationWindow',
      origin
    })
    return true
  }

  #isIgnored(application: ForegroundApplication | null | undefined): boolean {
    // Core callers may provide only matching fields; the policy needs native metadata.
    const parsed = foregroundApplicationSchema.safeParse(application)
    return parsed.success && Boolean(this.ignoreApplication(parsed.data))
  }

  public dispose(): void {
    this.#disposed = true
  }

  public async handleNativeServiceExit(): Promise<void> {
    this.#helperGeneration += 1
    this.#enabled = false
    this.#previewing = false
    this.#queuedTarget = null
    this.#pendingApplications.length = 0
    this.#pendingIgnoredHandoff = false
    this.#currentTarget = null
    this.#writesSuspended = false
    await this.coordinator.resetAfterNativeServiceRestart()
    this.#emitState()
  }

  public resetAfterExternalRestore(): Promise<void> {
    return this.coordinator.resetAfterExternalRestore()
  }

  public waitForIdle(): Promise<void> {
    return this.coordinator.waitForIdle()
  }

  public async beginSystemTransition(): Promise<void> {
    this.#transitionGeneration += 1
    this.#systemTransitioning = true
    await this.coordinator.waitForIdle()
  }

  public async completeSystemTransition(reapply: boolean, resumeWrites = true): Promise<void> {
    await this.coordinator.resetForDisplayTransition()
    if (!resumeWrites) return
    this.#systemTransitioning = false
    if (!reapply || !this.#enabled || this.#previewing || this.#writesSuspended) return
    await this.#activateCurrentApplication({ source: 'automatic', origin: 'topologyChange' })
  }

  async #activateCurrentApplication(
    context: ActivationContext,
    recovery = false,
    select?: () => void
  ): Promise<CompletedActivationOutcome> {
    // Resolve mode in the same queue entry that validates and commits a selection.
    // Later foreground entries then observe that selection, not the preceding mode.
    const outcome = await this.coordinator.activate(this.#currentApplication, () => this.#mode, {
      canWrite: () => {
        context.assertCurrent?.()
        select?.()
        return !this.#writesSuspended && !this.#systemTransitioning && !this.#previewing
      },
      recovery
    })
    // Stop subsequent foreground writes before publishing an unconfirmed restore.
    if (hasRestoreFailure(outcome) || (recovery && outcome.failures.length > 0))
      this.#writesSuspended = true
    this.#updateTarget(outcome)
    return this.#publishOutcome(outcome, context)
  }

  #publishOutcome(
    outcome: ActivationOutcome,
    context: ActivationContext
  ): CompletedActivationOutcome {
    const completed: CompletedActivationOutcome = {
      ...outcome,
      failures: outcome.failures.map((failure) => ({ ...failure })),
      deferredDisplayIds: [...outcome.deferredDisplayIds],
      source: context.source,
      origin: context.origin
    }
    for (const listener of this.#outcomeListeners) listener(completed)
    return completed
  }

  #updateTarget(outcome: ActivationOutcome): void {
    this.#currentTarget =
      (outcome.status === 'activated' || outcome.status === 'skipped') &&
      outcome.resolution !== null
        ? { ...outcome.resolution.target }
        : null
    this.#emitState()
  }

  #emitState(): void {
    const state = this.state
    for (const listener of this.#listeners) listener(state)
  }
}

/** Whether a process still has a visible, unowned, uncloaked top-level window. */
export type ApplicationWindowPresence = (pid: number) => Promise<boolean>

export interface ApplicationWindowPresencePort {
  isApplicationWindowPresent(pid: number): Promise<boolean>
}

type RememberedApplicationCheckOrigin =
  'foreground' | 'startup' | 'startSuspended' | 'resume'

/** A presence answer that spans a helper exit, disposal, or newer display transition. */
export class SupersededPresenceCheckError extends Error {
  public constructor(origin: RememberedApplicationCheckOrigin) {
    super(
      origin === 'resume'
        ? 'A display transition or DisplayService restart began while Resume was checking the foreground application. Retry to resume.'
        : 'DisplayService exited while automatic activation was checking the foreground application.'
    )
    this.name = 'SupersededPresenceCheckError'
  }
}

// Native snapshots and events carry a pid; core callers may provide only matching fields.
function processId(application: ForegroundApplication): number | null {
  const pid = (application as { pid?: unknown }).pid
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null
}

export interface ActivationControllerState {
  enabled: boolean
  mode: ActivationMode
  currentTarget: ActivationTarget | null
  queuedTarget?: ActivationTarget | null
}

export type ConfigurationChange = 'profileContent' | 'profileOrder'

export type ActivationSource = 'automatic' | 'manual' | 'shortcut'

export type ActivationOrigin =
  | 'startup'
  | 'foreground'
  | 'profileSelection'
  | 'automaticSelection'
  | 'previewRollback'
  | 'previewConfirmation'
  | 'configurationChange'
  | 'topologyChange'
  | 'originalSettingsRestore'
  | 'pause'
  | 'safetyRetry'
  | 'resume'
  | 'statusControl'
  | 'shortcut'

export interface ActivationContext {
  source: ActivationSource
  origin: ActivationOrigin
  assertCurrent?: () => void
  expectedTransitionGeneration?: number
}

export interface CompletedActivationOutcome extends ActivationOutcome {
  source: ActivationSource
  origin: ActivationOrigin
  // A shortcut changed only intent while Paused, without applying a profile.
  pausedSelection?: ActivationMode
}
