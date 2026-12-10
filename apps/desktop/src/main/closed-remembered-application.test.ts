// #135: an ignored foreground (ChromaShift or a shell surface) keeps the
// remembered application only while that application still has a window.
import {
  JsonProfileRepository,
  createNeutralColorSettings,
  type ColorProfile,
  type ProfileConfigurationStorage
} from '@chromashift/core'
import type { ForegroundApplication, NativeEvent } from '@chromashift/native-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivationCoordinator } from '@main/activation-coordinator.js'
import {
  AutomaticActivationController,
  IGNORED_HANDOFF_RECHECK_MS,
  SupersededPresenceCheckError
} from '@main/automatic-activation-controller.js'
import { isShellSurface } from '@main/shell-surface.js'
import { FakeNativeDisplayPort } from '@main/testing/fake-native-display.js'
import type { StructuredLogEvent, StructuredLogger } from '@main/structured-logger.js'

class MemoryStorage implements ProfileConfigurationStorage {
  public constructor(private contents: string | null) {}
  public async read(): Promise<string | null> {
    return this.contents
  }
  public async write(contents: string): Promise<void> {
    this.contents = contents
  }
}
class RecordingLogger implements StructuredLogger {
  public readonly events: StructuredLogEvent[] = []
  public write(event: StructuredLogEvent): void {
    this.events.push(event)
  }
  public named(eventName: string): StructuredLogEvent[] {
    return this.events.filter((event) => event.eventName === eventName)
  }
}
function profile(id: string, saturation: number, executableName?: string): ColorProfile {
  return {
    id,
    name: id,
    enabled: true,
    applications: executableName === undefined ? [] : [{ executableName }],
    displays: [{ displayId: 'display:one', color: { ...createNeutralColorSettings(), saturation } }]
  }
}

const systemRoot = 'C:\\WINDOWS'
const ownPid = 4242
const gameA: ForegroundApplication = {
  pid: 42,
  executable: 'GameA.exe',
  path: 'E:\\Games\\GameA.exe',
  title: 'GameA',
  monitorDeviceName: null
}
const gameB: ForegroundApplication = {
  pid: 43,
  executable: 'GameB.exe',
  path: 'E:\\Games\\GameB.exe',
  title: 'GameB',
  monitorDeviceName: null
}
const taskbar: ForegroundApplication = {
  pid: 7,
  executable: 'explorer.exe',
  path: 'C:\\WINDOWS\\Explorer.EXE',
  title: '',
  monitorDeviceName: null,
  windowClass: 'Shell_TrayWnd'
}
const chromaShift: ForegroundApplication = {
  pid: ownPid,
  executable: 'ChromaShift.exe',
  path: 'C:\\Program Files\\ChromaShift\\ChromaShift.exe',
  title: 'ChromaShift',
  monitorDeviceName: null
}
const foreground = (application: ForegroundApplication): NativeEvent => ({
  event: 'foregroundApplicationChanged',
  data: { application }
})
const target = (profileId: string) => ({ kind: 'profile' as const, profileId })

interface Harness {
  automatic: AutomaticActivationController
  native: FakeNativeDisplayPort
  logger: RecordingLogger
  /** Pids whose last application window has closed. */
  windowless: Set<number>
  presenceChecks: number[]
  setPresence: (check: (pid: number) => Promise<boolean>) => void
}

// Disposing cancels any real 500 ms recheck a positive answer left scheduled.
const harnesses: Harness[] = []
afterEach(() => {
  for (const h of harnesses.splice(0)) h.automatic.dispose()
})

function harness(): Harness {
  const repository = new JsonProfileRepository(
    new MemoryStorage(
      JSON.stringify({
        schemaVersion: 2,
        profiles: [
          profile('default', 50),
          profile('game-a', 75, 'GameA.exe'),
          profile('game-b', 80, 'GameB.exe'),
          profile('game-c', 85, 'GameC.exe'),
          profile('manual', 30)
        ],
        settings: { defaultProfileId: 'default' }
      })
    )
  )
  const native = new FakeNativeDisplayPort()
  const logger = new RecordingLogger()
  const windowless = new Set<number>()
  const presenceChecks: number[] = []
  let check = (pid: number): Promise<boolean> => Promise.resolve(!windowless.has(pid))
  const automatic = new AutomaticActivationController(
    repository,
    new ActivationCoordinator(repository, native, logger),
    logger,
    (application) =>
      application.pid === ownPid
        ? 'ownProcess'
        : isShellSurface(application, systemRoot)
          ? 'windowsShellSurface'
          : false,
    (pid) => {
      presenceChecks.push(pid)
      return check(pid)
    }
  )
  const created: Harness = {
    automatic,
    native,
    logger,
    windowless,
    presenceChecks,
    setPresence: (next) => {
      check = next
    }
  }
  harnesses.push(created)
  return created
}

