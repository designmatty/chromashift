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

/**
 * After an ignored window takes the foreground and the remembered app still has
 * a window, check once more after this delay. Windows may deliver the
 * foreground change while the closing app's last window is still visible, and
 * an app can yield focus during its close handling before it hides or destroys
 * that window. Normal close handling finishes well within half a second, and a
 * stale profile for that long is barely noticeable.
 */
export const IGNORED_HANDOFF_RECHECK_MS = 500

// An ignored foreground event buffered while activation is not enabled.
const ignoredHandoff = Symbol('ignoredHandoff')
type PendingForeground = ForegroundApplication | null | typeof ignoredHandoff
const isApplicationEntry = (entry: PendingForeground): entry is ForegroundApplication | null =>
  entry !== ignoredHandoff

export class AutomaticActivationController {
  readonly #pendingApplications: PendingForeground[] = []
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
  // Incremented when the helper exits, a display transition begins, or shutdown
  // holds foreground work. An answer that spans one belongs to superseded work.
  #helperGeneration = 0
  #transitionGeneration = 0
  #shutdownGeneration = 0
  // A confirmed quit or disposal: no presence check starts, and the activation
  // queue admits no foreground-driven work. Disposal never releases it.
  #foregroundWorkHeld = false
  #disposed = false
  #foregroundRefusalLogged = false
  // A refusal left the applied target behind the remembered application.
  #foregroundWorkRefused = false
  #recheckTimer: ReturnType<typeof setTimeout> | undefined
  #recheckGeneration = 0
  // A follow-up that came due while activation was starting, by recheck generation.
  #deferredRecheck: number | undefined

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
      if (!this.#isIgnored(currentApplication)) this.#currentApplication = currentApplication
      else await this.#resolveStartupHandoff('startup', false)
      let outcome: CompletedActivationOutcome | null = await this.#activateCurrentApplication({
        source: 'automatic',
        origin: 'startup'
      })
      const foreground: ActivationContext = { source: 'automatic', origin: 'foreground' }
      for (
        let entries = this.#pendingApplications.splice(0);
        entries.length > 0;
        entries = this.#pendingApplications.splice(0)
      ) {
        for (const [index, entry] of entries.entries()) {
          if (entry !== ignoredHandoff) {
            this.#currentApplication = entry
            outcome = await this.#activateCurrentApplication(foreground)
          } else if (
            // A later window replaces the app that an earlier handoff would check.
            index === entries.length - 1 &&
            (await this.#resolveStartupHandoff('startup', true))
          ) {
            outcome = await this.#activateCurrentApplication(foreground)
          }
        }
      }

      this.#enabled = true
      this.logger.write({
        level: 'information',
        eventName: 'AutomaticActivationEnabled'
      })
      this.#emitState()
      this.#runDeferredRecheck()
      return outcome
    } catch (error) {
      this.#pendingApplications.length = 0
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
    const configuration = await this.repository.getConfiguration()
    this.logger.write({
      level: 'information',
      eventName: 'ProfileConfigurationLoaded',
      schemaVersion: configuration.schemaVersion,
      profileCount: configuration.profiles.length,
      defaultProfileId: configuration.settings.defaultProfileId
    })
    // Native recovery while Paused reads the taskbar or ChromaShift's own window;
    // keep the remembered app, while it still has a window, so the next Resume
    // returns to its profile. The ignored snapshot counts as a handoff after the
    // remembered app. A pending event is newer and wins, and a final pending
    // handoff checks the app it follows.
    if (!this.#isIgnored(currentApplication)) this.#currentApplication = currentApplication
    else this.#pendingApplications.unshift(ignoredHandoff)
    for (
      let entries: PendingForeground[] = this.#pendingApplications.splice(0);
      entries.length > 0;
      entries = this.#pendingApplications.splice(0)
    ) {
      const latest = entries.filter(isApplicationEntry).at(-1)
      if (latest !== undefined) this.#currentApplication = latest
      if (entries.at(-1) === ignoredHandoff)
        await this.#resolveStartupHandoff('startSuspended', true)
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
    this.#runDeferredRecheck()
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

    // Any newer foreground event supersedes a scheduled recheck.
    this.#cancelRecheck()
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
      if (this.#pendingApplications.at(-1) !== ignoredHandoff)
        this.#pendingApplications.push(ignoredHandoff)
      return Promise.resolve()
    }

    if (!this.#enabled) {
      this.#pendingApplications.push(parsed.data.application)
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
  async #handleIgnoredForeground(recheck = false): Promise<CompletedActivationOutcome | void> {
    if (!this.#enabled || this.#foregroundWorkHeld || this.#currentApplication === null) return
    const recheckGeneration = this.#recheckGeneration
    let result: PresenceResult
    try {
      // A newer foreground event during the check keeps its application.
      result = await this.#confirmRememberedApplication(
        recheck ? 'recheck' : 'foreground',
        'any',
        recheck ? () => recheckGeneration === this.#recheckGeneration : undefined
      )
    } catch (error) {
      // The helper exited or a display transition began; that work resolves anew.
      if (error instanceof SupersededPresenceCheckError) return
      throw error
    }
    // Newer foreground activity or a Preview change during the check cancels the recheck.
    if (result === 'present' && !recheck && recheckGeneration === this.#recheckGeneration)
      this.#scheduleRecheck()
    if (result !== 'cleared' || !this.#enabled) return
    return this.#applyForegroundApplication()
  }

  /**
   * Checks the remembered app for an ignored snapshot or buffered handoff while
   * activation starts. Returns whether the app was cleared. With `requireLatest`,
   * foreground work buffered during the check replaces this handoff, so its
   * answer is dropped and the newer events drain instead. A present answer for
   * the latest handoff gets the same follow-up as a live one.
   */
  async #resolveStartupHandoff(
    origin: 'startup' | 'startSuspended',
    requireLatest: boolean
  ): Promise<boolean> {
    const recheckGeneration = this.#recheckGeneration
    const latest = (): boolean => this.#pendingApplications.length === 0
    const result = await this.#confirmRememberedApplication(
      origin,
      'helper',
      requireLatest ? latest : undefined
    )
    if (result === 'present' && latest() && recheckGeneration === this.#recheckGeneration)
      this.#scheduleRecheck()
    return result === 'cleared'
  }

  /** One follow-up check for the same ignored handoff; never repeats. */
  #scheduleRecheck(): void {
    this.#cancelRecheck()
    const generation = this.#recheckGeneration
    this.#recheckTimer = setTimeout(() => {
      this.#recheckTimer = undefined
      if (generation !== this.#recheckGeneration) return
      // A slow startup must not consume the only follow-up; run it once ready.
      if (!this.#enabled) this.#deferredRecheck = generation
      else this.#runRecheck()
    }, IGNORED_HANDOFF_RECHECK_MS)
  }

  /**
   * Runs a follow-up that came due during startup, if nothing has superseded it
   * since: any foreground event, transition, helper exit, Preview change or hold
   * advances the recheck generation.
   */
  #runDeferredRecheck(): void {
    const deferred = this.#deferredRecheck
    this.#deferredRecheck = undefined
    if (deferred === this.#recheckGeneration && !this.#foregroundWorkHeld) this.#runRecheck()
  }

  #runRecheck(): void {
    void this.#handleIgnoredForeground(true).catch((error: unknown) => {
      this.logger.write({
        level: 'error',
        eventName: 'AutomaticActivationEventFailed',
        ...describeError(error)
      })
    })
  }

  #cancelRecheck(): void {
    this.#deferredRecheck = undefined
    this.#recheckGeneration += 1
    if (this.#recheckTimer === undefined) return
    clearTimeout(this.#recheckTimer)
    this.#recheckTimer = undefined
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
    this.#cancelRecheck()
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
    this.#cancelRecheck()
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
    this.#cancelRecheck()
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
    // ownership. Resolving again still handles changes to matching priority.
    if (change !== 'profileOrder') await this.coordinator.resetAfterExternalRestore()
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
    // Resuming from the tray reads the tray or ChromaShift's own window as the
    // foreground. Keep the remembered app, while it still has a window, instead
    // of resolving it to Default.
    if (currentApplication !== undefined) {
      if (!this.#isIgnored(currentApplication)) this.#currentApplication = currentApplication
      // A helper exit or display transition during the check fails Resume, which
      // keeps writes suspended for a retry instead of releasing a newer hold.
      else await this.#confirmRememberedApplication('resume', 'any')
    }
    // ChromaShiftController has validated a fresh topology before resuming.
    this.#systemTransitioning = false
    this.#writesSuspended = false
    return this.#activateCurrentApplication(context, true)
  }

  /**
   * Checks that the remembered application still has a window and clears it if
   * not. A failed check keeps it; a newer foreground event during the check, or
   * `isCurrent` turning false, wins. Throws `SupersededPresenceCheckError` when
   * the helper exited, or with `'any'` a display transition began, meanwhile.
   */
  async #confirmRememberedApplication(
    origin: RememberedApplicationCheckOrigin,
    invalidatedBy: 'helper' | 'any',
    isCurrent: () => boolean = () => true
  ): Promise<PresenceResult> {
    const remembered = this.#currentApplication
    const pid = remembered === null ? null : processId(remembered)
    if (remembered === null || pid === null || this.isApplicationWindowPresent === undefined)
      return 'kept'
    const helperGeneration = this.#helperGeneration
    const transitionGeneration = this.#transitionGeneration
    const shutdownGeneration = this.#shutdownGeneration
    const assertCurrent = (): void => {
      if (
        helperGeneration !== this.#helperGeneration ||
        (invalidatedBy === 'any' &&
          (transitionGeneration !== this.#transitionGeneration ||
            shutdownGeneration !== this.#shutdownGeneration))
      )
        throw new SupersededPresenceCheckError(origin)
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
      return 'kept'
    }
    assertCurrent()
    if (this.#currentApplication !== remembered || !isCurrent()) return 'kept'
    if (present) return 'present'
    this.#currentApplication = null
    this.logger.write({
      level: 'information',
      eventName: 'RememberedApplicationCleared',
      pid,
      executable: remembered.executable,
      reason: 'noApplicationWindow',
      origin
    })
    return 'cleared'
  }

  #isIgnored(application: ForegroundApplication | null | undefined): boolean {
    // Core callers may provide only matching fields; the policy needs native metadata.
    const parsed = foregroundApplicationSchema.safeParse(application)
    return parsed.success && Boolean(this.ignoreApplication(parsed.data))
  }

  /**
   * Called once a quit is confirmed, before shutdown drains the activation
   * queue. Cancels a scheduled recheck, supersedes any in-flight check, starts
   * no new one, and refuses foreground-driven activations at queue admission,
   * so nothing writes behind the drain or after a failed restore. Work already
   * admitted still drains. Restoration paths are not foreground-driven.
   */
  public holdForegroundWork(): void {
    this.#shutdownGeneration += 1
    this.#cancelRecheck()
    this.#foregroundWorkHeld = true
    this.#foregroundRefusalLogged = false
  }

  /**
   * The user kept ChromaShift running after shutdown could not finish. If the
   * hold refused foreground work, the applied target may no longer match the
   * remembered application, so resolve it once through the normal foreground
   * path, which keeps the Preview, Paused, and Safety blocked rules.
   */
  public releaseForegroundWork(): void {
    if (this.#disposed) return
    this.#foregroundWorkHeld = false
    if (!this.#foregroundWorkRefused) return
    this.#foregroundWorkRefused = false
    if (!this.#enabled) return
    void this.#applyForegroundApplication().catch((error: unknown) => {
      this.logger.write({
        level: 'error',
        eventName: 'AutomaticActivationEventFailed',
        ...describeError(error)
      })
    })
  }

  public dispose(): void {
    this.holdForegroundWork()
    this.#disposed = true
  }

  public async handleNativeServiceExit(): Promise<void> {
    this.#helperGeneration += 1
    this.#cancelRecheck()
    this.#enabled = false
    this.#previewing = false
    this.#queuedTarget = null
    this.#pendingApplications.length = 0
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
    this.#cancelRecheck()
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
    if (this.#foregroundWorkHeld && isForegroundDriven(context)) {
      // Refused at admission: no write, no deduplication or target update.
      this.#foregroundWorkRefused = true
      if (!this.#foregroundRefusalLogged) {
        this.#foregroundRefusalLogged = true
        this.logger.write({
          level: 'information',
          eventName: 'ForegroundActivationRefused',
          origin: context.origin,
          reason: this.#disposed ? 'disposed' : 'quitConfirmed'
        })
      }
      return {
        status: 'skipped',
        resolution: null,
        failures: [],
        deferredDisplayIds: [],
        source: context.source,
        origin: context.origin
      }
    }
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
  'foreground' | 'recheck' | 'startup' | 'startSuspended' | 'resume'

type PresenceResult = 'cleared' | 'present' | 'kept'

/** A presence answer that spans a helper exit or a newer display transition. */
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

// Foreground events, presence results, and startup or recovery-start activations.
function isForegroundDriven(context: ActivationContext): boolean {
  return (
    context.source === 'automatic' &&
    (context.origin === 'foreground' || context.origin === 'startup')
  )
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
}

export interface CompletedActivationOutcome extends ActivationOutcome {
  source: ActivationSource
  origin: ActivationOrigin
  // A shortcut changed only intent while Paused, without applying a profile.
  pausedSelection?: ActivationMode
}
