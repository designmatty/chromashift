import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeClient, NativeServiceError, NativeServiceCompatibilityError } from './client.js'

const fakeServicePath = fileURLToPath(
  new URL('./test-fixtures/fake-display-service.mjs', import.meta.url)
)

let client: NativeClient | undefined

function createClient(requestTimeoutMs = 500): NativeClient {
  client = new NativeClient({
    executablePath: process.execPath,
    executableArguments: [fakeServicePath],
    requestTimeoutMs,
    startupTimeoutMs: 1_000
  })
  return client
}

afterEach(async () => {
  await client?.stop()
  client = undefined
})

describe('NativeClient activation command surface', () => {
  it('arms the watchdog before completing health negotiation', async () => {
    client = new NativeClient({
      executablePath: process.execPath,
      executableArguments: [fakeServicePath, '--watchdog-needs-heartbeat'],
      requestTimeoutMs: 500,
      startupTimeoutMs: 1_000
    })
    await expect(client.start()).resolves.toMatchObject({ protocolVersion: 2 })
    await expect(client.getServiceHealth()).resolves.toMatchObject({ watchdogArmed: true })
    await expect(client.captureBaseline('display:test')).resolves.toMatchObject({
      state: 'captured'
    })
  })

  it('blocks every mutating command before negotiation and after a version mismatch', async () => {
    client = new NativeClient({
      executablePath: process.execPath,
      executableArguments: [fakeServicePath, '--protocol-v1'],
      requestTimeoutMs: 500,
      startupTimeoutMs: 1_000
    })
    const native = client
    const assertBlocked = async () => {
      for (const command of [
        'baseline.capture',
        'display.apply',
        'display.restore',
        'baseline.restore',
        'baseline.restoreAll',
        'display.topology.refresh',
        'service.shutdown'
      ])
        await expect(native.request(command, { displayId: 'display:test' })).rejects.toThrow(
          'handshake has not succeeded'
        )
      expect(native.potentialBaselineDisplayIds).toEqual([])
    }
    await assertBlocked()
    const starting = native.start()
    await assertBlocked()
    await expect(starting).rejects.toThrow('health/version handshake')
    await expect(starting).rejects.toBeInstanceOf(NativeServiceCompatibilityError)
    await assertBlocked()
  })

  it('sends validated state, capture, apply, and restore requests', async () => {
    const native = createClient()
    await native.start()

    await expect(native.getServiceHealth()).resolves.toMatchObject({
      status: 'healthy',
      protocolVersion: 2,
      baselineCount: 0,
      watchdogArmed: true
    })

    const state = await native.getDisplayState('display:test')
    expect(state.provider).toBe('windows')
    if (state.provider === 'windows') {
      expect(state.gammaRamp.red).toHaveLength(256)
    }

    await expect(native.captureBaseline('display:test')).resolves.toMatchObject({
      displayId: 'display:test',
      state: 'captured'
    })
    expect(native.potentialBaselineDisplayIds).toEqual(['display:test'])
    await expect(
      native.applyDisplaySettings('display:test', { gamma: 1.1, saturation: 75 })
    ).resolves.toMatchObject({
      displayId: 'display:test',
      applied: { gammaRampHash: 'applied-hash', saturation: 47 }
    })
    await expect(native.restoreDisplay('display:test')).resolves.toMatchObject({
      displayId: 'display:test',
      restored: true
    })
    expect(native.potentialBaselineDisplayIds).toEqual([])
    await expect(native.restoreAllBaselines()).resolves.toMatchObject({
      displays: [
        { displayId: 'display:test', restored: true },
        { displayId: 'display:missing', restored: false, reason: 'baselineNotCaptured' }
      ]
    })
    await expect(native.refreshDisplayTopology()).resolves.toEqual({
      generation: 1,
      displays: [],
      capabilityReports: [],
      baselines: [
        {
          displayId: 'display:test',
          state: 'connected',
          ownership: 'validated'
        }
      ]
    })
  })

  it('asks whether a process still has an application window', async () => {
    const native = createClient()
    await native.start()

    await expect(native.isApplicationWindowPresent(42)).resolves.toBe(true)
    await expect(native.isApplicationWindowPresent(7)).resolves.toBe(false)
    await expect(native.isApplicationWindowPresent(0)).rejects.toThrow()
    await expect(native.isApplicationWindowPresent(404)).rejects.toThrow()
  })

  it('rejects invalid arguments and malformed success results', async () => {
    const native = createClient()
    await native.start()

    await expect(native.applyDisplaySettings('display:test', { saturation: 101 })).rejects.toThrow()
    await expect(native.getDisplayState('display:malformed')).rejects.toThrow()
  })

  it('preserves native error metadata in a structured error', async () => {
    const native = createClient()
    await native.start()

    const request = native.request('test.error')
    await expect(request).rejects.toBeInstanceOf(NativeServiceError)
    await expect(request).rejects.toMatchObject({
      code: 'TEST_NATIVE_ERROR',
      command: 'test.error',
      nativeMessage: 'Native test failure'
    })
  })

  it('forwards unsolicited native events', async () => {
    const native = createClient()
    await native.start()
    const eventReceived = once(native, 'event')

    await native.request('test.event')

    await expect(eventReceived).resolves.toMatchObject([
      {
        event: 'foregroundApplicationChanged',
        data: { application: { executable: 'game.exe' } }
      }
    ])
  })

  it('forwards native display-topology signals', async () => {
    const native = createClient()
    await native.start()
    const eventReceived = once(native, 'event')

    await native.request('test.topology-event')

    await expect(eventReceived).resolves.toEqual([
      {
        event: 'displayTopologyChanged',
        data: { reason: 'displaySettingsChanged' }
      }
    ])
  })

  it('times out unanswered requests and remains usable', async () => {
    const native = createClient(50)
    await native.start()

    await expect(native.request('test.timeout')).rejects.toThrow(
      'DisplayService request timed out: test.timeout'
    )
    await expect(native.getSystemInfo()).resolves.toMatchObject({ protocolVersion: 2 })
  })

  it('cleans up the child process after a startup timeout', async () => {
    client = new NativeClient({
      executablePath: process.execPath,
      executableArguments: [fakeServicePath, '--no-ready'],
      requestTimeoutMs: 50,
      startupTimeoutMs: 50
    })

    await expect(client.start()).rejects.toThrow('DisplayService did not announce readiness')
    expect(client.running).toBe(false)
  })

  it('rejects pending requests when the native process exits', async () => {
    const native = createClient()
    await native.start()
    const exited = once(native, 'exit')

    await expect(native.request('test.exit')).rejects.toThrow('DisplayService exited')
    await expect(exited).resolves.toEqual([23, null])
    expect(native.running).toBe(false)
  })

  it('keeps heartbeats running when shutdown restoration fails so exit can be retried', async () => {
    client = new NativeClient({
      executablePath: process.execPath,
      executableArguments: [fakeServicePath, '--shutdown-error-once'],
      requestTimeoutMs: 500,
      startupTimeoutMs: 1_000,
      heartbeatIntervalMs: 20
    })
    await client.start()
    await client.captureBaseline('display:test')

    await expect(client.stop()).rejects.toMatchObject({
      code: 'BASELINE_RESTORE_FAILED',
      command: 'service.shutdown'
    })
    expect(client.running).toBe(true)
    expect(client.potentialBaselineDisplayIds).toEqual(['display:test'])

    await new Promise((resolve) => setTimeout(resolve, 60))
    const heartbeatResult = await client.request('test.heartbeat-count')
    expect(heartbeatResult).toEqual({ heartbeatCount: expect.any(Number) })
    expect((heartbeatResult as { heartbeatCount: number }).heartbeatCount).toBeGreaterThanOrEqual(2)

    await expect(client.stop()).resolves.toBeUndefined()
    expect(client.potentialBaselineDisplayIds).toEqual([])
    expect(client.running).toBe(false)
  })

  it('releases client ownership when shutdown discards a disconnected baseline', async () => {
    client = new NativeClient({
      executablePath: process.execPath,
      executableArguments: [fakeServicePath, '--discard-disconnected-on-shutdown'],
      requestTimeoutMs: 500,
      startupTimeoutMs: 1_000
    })
    await client.start()
    await client.captureBaseline('display:test')

    await expect(client.stop()).resolves.toBeUndefined()
    expect(client.potentialBaselineDisplayIds).toEqual([])
    expect(client.running).toBe(false)
  })
})
