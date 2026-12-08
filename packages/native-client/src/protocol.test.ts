import { readFileSync } from 'node:fs'
import { displaySettingsSchema } from './protocol.js'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  baselineCaptureResultSchema,
  displayApplyRequestSchema,
  displayApplyResultSchema,
  displaySchema,
  displayRestoreResultSchema,
  displayStateSchema,
  foregroundCurrentResultSchema,
  foregroundApplicationChangedDataSchema,
  foregroundApplicationsResultSchema,
  nativeMessageSchema,
  nativeRequestSchema,
  restoreAllResultSchema,
  systemInfoSchema,
  type Display,
  type ForegroundApplication
} from './protocol.js'

describe('native protocol', () => {
  it.each([undefined, null, 'Shell_TrayWnd'])(
    'accepts optional windowClass %s on foreground snapshots and events',
    (windowClass) => {
      const application = {
        pid: 42,
        executable: 'explorer.exe',
        path: 'C:\\Windows\\explorer.exe',
        title: '',
        monitorDeviceName: null,
        ...(windowClass === undefined ? {} : { windowClass })
      }
      expect(foregroundCurrentResultSchema.parse({ application }).application).toEqual(application)
      expect(foregroundApplicationChangedDataSchema.parse({ application }).application).toEqual(
        application
      )
      expect(
        foregroundApplicationsResultSchema.parse({ applications: [application] }).applications
      ).toEqual([application])
    }
  )
  // #100: NativeJson omits null fields, so an unreadable process (elevated game,
  // launcher or Task Manager) arrives without executable, path or monitor.
  describe('foreground application from a process the helper cannot open', () => {
    const unreadable = '{"pid":4242,"title":"Task Manager","windowClass":"TaskManagerWindow"}'
    const readable =
      '{"pid":42,"executable":"example.exe","path":"C:\\\\Example\\\\example.exe","title":"Example"}'
    const parsedUnreadable = {
      pid: 4242,
      executable: null,
      path: null,
      title: 'Task Manager',
      monitorDeviceName: null,
      windowClass: 'TaskManagerWindow'
    }

    it('parses the changed event with the omitted fields as null', () => {
      const event = nativeMessageSchema.parse(
        JSON.parse(`{"event":"foregroundApplicationChanged","data":{"application":${unreadable}}}`)
      )
      expect('event' in event && foregroundApplicationChangedDataSchema.parse(event.data)).toEqual({
        application: parsedUnreadable
      })
    })

    it('parses the current snapshot with the omitted fields as null', () => {
      expect(
        foregroundCurrentResultSchema.parse(JSON.parse(`{"application":${unreadable}}`))
      ).toEqual({ application: parsedUnreadable })
      expect(foregroundCurrentResultSchema.parse(JSON.parse('{"application":null}'))).toEqual({
        application: null
      })
    })

    it('parses a current snapshot with no foreground window, written as an empty result', () => {
      expect(foregroundCurrentResultSchema.parse(JSON.parse('{}'))).toEqual({ application: null })
    })

    it('still requires the application on the change event', () => {
      expect(() => foregroundApplicationChangedDataSchema.parse({})).toThrow()
    })

    it('keeps the other entries of the running-application list', () => {
      const { applications } = foregroundApplicationsResultSchema.parse(
        JSON.parse(`{"applications":[${readable},${unreadable}]}`)
      )
      expect(applications).toEqual([
        {
          pid: 42,
          executable: 'example.exe',
          path: 'C:\\Example\\example.exe',
          title: 'Example',
          monitorDeviceName: null
        },
        parsedUnreadable
      ])
    })

    it('keeps the parsed nullable types', () => {
      expectTypeOf<ForegroundApplication['executable']>().toEqualTypeOf<string | null>()
      expectTypeOf<ForegroundApplication['path']>().toEqualTypeOf<string | null>()
      expectTypeOf<ForegroundApplication['monitorDeviceName']>().toEqualTypeOf<string | null>()
      expectTypeOf<Display['manufacturer']>().toEqualTypeOf<string | null>()
      expectTypeOf<Display['productCode']>().toEqualTypeOf<string | null>()
      expectTypeOf<Display['serialNumber']>().toEqualTypeOf<string | null>()
    })

    it('still rejects a missing required field', () => {
      expect(
        foregroundApplicationChangedDataSchema.safeParse(JSON.parse('{"application":{"pid":1}}'))
          .success
      ).toBe(false)
    })
  })

  it('reads a display without EDID identity fields as null', () => {
    const display = displaySchema.parse(
      JSON.parse(
        '{"id":"display:one","physicalId":"display:one","name":"Panel",' +
          '"windowsDisplayName":"\\\\\\\\.\\\\DISPLAY1","monitorDevicePath":"monitor-path",' +
          '"adapter":{"id":"adapter","name":"GPU","vendor":"amd","deviceId":"device"},' +
          '"connection":"Internal","primary":true,"hdr":false,"advancedColorSupported":false,' +
          '"bitsPerColorChannel":8,"refreshRate":60}'
      )
    )
    expect(display).toMatchObject({
      windowsDisplayName: '\\\\.\\DISPLAY1',
      manufacturer: null,
      productCode: null,
      serialNumber: null
    })
  })

  it('accepts the additive capture color mode and older captures without it', () => {
    const capture = { displayId: 'display:one', state: 'captured', gammaRampHash: 'original' }
    expect(baselineCaptureResultSchema.parse(capture)).toEqual(capture)
    for (const colorMode of ['sdr', 'hdr'])
      expect(baselineCaptureResultSchema.parse({ ...capture, colorMode })).toEqual({
        ...capture,
        colorMode
      })
    expect(baselineCaptureResultSchema.safeParse({ ...capture, colorMode: 'wide' }).success).toBe(
      false
    )
  })

  it('validates accepted gamma and a baseline-bound learned limit in protocol v2', () => {
    const result = {
      displayId: 'display:one',
      settings: { brightness: 50, gamma: 1.85 },
      applied: { gamma: 1.85, gammaRampHash: 'accepted' },
      learnedGammaLimit: {
        end: 'max',
        value: 1.85,
        brightness: 50,
        colorMode: 'sdr',
        baselineHash: 'original'
      }
    }
    expect(displayApplyResultSchema.parse(result)).toEqual(result)
    expect(displayApplyResultSchema.safeParse({ ...result, applied: { gamma: 2 } }).success).toBe(
      false
    )
    for (const change of [
      { end: 'min' },
      { value: 2.9 },
      { brightness: -1 },
      { colorMode: 'hdr' },
      { baselineHash: '' }
    ])
      expect(
        displayApplyResultSchema.safeParse({
          ...result,
          learnedGammaLimit: { ...result.learnedGammaLimit, ...change }
        }).success
      ).toBe(false)
  })
  it('keeps endpoint and physical display identities distinct', () => {
    expect(
      displaySchema.parse({
        id: 'display:endpoint',
        physicalId: 'display:physical',
        name: 'Panel',
        windowsDisplayName: '\\\\.\\DISPLAY1',
        monitorDevicePath: 'monitor-path',
        manufacturer: 'SAM',
        productCode: '75CB',
        serialNumber: 'HNAY301023',
        adapter: { id: 'adapter', name: 'GPU', vendor: 'nvidia', deviceId: 'device' },
        connection: 'DisplayPort',
        primary: true,
        hdr: false,
        advancedColorSupported: true,
        bitsPerColorChannel: 10,
        refreshRate: 360
      })
    ).toMatchObject({ id: 'display:endpoint', physicalId: 'display:physical' })
  })

  it('accepts a request with structured parameters', () => {
    expect(
      nativeRequestSchema.parse({
        id: '42',
        command: 'display.apply',
        params: { displayId: 'abc', settings: { gamma: 1.15 } }
      })
    ).toMatchObject({ id: '42', command: 'display.apply' })
  })

  it('rejects malformed response envelopes', () => {
    expect(nativeMessageSchema.safeParse({ id: '42', ok: false, error: null }).success).toBe(false)
  })

  it('accepts unavailable AMD diagnostics with omitted version fields', () => {
    const info = systemInfoSchema.parse({
      protocolVersion: 2,
      serviceVersion: '1.0.0',
      operatingSystem: 'Windows',
      processId: 42,
      providers: {
        amd: {
          libraryAvailable: false,
          initialized: false,
          displayCount: 0,
          runtimeValidation: 'ADLX is unavailable.',
          error: 'Unable to load amdadlx64.dll'
        }
      }
    })

    expect(info.providers.amd.version).toBeUndefined()
    expect(info.providers.amd.fullVersion).toBeUndefined()
  })

  it('validates resolved foreground application details', () => {
    expect(
      foregroundCurrentResultSchema.parse({
        application: {
          pid: 42,
          executable: 'example.exe',
          path: 'C:\\Example\\example.exe',
          title: 'Example',
          monitorDeviceName: '\\\\.\\DISPLAY1'
        }
      }).application?.executable
    ).toBe('example.exe')
  })

  it('validates visible top-level application results', () => {
    expect(
      foregroundApplicationsResultSchema.parse({
        applications: [
          {
            pid: 42,
            executable: 'example.exe',
            path: 'C:\\Example\\example.exe',
            title: 'Example',
            monitorDeviceName: '\\\\.\\DISPLAY1'
          }
        ]
      }).applications
    ).toHaveLength(1)
  })

  it('validates product-level display settings before they cross the native boundary', () => {
    expect(
      displayApplyRequestSchema.parse({
        displayId: 'display:abc',
        settings: { brightness: 50, gamma: 1.15, saturation: 75 }
      })
    ).toEqual({
      displayId: 'display:abc',
      settings: { brightness: 50, gamma: 1.15, saturation: 75 }
    })

    expect(
      displayApplyRequestSchema.safeParse({
        displayId: 'display:abc',
        settings: { saturation: 101 }
      }).success
    ).toBe(false)
    expect(
      displayApplyRequestSchema.parse({
        displayId: 'display:abc',
        settings: { gamma: 2.8 }
      }).settings.gamma
    ).toBe(2.8)
    expect(
      displayApplyRequestSchema.safeParse({
        displayId: 'display:abc',
        settings: { gamma: 2.81 }
      }).success
    ).toBe(false)
    expect(
      displayApplyRequestSchema.safeParse({
        displayId: 'display:abc',
        settings: { brightness: 100, gamma: 2.31 }
      }).success
    ).toBe(false)
    expect(
      displayApplyRequestSchema.parse({
        displayId: 'display:abc',
        settings: { brightness: 100, gamma: 2.3 }
      }).settings.gamma
    ).toBe(2.3)
  })

  it('validates Windows and AMD display state results', () => {
    const channel = Array.from({ length: 256 }, (_, index) => index * 257)
    expect(
      displayStateSchema.parse({
        displayId: 'display:windows',
        provider: 'windows',
        gammaRamp: { red: channel, green: channel, blue: channel },
        gammaRampHash: 'hash'
      }).provider
    ).toBe('windows')

    expect(
      displayStateSchema.parse({
        displayId: 'display:amd',
        provider: 'amd',
        brightness: 10,
        saturation: 20
      }).provider
    ).toBe('amd')
  })

  it('requires explicit outcomes for per-display and restore-all results', () => {
    expect(
      displayRestoreResultSchema.safeParse({
        displayId: 'display:abc',
        restored: false
      }).success
    ).toBe(false)

    expect(
      restoreAllResultSchema.parse({
        displays: [
          { displayId: 'display:abc', restored: true, gammaRampHash: 'hash' },
          { displayId: 'display:def', restored: false, error: 'restore failed' },
          { displayId: 'display:hdr', restored: false, reason: 'hdrActive' },
          {
            displayId: 'display:gone',
            restored: false,
            reason: 'displayDisconnected',
            discarded: true
          },
          {
            displayId: 'display:unsafe',
            restored: false,
            code: 'HDR_UNSAFE',
            error: 'restore deferred'
          }
        ]
      }).displays
    ).toHaveLength(5)
  })
})

const envelopeFixture = JSON.parse(
  readFileSync(new URL('../../../fixtures/gamma-envelope.json', import.meta.url), 'utf8')
) as Array<{
  brightness: number
  min: number
  max: number
  tests: Array<{ gamma: number; accepted: boolean }>
}>

describe('shared gamma envelope fixture', () => {
  it.each(envelopeFixture)('agrees at brightness $brightness', (row) => {
    for (const sample of row.tests)
      expect(
        displaySettingsSchema.safeParse({ brightness: row.brightness, gamma: sample.gamma }).success
      ).toBe(sample.accepted)
  })
})
