import { z } from 'zod'

export const PROTOCOL_VERSION = 2

export const displayIdSchema = z.string().startsWith('display:')

const normalizedColorValueSchema = z.number().finite().min(0).max(100)

export const displaySettingsSchema = z
  .object({
    brightness: normalizedColorValueSchema.optional(),
    contrast: normalizedColorValueSchema.optional(),
    gamma: z.number().finite().min(0.3).max(2.8).optional(),
    saturation: normalizedColorValueSchema.optional(),
    hue: normalizedColorValueSchema.optional(),
    colorTemperature: normalizedColorValueSchema.optional()
  })
  .strict()
  .superRefine((settings, context) => {
    if (settings.gamma === undefined) return
    const brightness = settings.brightness ?? 50
    const min = brightness < 7 ? 0.5 : brightness < 30 ? 0.4 : 0.3
    const max =
      brightness < 87
        ? 2.8
        : brightness < 90
          ? 2.7
          : brightness < 92
            ? 2.6
            : brightness < 97
              ? 2.5
              : brightness < 100
                ? 2.4
                : 2.3
    if (settings.gamma < min || settings.gamma > max) {
      context.addIssue({
        code: 'custom',
        message: `Gamma must be between ${min} and ${max} at ${brightness}% brightness.`,
        path: ['gamma']
      })
    }
  })

export const displayRequestSchema = z
  .object({
    displayId: displayIdSchema
  })
  .strict()

export const foregroundWindowPresentRequestSchema = z
  .object({
    pid: z.number().int().positive()
  })
  .strict()

export const displayApplyRequestSchema = z
  .object({
    displayId: displayIdSchema,
    settings: displaySettingsSchema
  })
  .strict()

export const nativeRequestSchema = z.object({
  id: z.string().min(1),
  command: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional()
})

export const nativeSuccessResponseSchema = z.object({
  id: z.string().min(1),
  ok: z.literal(true),
  result: z.unknown()
})

export const nativeErrorResponseSchema = z.object({
  id: z.string().min(1),
  ok: z.literal(false),
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1)
  })
})

export const nativeResponseSchema = z.discriminatedUnion('ok', [
  nativeSuccessResponseSchema,
  nativeErrorResponseSchema
])

export const nativeEventSchema = z.object({
  event: z.string().min(1),
  data: z.unknown()
})

export const nativeMessageSchema = z.union([nativeResponseSchema, nativeEventSchema])

export const systemInfoSchema = z.object({
  protocolVersion: z.number().int(),
  serviceVersion: z.string(),
  operatingSystem: z.string(),
  processId: z.number().int().positive(),
  providers: z.object({
    amd: z.object({
      libraryAvailable: z.boolean(),
      initialized: z.boolean(),
      version: z.string().nullable().optional(),
      fullVersion: z.number().int().nonnegative().nullable().optional(),
      displayCount: z.number().int().nonnegative(),
      runtimeValidation: z.string(),
      error: z.string().nullable().optional()
    })
  })
})

export const serviceHealthSchema = z.object({
  status: z.literal('healthy'),
  protocolVersion: z.number().int(),
  serviceVersion: z.string().min(1),
  processId: z.number().int().positive(),
  serviceInstanceId: z.string().uuid(),
  baselineOwnerId: z.string().uuid(),
  baselineCount: z.number().int().nonnegative(),
  watchdogArmed: z.boolean()
})

export const heartbeatResultSchema = z.object({
  receivedAtUtc: z.string().min(1)
})

// The helper omits null fields when it serializes (`NativeJson`), so a field
// that C# declares nullable may be absent. Read absence as null; the parsed
// type stays `string | null`.
const omittedNullableString = () => z.string().nullable().default(null)

export const foregroundApplicationSchema = z.object({
  pid: z.number().int().positive(),
  // Null when the helper can't open the process, such as an elevated game.
  executable: omittedNullableString(),
  path: omittedNullableString(),
  title: z.string(),
  monitorDeviceName: omittedNullableString(),
  windowClass: z.string().nullable().optional()
})

export const foregroundCurrentResultSchema = z.object({
  // With no foreground window the helper's null is omitted and the result is `{}`.
  application: foregroundApplicationSchema.nullable().default(null)
})

export const foregroundWindowPresentResultSchema = z.object({
  present: z.boolean()
})

export const foregroundApplicationsResultSchema = z.object({
  applications: z.array(foregroundApplicationSchema)
})

