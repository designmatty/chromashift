// #100: a foreground process the helper can't open (an elevated game, launcher
// or Task Manager) arrives without executable, path or monitor, because
// NativeJson omits null fields. It activates like any unmatched window.
import {
  JsonProfileRepository,
  createNeutralColorSettings,
  type ColorProfile,
  type ProfileConfigurationStorage
} from '@chromashift/core'
import { foregroundCurrentResultSchema, type NativeEvent } from '@chromashift/native-client'
import { describe, expect, it } from 'vitest'
import { ActivationCoordinator } from '@main/activation-coordinator.js'
import { AutomaticActivationController } from '@main/automatic-activation-controller.js'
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
function controller(): { automatic: AutomaticActivationController; logger: RecordingLogger } {
  const repository = new JsonProfileRepository(
    new MemoryStorage(
      JSON.stringify({
        schemaVersion: 2,
        profiles: [profile('default', 50), profile('game-a', 75, 'GameA.exe')],
        settings: { defaultProfileId: 'default' }
      })
    )
  )
  const logger = new RecordingLogger()
  const automatic = new AutomaticActivationController(
    repository,
    new ActivationCoordinator(repository, new FakeNativeDisplayPort(), logger),
    logger,
    () => false
  )
  return { automatic, logger }
}

// The application object exactly as the helper writes it for an unopenable process.
const unreadableJson = '{"pid":4242,"title":"Task Manager","windowClass":"TaskManagerWindow"}'
const event = (applicationJson: string): NativeEvent => ({
  event: 'foregroundApplicationChanged',
  data: JSON.parse(`{"application":${applicationJson}}`)
})
const gameA = event(
  '{"pid":42,"executable":"GameA.exe","path":"C:\\\\Games\\\\GameA.exe","title":"GameA","monitorDeviceName":"\\\\\\\\.\\\\DISPLAY1"}'
)
const rejected = (logger: RecordingLogger): StructuredLogEvent[] =>
  logger.events.filter((entry) => entry.eventName === 'ForegroundApplicationEventRejected')

describe('foreground process the helper cannot open', () => {
  it('switches from an application profile to Default instead of rejecting the event', async () => {
    const { automatic, logger } = controller()
    await automatic.start(null)
    await automatic.handleNativeEvent(gameA)
    expect(automatic.state.currentTarget).toEqual({ kind: 'profile', profileId: 'game-a' })

    const outcome = await automatic.handleNativeEvent(event(unreadableJson))

    expect(rejected(logger)).toEqual([])
    expect(outcome?.resolution?.reason).toBe('defaultProfile')
    expect(automatic.state.currentTarget).toEqual({ kind: 'profile', profileId: 'default' })
  })

  it('still matches an elevated game by its process name when the path is unreadable', async () => {
    const { automatic, logger } = controller()
    await automatic.start(null)

    await automatic.handleNativeEvent(event('{"pid":43,"executable":"GameA.exe","title":"GameA"}'))

    expect(rejected(logger)).toEqual([])
    expect(automatic.state.currentTarget).toEqual({ kind: 'profile', profileId: 'game-a' })
  })

  it('keeps a manual override', async () => {
    const { automatic, logger } = controller()
    await automatic.start(null)
    await automatic.selectManualProfile('game-a')

    await automatic.handleNativeEvent(event(unreadableJson))

    expect(rejected(logger)).toEqual([])
    expect(automatic.state.mode).toMatchObject({ kind: 'manual', profileId: 'game-a' })
    expect(automatic.state.currentTarget).toEqual({ kind: 'profile', profileId: 'game-a' })
  })

  it('starts on Default from the foreground.current snapshot', async () => {
    const { automatic } = controller()
    const { application } = foregroundCurrentResultSchema.parse(
      JSON.parse(`{"application":${unreadableJson}}`)
    )

    const outcome = await automatic.start(application)

    expect(outcome?.resolution?.reason).toBe('defaultProfile')
    expect(automatic.state.currentTarget).toEqual({ kind: 'profile', profileId: 'default' })
  })
})