/** A presence answer the test releases or fails later. */
function deferred(): {
  promise: Promise<boolean>
  answer: (present: boolean) => void
  fail: (error: Error) => void
} {
  let answer: (present: boolean) => void = () => undefined
  let fail: (error: Error) => void = () => undefined
  const promise = new Promise<boolean>((resolve, reject) => {
    answer = resolve
    fail = reject
  })
  return { promise, answer, fail }
}

/** Lets queued promise work run; setImmediate is never faked here. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

async function focusedGameA(): Promise<Harness> {
  const h = harness()
  await h.automatic.start(null)
  await h.automatic.handleNativeEvent(foreground(gameA))
  expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
  return h
}

describe('remembered application on an ignored foreground (#135)', () => {
  it.each([
    ['the taskbar', taskbar],
    ['ChromaShift', chromaShift]
  ])('applies Default when A has closed and %s takes the foreground', async (_, surface) => {
    const h = await focusedGameA()
    h.windowless.add(gameA.pid)

    await h.automatic.handleNativeEvent(foreground(surface))

    expect(h.presenceChecks).toEqual([gameA.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
    expect(h.native.applied.at(-1)?.settings.saturation).toBe(50)
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({
        level: 'information',
        pid: gameA.pid,
        executable: 'GameA.exe',
        reason: 'noApplicationWindow',
        origin: 'foreground'
      })
    ])

    // The cleared app is not checked again on the next ignored event.
    await h.automatic.handleNativeEvent(foreground(taskbar))
    expect(h.presenceChecks).toEqual([gameA.pid])
  })

  it.each([
    ['the taskbar', taskbar],
    ['ChromaShift', chromaShift]
  ])('keeps A when it still has a window and %s takes the foreground', async (_, surface) => {
    const h = await focusedGameA()
    const writes = h.native.calls.length

    await h.automatic.handleNativeEvent(foreground(surface))

    expect(h.presenceChecks).toEqual([gameA.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
    expect(h.native.calls).toHaveLength(writes)
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
  })

  it('keeps an elevated A with no readable path while its window is visible', async () => {
    const h = harness()
    const elevated: ForegroundApplication = { ...gameA, path: null }
    await h.automatic.start(null)
    await h.automatic.handleNativeEvent(foreground(elevated))
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))

    await h.automatic.handleNativeEvent(foreground(taskbar))

    expect(h.presenceChecks).toEqual([gameA.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
  })

  it('keeps A and logs a warning when the presence request fails', async () => {
    const h = await focusedGameA()
    h.setPresence(() => Promise.reject(new Error('DisplayService unavailable.')))

    await expect(h.automatic.handleNativeEvent(foreground(taskbar))).resolves.toBeUndefined()

    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
    expect(h.logger.named('ForegroundWindowPresenceCheckFailed')).toEqual([
      expect.objectContaining({
        level: 'warning',
        pid: gameA.pid,
        executable: 'GameA.exe',
        origin: 'foreground',
        message: 'DisplayService unavailable.'
      })
    ])
    // A later ignored event checks again and still resolves when A has closed.
    h.windowless.add(gameA.pid)
    h.setPresence((pid) => Promise.resolve(!h.windowless.has(pid)))
    await h.automatic.handleNativeEvent(foreground(taskbar))
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it('lets a newer foreground event win over an in-flight presence check', async () => {
    const h = await focusedGameA()
    let answer: (present: boolean) => void = () => undefined
    h.setPresence(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        })
    )

    const ignored = h.automatic.handleNativeEvent(foreground(taskbar))
    await h.automatic.handleNativeEvent(foreground(gameB))
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
    const writes = h.native.calls.length
    answer(false)
    await ignored

    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
    expect(h.native.calls).toHaveLength(writes)
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
    // B stays remembered for the next ignored event.
    h.setPresence(() => Promise.resolve(true))
    await h.automatic.handleNativeEvent(foreground(taskbar))
    expect(h.presenceChecks.at(-1)).toBe(gameB.pid)
  })

  it('keeps a manual override, then resolves Default on return to Automatic', async () => {
    const h = await focusedGameA()
    await h.automatic.selectManualProfile('manual')
    expect(h.automatic.state.currentTarget).toEqual(target('manual'))
    h.windowless.add(gameA.pid)
    const applies = h.native.applied.length

    await h.automatic.handleNativeEvent(foreground(taskbar))

    expect(h.automatic.state.mode).toEqual({ kind: 'manual', profileId: 'manual' })
    expect(h.automatic.state.currentTarget).toEqual(target('manual'))
    expect(h.native.applied).toHaveLength(applies)
    expect(h.logger.named('RememberedApplicationCleared')).toHaveLength(1)

    await h.automatic.enableAutomatic()
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it('updates the queued target without writing while previewing in Automatic', async () => {
    const h = await focusedGameA()
    await h.automatic.beginPreview()
    h.windowless.add(gameA.pid)
    const calls = h.native.calls.length

    await h.automatic.handleNativeEvent(foreground(taskbar))

    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
    expect(h.automatic.state.queuedTarget).toEqual(target('default'))
    expect(h.native.calls).toHaveLength(calls)
  })

  it('clears A without writing while writes are suspended, so Resume applies Default', async () => {
    const h = await focusedGameA()
    await h.automatic.suspendWrites()
    h.windowless.add(gameA.pid)
    const calls = h.native.calls.length

    await h.automatic.handleNativeEvent(foreground(taskbar))
    expect(h.native.calls).toHaveLength(calls)
    expect(h.logger.named('RememberedApplicationCleared')).toHaveLength(1)

    await h.automatic.resumeCurrent(undefined)
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })
})

describe('remembered application on an ignored snapshot (#135)', () => {
  it('resumes on Default when A closed while the tray is in the foreground', async () => {
    const h = await focusedGameA()
    await h.automatic.suspendWrites()
    h.windowless.add(gameA.pid)

    await h.automatic.resumeCurrent(taskbar)

    expect(h.automatic.state.currentTarget).toEqual(target('default'))
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({ pid: gameA.pid, origin: 'resume' })
    ])
  })

  it('resumes on A while it still has a window', async () => {
    const h = await focusedGameA()
    await h.automatic.suspendWrites()

    await h.automatic.resumeCurrent(chromaShift)

    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
  })

  it('starts on Default after a helper restart when A has closed', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    h.windowless.add(gameA.pid)

    const outcome = await h.automatic.start(chromaShift)

    expect(outcome?.resolution?.target).toEqual(target('default'))
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({ pid: gameA.pid, origin: 'startup' })
    ])
  })

  it('starts on A after a helper restart while A still has a window', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()

    const outcome = await h.automatic.start(taskbar)

    expect(outcome?.resolution?.target).toEqual(target('game-a'))
  })

  it('applies a foreground event that arrives during the startup presence check after it', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    let answer: (present: boolean) => void = () => undefined
    h.setPresence(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        })
    )

    const starting = h.automatic.start(taskbar)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.presenceChecks.at(-1)).toBe(gameA.pid)
    await h.automatic.handleNativeEvent(foreground(gameB))
    answer(false)
    const outcome = await starting

    expect(outcome?.resolution?.target).toEqual(target('game-b'))
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
  })

  it('starts suspended without A when it has closed, so Resume applies Default', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    h.windowless.add(gameA.pid)

    await h.automatic.startSuspended(taskbar, { kind: 'automatic' }, target('game-a'))
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({ pid: gameA.pid, origin: 'startSuspended' })
    ])
    await h.automatic.resumeCurrent(taskbar)

    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })
})

// Review of PR #137, finding 4: a close can move focus before the last window hides.
describe('follow-up check after an ignored handoff', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function recheck(h: Harness): Promise<void> {
    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS)
    await settle()
    await h.automatic.waitForIdle()
  }

  it('applies Default when A was still visible at the handoff and closes just after', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeEvent(foreground(taskbar))
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
    h.windowless.add(gameA.pid)

    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS - 1)
    expect(h.presenceChecks).toEqual([gameA.pid])
    await vi.advanceTimersByTimeAsync(1)
    expect(h.presenceChecks).toEqual([gameA.pid, gameA.pid])
    await settle()
    await h.automatic.waitForIdle()

    expect(h.automatic.state.currentTarget).toEqual(target('default'))
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({ pid: gameA.pid, origin: 'recheck' })
    ])
  })

  it('checks only once more while A stays open', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeEvent(foreground(chromaShift))

    await recheck(h)
    await recheck(h)
    await recheck(h)

    expect(h.presenceChecks).toEqual([gameA.pid, gameA.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
  })

  it('replaces the follow-up when a newer ignored handoff arrives', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeEvent(foreground(taskbar))
    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS / 2)
    await h.automatic.handleNativeEvent(foreground(chromaShift))
    expect(h.presenceChecks).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS / 2)
    expect(h.presenceChecks).toHaveLength(2)
    await recheck(h)
    expect(h.presenceChecks).toHaveLength(3)
    await recheck(h)
    expect(h.presenceChecks).toHaveLength(3)
  })

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    ['a newer application', (h) => h.automatic.handleNativeEvent(foreground(gameB))],
    ['a display transition', (h) => h.automatic.beginSystemTransition()],
    ['a helper exit', (h) => h.automatic.handleNativeServiceExit()],
    ['Preview beginning', (h) => h.automatic.beginPreview()]
  ])('is cancelled by %s', async (_, cancel) => {
    const h = await focusedGameA()
    await h.automatic.handleNativeEvent(foreground(taskbar))
    await cancel(h)
    h.windowless.add(gameA.pid)

    await recheck(h)

    expect(h.presenceChecks).toEqual([gameA.pid])
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
  })

  it('is cancelled when Preview ends', async () => {
    const h = await focusedGameA()
    await h.automatic.beginPreview()
    await h.automatic.handleNativeEvent(foreground(taskbar))
    await h.automatic.cancelPreview()
    h.windowless.add(gameA.pid)

    await recheck(h)

    expect(h.presenceChecks).toEqual([gameA.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
  })

  it.each<[string, (h: Harness) => Promise<unknown>, string]>([
    ['a newer application', (h) => h.automatic.handleNativeEvent(foreground(gameB)), 'game-b'],
    ['Preview beginning', (h) => h.automatic.beginPreview(), 'game-a'],
    ['shutdown', async (h) => h.automatic.holdForegroundWork(), 'game-a'],
    ['disposal', async (h) => h.automatic.dispose(), 'game-a']
  ])('drops an in-flight follow-up answer after %s', async (_, supersede, expected) => {
    const h = await focusedGameA()
    await h.automatic.handleNativeEvent(foreground(taskbar))
    const pending = deferred()
    h.setPresence(() => pending.promise)
    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS)
    expect(h.presenceChecks).toEqual([gameA.pid, gameA.pid])
    await supersede(h)
    const calls = h.native.calls.length

    pending.answer(false)
    await settle()
    await h.automatic.waitForIdle()

    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
    expect(h.native.calls).toHaveLength(calls)
    expect(h.automatic.state.currentTarget).toEqual(target(expected))
    expect(h.automatic.state.queuedTarget ?? null).toBeNull()
  })

  it.each<[string, (h: Harness) => void]>([
    ['shutdown', (h) => h.automatic.holdForegroundWork()],
    ['disposal', (h) => h.automatic.dispose()]
  ])('never runs a follow-up scheduled before %s', async (_, stop) => {
    const h = await focusedGameA()
    await h.automatic.handleNativeEvent(foreground(taskbar))
    stop(h)
    h.windowless.add(gameA.pid)
    const calls = h.native.calls.length

    await recheck(h)
    // Nor does a later ignored handoff start a new check while held.
    await h.automatic.handleNativeEvent(foreground(chromaShift))
    await recheck(h)

    expect(h.presenceChecks).toEqual([gameA.pid])
    expect(h.native.calls).toHaveLength(calls)
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
  })

  it('checks normally again after a held shutdown is released', async () => {
    const h = await focusedGameA()
    h.automatic.holdForegroundWork()
    h.automatic.releaseForegroundWork()
    h.windowless.add(gameA.pid)

    await h.automatic.handleNativeEvent(foreground(taskbar))

    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })
})

// Review of PR #137, findings 1 and 2: an answer that spans a newer transition
// or a helper exit belongs to superseded work.
describe('presence checks superseded by a transition or helper exit', () => {
  it('fails Resume, keeping the newer transition hold, when a transition begins during the check', async () => {
    const h = await focusedGameA()
    await h.automatic.suspendWrites()
    const pending = deferred()
    h.setPresence(() => pending.promise)
    const resuming = h.automatic.resumeCurrent(taskbar)
    await settle()
    await h.automatic.beginSystemTransition()
    const applies = h.native.applied.length
    pending.answer(false)

    await expect(resuming).rejects.toBeInstanceOf(SupersededPresenceCheckError)
    expect(h.native.applied).toHaveLength(applies)
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
    // Writes stay suspended, so completing the transition writes nothing either.
    await h.automatic.completeSystemTransition(true)
    expect(h.native.applied).toHaveLength(applies)
  })

  it('fails Resume when the helper exits during the check', async () => {
    const h = await focusedGameA()
    await h.automatic.suspendWrites()
    const pending = deferred()
    h.setPresence(() => pending.promise)
    const resuming = h.automatic.resumeCurrent(chromaShift)
    await settle()
    const applies = h.native.applied.length
    // The client rejects pending requests in the same turn it emits its exit.
    void h.automatic.handleNativeServiceExit()
    pending.fail(new Error('DisplayService exited (code=1, signal=null)'))

    await expect(resuming).rejects.toBeInstanceOf(SupersededPresenceCheckError)
    expect(h.native.applied).toHaveLength(applies)
    expect(h.logger.named('ForegroundWindowPresenceCheckFailed')).toEqual([])
  })

  it('fails a recovery start when the replacement helper exits during the check', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    const pending = deferred()
    h.setPresence(() => pending.promise)
    const starting = h.automatic.start(taskbar)
    await settle()
    void h.automatic.handleNativeServiceExit()
    pending.fail(new Error('DisplayService exited (code=1, signal=null)'))

    await expect(starting).rejects.toBeInstanceOf(SupersededPresenceCheckError)
    expect(h.automatic.enabled).toBe(false)
    expect(h.logger.named('AutomaticActivationDisabled')).toHaveLength(1)
  })

  it('still starts when only a display transition begins during the startup check', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    h.windowless.add(gameA.pid)
    const pending = deferred()
    h.setPresence(() => pending.promise)
    const starting = h.automatic.start(taskbar)
    await settle()
    await h.automatic.beginSystemTransition()
    pending.answer(false)

    await expect(starting).resolves.not.toBeNull()
    expect(h.automatic.enabled).toBe(true)
    expect(h.logger.named('RememberedApplicationCleared')).toHaveLength(1)
  })

  it.each<[string, (h: Harness, pending: ReturnType<typeof deferred>) => Promise<unknown>]>([
    [
      'a display transition',
      async (h, pending) => {
        await h.automatic.beginSystemTransition()
        pending.answer(false)
      }
    ],
    [
      'a helper exit',
      async (h, pending) => {
        void h.automatic.handleNativeServiceExit()
        pending.fail(new Error('DisplayService exited (code=1, signal=null)'))
      }
    ]
  ])('drops a foreground answer that spans %s', async (_, supersede) => {
    const h = await focusedGameA()
    const pending = deferred()
    h.setPresence(() => pending.promise)
    const ignored = h.automatic.handleNativeEvent(foreground(taskbar))
    await settle()
    await supersede(h, pending)

    await expect(ignored).resolves.toBeUndefined()
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
    expect(h.logger.named('ForegroundWindowPresenceCheckFailed')).toEqual([])
  })
})

// Review of PR #137, finding 3: ignored handoffs during startup keep their order.
describe('ignored handoffs buffered while activation starts', () => {
  async function restartWithBuffered(
    present: boolean,
    start: (h: Harness) => Promise<unknown>
  ): Promise<Harness> {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    const first = deferred()
    h.setPresence((pid) =>
      pid === gameA.pid ? first.promise : Promise.resolve(!h.windowless.has(pid))
    )
    const starting = start(h)
    await settle()
    // B takes the foreground and closes into the taskbar before startup finishes.
    await h.automatic.handleNativeEvent(foreground(gameB))
    await h.automatic.handleNativeEvent(foreground(taskbar))
    await h.automatic.handleNativeEvent(foreground(chromaShift))
    if (!present) h.windowless.add(gameB.pid)
    first.answer(false)
    await starting
    return h
  }

  it('checks B after startup applies it, and applies Default when B has closed', async () => {
    const h = await restartWithBuffered(false, (h) => h.automatic.start(taskbar))

    expect(h.presenceChecks).toEqual([gameA.pid, gameB.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({ pid: gameA.pid, origin: 'startup' }),
      expect.objectContaining({ pid: gameB.pid, origin: 'startup' })
    ])
  })

  it('keeps B after startup when it still has a window', async () => {
    const h = await restartWithBuffered(true, (h) => h.automatic.start(taskbar))

    expect(h.presenceChecks).toEqual([gameA.pid, gameB.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
  })

  it('does not check an app that a later buffered window replaced', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    await h.automatic.handleNativeEvent(foreground(taskbar))
    await h.automatic.handleNativeEvent(foreground(gameB))

    await h.automatic.start(gameB)

    expect(h.presenceChecks).toEqual([])
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
  })

  it('starts suspended without B when it closed into the taskbar, so Resume applies Default', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    await h.automatic.handleNativeEvent(foreground(gameB))
    await h.automatic.handleNativeEvent(foreground(taskbar))
    h.windowless.add(gameB.pid)

    await h.automatic.startSuspended(taskbar, { kind: 'automatic' }, target('game-a'))
    expect(h.presenceChecks).toEqual([gameB.pid])
    await h.automatic.resumeCurrent(taskbar)

    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })
})

// Re-review of PR #137, findings 4 and 5: the final buffered handoff gets the
// follow-up, and newer buffered work replaces a handoff whose check is pending.
describe('buffered handoff follow-up and newer buffered work', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function bufferedGameB(): Promise<Harness> {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    await h.automatic.handleNativeEvent(foreground(gameB))
    await h.automatic.handleNativeEvent(foreground(taskbar))
    return h
  }

  it('applies Default 500 ms after startup when B was still visible at its check', async () => {
    const h = await bufferedGameB()

    await h.automatic.start(gameB)
    expect(h.presenceChecks).toEqual([gameB.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
    h.windowless.add(gameB.pid)
    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS)
    await settle()
    await h.automatic.waitForIdle()

    expect(h.presenceChecks).toEqual([gameB.pid, gameB.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it('clears B 500 ms after a suspended start, so Resume applies Default', async () => {
    const h = await bufferedGameB()

    await h.automatic.startSuspended(taskbar, { kind: 'automatic' }, target('game-a'))
    h.windowless.add(gameB.pid)
    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS)
    await settle()
    // The follow-up, not Resume's own check, cleared B while writes were suspended.
    expect(h.presenceChecks).toEqual([gameB.pid, gameB.pid])
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({ pid: gameB.pid, origin: 'recheck' })
    ])
    await h.automatic.resumeCurrent(taskbar)

    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it('drops an absent answer for B when C was buffered during its check', async () => {
    const gameC: ForegroundApplication = { ...gameB, pid: 44, executable: 'GameC.exe' }
    const h = await bufferedGameB()
    const pending = deferred()
    h.setPresence((pid) =>
      pid === gameB.pid ? pending.promise : Promise.resolve(!h.windowless.has(pid))
    )
    const starting = h.automatic.start(gameB)
    await settle()
    expect(h.presenceChecks).toEqual([gameB.pid])
    const applies = h.native.applied.length

    await h.automatic.handleNativeEvent(foreground(gameC))
    pending.answer(false)
    await starting

    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
    // Exactly one apply, for C, and no Default in between.
    expect(h.native.applied.slice(applies).map((apply) => apply.settings.saturation)).toEqual([85])
    expect(h.automatic.state.currentTarget).toEqual(target('game-c'))
    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS)
    expect(h.presenceChecks).toEqual([gameB.pid])
  })
})

// Second re-review of PR #137, finding 3: a slow startup must not consume the
// only follow-up, and a confirmed quit refuses foreground-driven activation.
describe('follow-up during a slow startup', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function slowRestart(h: Harness): Promise<{
    starting: Promise<unknown>
    release: () => void
  }> {
    await h.automatic.handleNativeServiceExit()
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const getDisplays = h.native.getDisplays.bind(h.native)
    vi.spyOn(h.native, 'getDisplays').mockImplementationOnce(async () => {
      await held
      return getDisplays()
    })
    // A is still visible when the taskbar snapshot is checked.
    const starting = h.automatic.start(taskbar)
    await settle()
    expect(h.presenceChecks).toEqual([gameA.pid])
    return { starting, release }
  }

  it('runs the follow-up once startup finishes when it came due during the initial apply', async () => {
    const h = await focusedGameA()
    const { starting, release } = await slowRestart(h)

    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS)
    expect(h.presenceChecks).toEqual([gameA.pid])
    h.windowless.add(gameA.pid)
    release()
    await starting
    await settle()
    await h.automatic.waitForIdle()

    expect(h.presenceChecks).toEqual([gameA.pid, gameA.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it.each<[string, (h: Harness) => Promise<unknown>]>([
    ['a newer application', (h) => h.automatic.handleNativeEvent(foreground(gameB))],
    [
      'a display transition',
      // Its drain waits for the held startup apply, so only start it here.
      async (h) => void h.automatic.beginSystemTransition()
    ],
    ['a confirmed quit', async (h) => h.automatic.holdForegroundWork()]
  ])('drops a deferred follow-up superseded by %s', async (_, supersede) => {
    const h = await focusedGameA()
    const { starting, release } = await slowRestart(h)

    await vi.advanceTimersByTimeAsync(IGNORED_HANDOFF_RECHECK_MS)
    h.setPresence(() => Promise.resolve(true))
    await supersede(h)
    const checks = h.presenceChecks.length
    h.windowless.add(gameA.pid)
    h.setPresence((pid) => Promise.resolve(!h.windowless.has(pid)))
    release()
    await starting
    await settle()

    expect(h.presenceChecks).toHaveLength(checks)
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
  })
})

describe('foreground-driven activation after a confirmed quit', () => {
  it('refuses a foreground event without writing, then admits one after release', async () => {
    const h = await focusedGameA()
    h.automatic.holdForegroundWork()
    const calls = h.native.calls.length

    await h.automatic.handleNativeEvent(foreground(gameB))
    expect(h.native.calls).toHaveLength(calls)
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))
    expect(h.logger.named('ForegroundActivationRefused')).toEqual([
      expect.objectContaining({ origin: 'foreground', reason: 'quitConfirmed' })
    ])

    h.automatic.releaseForegroundWork()
    await h.automatic.handleNativeEvent(foreground(gameB))
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
  })

  it('applies the app refused during the hold once the user keeps running', async () => {
    const h = await focusedGameA()
    h.automatic.holdForegroundWork()
    await h.automatic.handleNativeEvent(foreground(gameB))
    expect(h.automatic.state.currentTarget).toEqual(target('game-a'))

    h.automatic.releaseForegroundWork()
    await settle()
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))

    // B is still open, so the next ignored handoff keeps it.
    await h.automatic.handleNativeEvent(foreground(taskbar))
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
  })

  it('applies Default after release when a held startup check cleared the app', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    const answer = deferred()
    h.setPresence(() => answer.promise)
    const starting = h.automatic.start(taskbar)
    await settle()

    h.automatic.holdForegroundWork()
    answer.answer(false)
    await starting
    await settle()
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([
      expect.objectContaining({ pid: gameA.pid, origin: 'startup' })
    ])
    expect(h.automatic.state.currentTarget).not.toEqual(target('default'))

    h.automatic.releaseForegroundWork()
    await settle()
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it('does not reapply on release when nothing was refused', async () => {
    const h = await focusedGameA()
    h.automatic.holdForegroundWork()
    const calls = h.native.calls.length

    h.automatic.releaseForegroundWork()
    await settle()

    expect(h.native.calls).toHaveLength(calls)
  })

  it('still restores Original settings while foreground work is held', async () => {
    const h = await focusedGameA()
    h.automatic.holdForegroundWork()

    const outcome = await h.automatic.restoreBaseline()

    expect(outcome.status).toBe('activated')
    expect(h.automatic.state.currentTarget).toEqual({ kind: 'baseline' })
  })

  it('never re-admits foreground work after disposal', async () => {
    const h = await focusedGameA()
    h.automatic.dispose()
    h.automatic.releaseForegroundWork()
    const calls = h.native.calls.length

    await h.automatic.handleNativeEvent(foreground(gameB))

    expect(h.native.calls).toHaveLength(calls)
    expect(h.logger.named('ForegroundActivationRefused')).toEqual([
      expect.objectContaining({ reason: 'disposed' })
    ])
  })
})