export const foregroundApplicationChangedDataSchema = z.object({
  application: foregroundApplicationSchema
})

export const displayTopologyChangedDataSchema = z.object({
  reason: z.literal('displaySettingsChanged')
})

export const displayAdapterSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  vendor: z.enum(['nvidia', 'amd', 'intel', 'unknown']),
  deviceId: z.string()
})

export const displaySchema = z.object({
  id: displayIdSchema,
  physicalId: displayIdSchema.optional(),
  endpointIds: z.array(displayIdSchema).min(1).optional(),
  name: z.string().min(1),
  windowsDisplayName: z.string().min(1),
  monitorDevicePath: z.string().min(1),
  manufacturer: omittedNullableString(),
  productCode: omittedNullableString(),
  // Null when the EDID has no serial number.
  serialNumber: omittedNullableString(),
  adapter: displayAdapterSchema,
  connection: z.string().min(1),
  primary: z.boolean(),
  hdr: z.boolean(),
  advancedColorSupported: z.boolean(),
  bitsPerColorChannel: z.number().int().nonnegative(),
  refreshRate: z.number().nonnegative()
})

export const displayListResultSchema = z.object({
  displays: z.array(displaySchema)
})

export const capabilitySchema = z.object({
  supported: z.boolean(),
  provider: z.enum(['windows', 'nvidia', 'amd', 'intel', 'unknown']),
  min: z.number().nullable().optional(),
  max: z.number().nullable().optional(),
  default: z.number().nullable().optional(),
  reason: z.string().nullable().optional()
})

export const displayCapabilitiesSchema = z.object({
  brightness: capabilitySchema,
  contrast: capabilitySchema,
  gamma: capabilitySchema,
  saturation: capabilitySchema,
  hue: capabilitySchema,
  colorTemperature: capabilitySchema
})

export const providerControlStateSchema = z.object({
  supported: z.boolean(),
  current: z.number().int().nullable().optional(),
  min: z.number().int().nullable().optional(),
  max: z.number().int().nullable().optional(),
  default: z.number().int().nullable().optional(),
  reason: z.string().nullable().optional()
})

export const nativeDisplayStateSchema = z.object({
  nvidia: z.object({
    saturation: providerControlStateSchema,
    hue: providerControlStateSchema
  }),
  amd: z.object({
    brightness: providerControlStateSchema,
    contrast: providerControlStateSchema,
    saturation: providerControlStateSchema,
    hue: providerControlStateSchema,
    colorTemperature: providerControlStateSchema
  })
})

export const displayCapabilitiesResultSchema = z.object({
  displayId: displayIdSchema,
  capabilities: displayCapabilitiesSchema,
  nativeState: nativeDisplayStateSchema
})

export const baselineTopologyValidationSchema = z.object({
  displayId: displayIdSchema,
  state: z.enum(['connected', 'disconnected']),
  ownership: z.enum(['validated', 'providerChanged', 'notConnected'])
})

export const displayTopologyRefreshResultSchema = z.object({
  generation: z.number().int().positive(),
  displays: z.array(displaySchema),
  capabilityReports: z.array(displayCapabilitiesResultSchema),
  baselines: z.array(baselineTopologyValidationSchema)
})

const gammaRampChannelSchema = z.array(z.number().int().min(0).max(65_535)).length(256)

export const gammaRampSchema = z.object({
  red: gammaRampChannelSchema,
  green: gammaRampChannelSchema,
  blue: gammaRampChannelSchema
})

export const windowsDisplayStateSchema = z.object({
  displayId: displayIdSchema,
  provider: z.literal('windows'),
  gammaRamp: gammaRampSchema,
  gammaRampHash: z.string().min(1)
})

export const amdDisplayStateSchema = z.object({
  displayId: displayIdSchema,
  provider: z.literal('amd'),
  gammaRampHash: z.string().min(1).optional(),
  brightness: z.number().int().optional(),
  contrast: z.number().int().optional(),
  saturation: z.number().int().optional(),
  hue: z.number().int().optional(),
  colorTemperature: z.number().int().optional()
})

export const displayStateSchema = z.discriminatedUnion('provider', [
  windowsDisplayStateSchema,
  amdDisplayStateSchema
])

