// #135: an ignored foreground (ChromaShift or a shell surface) keeps the
// remembered application only while that application still has a window.
import {
  JsonProfileRepository,
  createNeutralColorSettings,
  type ColorProfile,
  type ProfileConfigurationStorage
} from '@chromashift/core'
import type { ForegroundApplication, NativeEvent } from '@chromashift/native-client'
import { describe, expect, it } from 'vitest'
import { ActivationCoordinator } from '@main/activation-coordinator.js'
import {
  AutomaticActivationController,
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
const gameC: ForegroundApplication = {
  pid: 44,
  executable: 'GameC.exe',
  path: 'E:\\Games\\GameC.exe',
  title: 'GameC',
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
  return {
    automatic,
    native,
    logger,
    windowless,
    presenceChecks,
    setPresence: (next) => {
      check = next
    }
  }
}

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

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve))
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
    // A later ignored event checks again and resolves when A has closed.
    h.windowless.add(gameA.pid)
    h.setPresence((pid) => Promise.resolve(!h.windowless.has(pid)))
    await h.automatic.handleNativeEvent(foreground(taskbar))
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it('lets a newer foreground event win over an in-flight presence check', async () => {
    const h = await focusedGameA()
    const pending = deferred()
    h.setPresence(() => pending.promise)

    const ignored = h.automatic.handleNativeEvent(foreground(taskbar))
    await h.automatic.handleNativeEvent(foreground(gameB))
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))
    const writes = h.native.calls.length
    pending.answer(false)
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

  it('checks a buffered app followed by an ignored handoff, and skips superseded handoffs', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    // Ignored handoff followed by a newer app does not trigger a presence check.
    await h.automatic.handleNativeEvent(foreground(taskbar))
    await h.automatic.handleNativeEvent(foreground(gameB))
    await h.automatic.start(gameB)
    expect(h.presenceChecks).toEqual([])
    expect(h.automatic.state.currentTarget).toEqual(target('game-b'))

    // Buffered app followed by an ignored handoff checks that app after draining.
    await h.automatic.handleNativeServiceExit()
    await h.automatic.handleNativeEvent(foreground(gameB))
    await h.automatic.handleNativeEvent(foreground(taskbar))
    h.windowless.add(gameB.pid)
    await h.automatic.start(gameB)
    expect(h.presenceChecks).toEqual([gameB.pid])
    expect(h.automatic.state.currentTarget).toEqual(target('default'))
  })

  it('drops an absent buffered handoff answer when a newer app arrives during its check', async () => {
    const h = await focusedGameA()
    await h.automatic.handleNativeServiceExit()
    await h.automatic.handleNativeEvent(foreground(gameB))
    await h.automatic.handleNativeEvent(foreground(taskbar))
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
    expect(h.native.applied.slice(applies).map((apply) => apply.settings.saturation)).toEqual([85])
    expect(h.automatic.state.currentTarget).toEqual(target('game-c'))
  })

  it('starts suspended without a buffered app that closed into the taskbar', async () => {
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

describe('superseded presence checks (#135)', () => {
  it('fails Resume without releasing the transition hold when a transition begins during the check', async () => {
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
    ],
    [
      'disposal',
      async (h, pending) => {
        h.automatic.dispose()
        pending.answer(false)
      }
    ]
  ])('drops a foreground answer that spans %s', async (_, supersede) => {
    const h = await focusedGameA()
    const pending = deferred()
    h.setPresence(() => pending.promise)
    const ignored = h.automatic.handleNativeEvent(foreground(taskbar))
    await settle()
    const writes = h.native.calls.length

    await supersede(h, pending)

    await expect(ignored).resolves.toBeUndefined()
    expect(h.native.calls).toHaveLength(writes)
    expect(h.logger.named('RememberedApplicationCleared')).toEqual([])
    expect(h.logger.named('ForegroundWindowPresenceCheckFailed')).toEqual([])
  })
})