export const baselineCaptureResultSchema = z.object({
  displayId: displayIdSchema,
  state: z.enum(['captured', 'alreadyCaptured']),
  /** Additive in protocol v2: the color mode when the baseline was captured. */
  colorMode: z.enum(['sdr', 'hdr']).optional(),
  gammaRampHash: z.string().min(1).optional(),
  nvidiaSaturation: z.number().int().optional(),
  nvidiaHue: z.number().int().optional(),
  amdBrightness: z.number().int().optional(),
  amdContrast: z.number().int().optional(),
  amdSaturation: z.number().int().optional(),
  amdHue: z.number().int().optional(),
  amdColorTemperature: z.number().int().optional()
})

export const displayApplyResultSchema = z
  .object({
    displayId: displayIdSchema,
    settings: displaySettingsSchema,
    learnedGammaLimit: z
      .object({
        end: z.enum(['min', 'max']),
        value: z.number().finite().min(0.3).max(2.8),
        brightness: normalizedColorValueSchema,
        colorMode: z.literal('sdr'),
        baselineHash: z.string().min(1)
      })
      .strict()
      .superRefine((limit, context) => {
        if ((limit.end === 'min' && limit.value > 1) || (limit.end === 'max' && limit.value < 1))
          context.addIssue({ code: 'custom', message: 'A learned limit must include neutral.' })
      })
      .optional(),
    applied: z.object({
      gammaRampHash: z.string().min(1).optional(),
      gamma: z.number().finite().min(0.3).max(2.8).optional(),
      brightness: z.number().int().optional(),
      contrast: z.number().int().optional(),
      saturation: z.number().int().optional(),
      hue: z.number().int().optional(),
      colorTemperature: z.number().int().optional()
    })
  })
  .superRefine((result, context) => {
    const limit = result.learnedGammaLimit
    if (limit === undefined) return
    if (
      result.applied.gamma !== limit.value ||
      result.settings.gamma !== limit.value ||
      (result.settings.brightness ?? 50) !== limit.brightness ||
      !displaySettingsSchema.safeParse({ brightness: limit.brightness, gamma: limit.value }).success
    )
      context.addIssue({
        code: 'custom',
        message: 'A learned limit must describe the accepted gamma and brightness.'
      })
  })

const restoredDisplayResultSchema = z.object({
  displayId: displayIdSchema,
  restored: z.literal(true),
  gammaRampHash: z.string().min(1).optional()
})

const unrestoredDisplayResultSchema = z
  .object({
    displayId: displayIdSchema,
    restored: z.literal(false),
    reason: z.string().min(1).optional(),
    code: z.string().min(1).optional(),
    error: z.string().min(1).optional(),
    discarded: z.boolean().optional()
  })
  .refine((result) => result.reason !== undefined || result.error !== undefined, {
    message: 'An unrestored display requires a reason or error.'
  })

export const displayRestoreResultSchema = z.discriminatedUnion('restored', [
  restoredDisplayResultSchema,
  unrestoredDisplayResultSchema
])

export const restoreAllResultSchema = z.object({
  displays: z.array(displayRestoreResultSchema)
})

export const serviceBaselinesRestoredDataSchema = restoreAllResultSchema

export type NativeRequest = z.infer<typeof nativeRequestSchema>
export type NativeResponse = z.infer<typeof nativeResponseSchema>
export type NativeEvent = z.infer<typeof nativeEventSchema>
export type SystemInfo = z.infer<typeof systemInfoSchema>
export type ServiceHealth = z.infer<typeof serviceHealthSchema>
export type HeartbeatResult = z.infer<typeof heartbeatResultSchema>
export type ForegroundApplication = z.infer<typeof foregroundApplicationSchema>
export type Display = z.infer<typeof displaySchema>
export type Capability = z.infer<typeof capabilitySchema>
export type DisplayCapabilities = z.infer<typeof displayCapabilitiesSchema>
export type DisplayCapabilityReport = z.infer<typeof displayCapabilitiesResultSchema>
export type BaselineTopologyValidation = z.infer<typeof baselineTopologyValidationSchema>
export type DisplayTopologyRefreshResult = z.infer<typeof displayTopologyRefreshResultSchema>
export type DisplaySettings = z.infer<typeof displaySettingsSchema>
export type GammaRamp = z.infer<typeof gammaRampSchema>
export type DisplayState = z.infer<typeof displayStateSchema>
export type BaselineCaptureResult = z.infer<typeof baselineCaptureResultSchema>
export type DisplayApplyResult = z.infer<typeof displayApplyResultSchema>
export type DisplayRestoreResult = z.infer<typeof displayRestoreResultSchema>
export type RestoreAllResult = z.infer<typeof restoreAllResultSchema>
