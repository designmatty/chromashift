# Native protocol

Electron launches `ChromaShift.DisplayService.exe` as a child process. Requests and responses
are UTF-8 newline-delimited JSON over stdin/stdout. Structured diagnostic logs use
stderr and cannot corrupt the protocol stream. Protocol version: `2`.

Electron reads `display.capabilities` before each write and caches product
state reads until a topology transition, helper exit, or helper recovery. The
helper logs `DisplayCapabilityResolved` only for a display's first result in the
process and when that result changes, such as an HDR transition.

## Lifecycle

The service first emits:

```json
{ "event": "service.ready", "data": { "protocolVersion": 2 } }
```

Electron waits for readiness, detects process errors/exits, rejects outstanding
requests, and sends `service.shutdown` on exit. Shutdown restores every reachable
captured baseline and discards session restoration records for displays that are no
longer connected before acknowledging; persisted profile targets are owned by
Electron and are unchanged. On Windows the helper is detached from Electron's
terminating process group and receives `--parent-pid`; either parent-process exit
or stdin EOF triggers restore-all and a safe helper exit. After readiness the
client sends a heartbeat immediately and every two seconds. The helper arms a
dedicated watchdog on the first heartbeat and restores all baselines before
exiting if no heartbeat arrives for ten seconds. Native stdin is isolated on a
background reader so a blocked redirected-console read cannot prevent the main
lifecycle loop from observing parent exit or watchdog expiration.

Before enabling automation, Electron requires `system.info` and `service.health`
to agree on protocol and service versions, and requires an armed watchdog. The
client sends its first heartbeat to arm the watchdog before checking health.
Until negotiation succeeds, capture, apply, restore, restore-all, topology refresh,
and shutdown requests are blocked. A failed handshake disables product writers
and shows a compatibility error; the renderer-independent emergency shortcut
logs that no restoration is needed because no writes were permitted. A
restarted helper is accepted only when it reports no captured baselines; Electron
refreshes topology before requesting foreground state or resuming activation.
If the old helper may still own modified output, automatic restart fails closed
instead of recapturing that output as a new baseline. A helper crash, power loss,
or OS termination can still prevent in-process restoration and therefore remains
a physical fault-matrix item.

## Envelopes

```json
{"id":"42","command":"display.apply","params":{"displayId":"display:abc","settings":{"gamma":1.15,"saturation":75}}}
{"id":"42","ok":true,"result":{}}
{"id":"42","ok":false,"error":{"code":"CAPABILITY_UNSUPPORTED","message":"Saturation is unavailable."}}
{"event":"foregroundApplicationChanged","data":{"application":{}}}
{"event":"displayTopologyChanged","data":{"reason":"displaySettingsChanged"}}
```

IDs are caller-generated strings. Events have no request ID. Unknown fields may
be added compatibly; breaking envelope or semantic changes require a protocol
version change.

## Commands

| Command                    | Parameters              | Result / behavior                                                                                                                                                                |
| -------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system.info`              | none                    | Protocol/service/OS/process data and native provider diagnostics                                                                                                                 |
| `service.health`           | none                    | Protocol/service identity, baseline-owner identity/count, process ID, and watchdog state                                                                                         |
| `service.heartbeat`        | none                    | Arms or resets the ten-second restoration watchdog                                                                                                                               |
| `displays.list`            | none                    | Active endpoint displays with unique `id`, profile-facing `physicalId`, EDID data, adapter, connection, HDR, and refresh                                                         |
| `display.capabilities`     | `displayId`             | Per-control support/provider/range/default/reason and diagnostic native state; under HDR only NVIDIA saturation and hue and AMD ADLX controls can be supported                   |
| `display.state`            | `displayId`             | Current provider state and gamma-ramp hash; full Windows ramp where applicable                                                                                                   |
| `display.apply`            | `displayId`, `settings` | Captures baseline if needed, validates, applies, reads back, rolls back on failure; under HDR accepts only NVIDIA saturation and hue and AMD ADLX controls                       |
| `display.topology.refresh` | none                    | Atomically re-enumerates displays, re-resolves capability/HDR reports, and validates retained baseline ownership                                                                 |
| `display.restore`          | `displayId`             | Restores and releases that display's captured baseline, including under HDR, with read-back verification                                                                         |
| `baseline.capture`         | `displayId`             | Idempotently captures all controllable provider state and reports `colorMode`, including under HDR                                                                               |
| `baseline.restore`         | `displayId`             | Alias of `display.restore`                                                                                                                                                       |
| `baseline.restoreAll`      | none                    | Attempts every captured display, including HDR displays, and returns per-display results; failed restores retain their captured baseline for retry                               |
| `foreground.current`       | none                    | Current PID, executable/path, title, optional window class, and transient monitor source                                                                                         |
| `foreground.windowPresent` | `pid`                   | `{ present }`: whether the process has a visible (minimized counts), uncloaked, unowned, non-tool top-level window other than the shell window; path and title are not required  |
| `service.shutdown`         | none                    | Restores connected baselines, returns disconnected entries as `reason: "displayDisconnected", discarded: true`, acknowledges, and exits; other restore failures remain retryable |

`display.apply.settings` accepts optional `brightness`, `contrast`, `gamma`,
`saturation`, `hue`, and `colorTemperature`. Although profile targets persist a
complete vector, Electron capability-filters each endpoint command. Omission at
this boundary means “use the captured baseline for this capability.” Brightness,
contrast, saturation, hue, and color temperature use normalized product values
0–100. Product gamma has a physical range of 0.3–2.8 and must also satisfy the
brightness-dependent safety envelope in `docs/core-domain.md`. Both the
TypeScript client and native helper validate that envelope. Providers query and
map native ranges rather than persisting vendor values.

Protocol v2 changes gamma application semantics and adds the following validated
result fields. `settings.gamma` and `applied.gamma`, when present, are the gamma
actually accepted. A successful GDI retry also returns `learnedGammaLimit`:

```json
{
  "displayId": "display:abc",
  "settings": { "brightness": 50, "gamma": 1.85 },
  "applied": { "gamma": 1.85, "gammaRampHash": "accepted-ramp-hash" },
  "learnedGammaLimit": {
    "end": "max",
    "value": 1.85,
    "brightness": 50,
    "colorMode": "sdr",
    "baselineHash": "captured-ramp-hash"
  }
}
```

`end` is `min` or `max`; limits must include neutral 1.0 and remain inside the
starting envelope. Only explicit `SetDeviceGammaRamp` rejection retries, with
0.05 steps toward neutral and no intervening restore. Every accepted ramp is
read back. Exhaustion includes neutral before whole-display restoration and the
existing rejection diagnostics. Read-back and other failures do not retry.
TypeScript owns persistence and effective envelope clamping; no native
persistence or new request fields are introduced.

### HDR (#89, #122, additive in protocol v2)

- `baseline.capture` results include `colorMode: "sdr" | "hdr"`, the mode when
  that baseline was captured. Clients that predate the field ignore it. Capture
  is allowed under HDR on every adapter (AMD since #122). It reads and stores the
  GDI ramp as usual, and an existing baseline is never recaptured.
- `display.apply` on a display in HDR accepts NVIDIA `saturation` and `hue`,
  and on AMD `brightness`, `contrast`, `saturation`, `hue`, and
  `colorTemperature` through ADLX (#122). Gamma on every adapter, NVIDIA
  brightness, contrast, and color temperature, an empty request, and any Intel or
  unknown display get `HDR_UNSAFE` before capture or any write. An accepted
  request restores the captured ramp and provider values with read-back, then
  writes the requested controls with read-back. An AMD result also reports
  `applied.brightness`, `contrast`, and `colorTemperature`. The GDI ramp is
  written under HDR only to restore the captured baseline. Original settings
  come back under HDR only through `display.restore`.
- `display.capabilities` under HDR reports NVIDIA saturation and hue and the
  AMD ADLX controls with their provider capability, and the Windows ramp
  controls, including AMD gamma, as unsupported with an SDR-only reason.
- On the SDR path, every transformed ramp write, including each rejection
  retry, first re-reads the display. HDR gives `HDR_UNSAFE`, and the
  whole-display cleanup runs. An ownership change gives
  `BASELINE_OWNERSHIP_CHANGED`, and nothing more is written.
- After any failed apply, the whole-display cleanup runs only through a
  freshly resolved descriptor that matches the baseline owner. An ownership
  mismatch writes nothing and returns `BASELINE_OWNERSHIP_CHANGED`. A cleanup
  that cannot be confirmed returns `BASELINE_RESTORE_FAILED`, with the original
  apply code and message as context; a display that disconnected meanwhile
  returns `DISPLAY_NOT_FOUND`. The baseline is retained in all three cases. A
  confirmed cleanup returns the original apply error.

The helper and Electron ship together, and the handshake requires matching
protocol versions. A mismatched older helper could only refuse an HDR capture
or apply with `HDR_UNSAFE`, which Electron defers and never treats as success,
so these additions keep protocol version `2`.

Native commands always accept the endpoint `id`; `physicalId` is identity
metadata for Electron grouping. The native baseline table is never keyed by a
physical ID because two connector endpoints for one panel may coexist and each
requires independent restoration.

## Events

`foregroundApplicationChanged` originates from an out-of-context
`EVENT_SYSTEM_FOREGROUND` hook. It carries PID, executable filename, executable
path when accessible, window title, optional `windowClass` from `GetClassNameW`,
and transient GDI monitor source. `foreground.current` and `applications.list`
use the same application fields. An unavailable class is omitted; older helpers
without this field still parse in TypeScript. Matching and shell-window filtering
are not performed in the native helper.

The helper omits null fields when it serializes. TypeScript reads an omitted
nullable field as `null`: the application `executable`, `path` and
`monitorDeviceName`, and the display `manufacturer`, `productCode` and
`serialNumber`. When the helper can't open a process, such as an elevated game
or Task Manager, the application arrives without `path`, and without
`executable` if the process name is unavailable too. An executable name still
matches by filename, including for an assignment saved with a full path. This
keeps a profile working for its game when only the path is unreadable. The cost
is that a different program with the same filename and an unreadable path also
matches. Without an executable name, the window matches no application profile,
so Default or a manual override applies. `applications.list` skips windows
without a readable path. With no foreground window, `foreground.current` returns
`{}`, which TypeScript reads as `application: null`.

`foreground.windowPresent` (#135, additive in protocol v2) takes a positive
`pid` and applies the same window filters as `applications.list`, without its
path, title, de-duplication, or own-process filters. An elevated or unreadable
process with a visible window is present. A process running only in the tray is
not. Electron asks it when an ignored window, such as the taskbar or ChromaShift
itself, takes the foreground, and before startup, suspended startup, or Resume
reuses a remembered app because the foreground snapshot is ignored. If the
remembered app has no window, Electron resolves with no application. Nothing
polls for a remembered app that closes while an ignored window stays in the
foreground; the next foreground event resolves it.

If `EnumWindows` fails, the request returns `WINDOW_ENUMERATION_FAILED` with
the Win32 error in the message, rather than reporting the app as absent from a
partial list. On any failed request Electron keeps the remembered app. An
answer that spans a helper exit, or a display transition for an ignored event
or Resume, is discarded: Resume then fails into Safety blocked and startup fails
so recovery retries. An older helper answers `COMMAND_UNKNOWN`, which keeps the
remembered app as before, so the addition keeps protocol version `2`.

`displayTopologyChanged` originates from the Windows display-settings event and
is only a refresh signal. Electron debounces it with screen and power events;
the helper does not write display state until the explicit topology refresh has
validated the current snapshot.

`service.baselinesRestored` is emitted after watchdog, parent-exit, EOF, or normal
loop termination restoration. It carries the same per-display result shape as
`baseline.restoreAll`, allowing the client to release conservative baseline
ownership tracking before it considers a replacement helper safe.

## Error codes

- `INVALID_JSON`, `INVALID_REQUEST`, `COMMAND_UNKNOWN`
- `DISPLAY_NOT_FOUND`, `CAPABILITY_UNSUPPORTED`, `HDR_UNSAFE`
- `VALUE_OUT_OF_RANGE`
- `GAMMA_READ_FAILED`, `GAMMA_WRITE_FAILED`, `GAMMA_VERIFY_FAILED`
- `NVIDIA_DISPLAY_NOT_FOUND`, `NVIDIA_VERIFY_FAILED`, `NVIDIA_RESTORE_FAILED`
- `AMD_NOT_AVAILABLE`, `AMD_DISPLAY_NOT_FOUND`, `AMD_DISPLAY_AMBIGUOUS`,
  `AMD_ADLX_FAILED`, `AMD_VERIFY_FAILED`, `AMD_RESTORE_FAILED`
- `BASELINE_OWNERSHIP_CHANGED`, `BASELINE_RESTORE_FAILED`, `COMMAND_FAILED`
- `WINDOW_ENUMERATION_FAILED`

Native failures are returned as errors and logged to stderr; they do not crash
Electron. Unsupported controls are explicit capability results and never silent
no-ops.

`AMD_DISPLAY_NOT_FOUND` means no ADLX display matched the requested display's
reliable EDID serial or name. `AMD_DISPLAY_AMBIGUOUS` (#124, additive in
protocol v2) means more than one ADLX display matched, or an unreadable EDID or
name prevented confirming a unique match. In both cases ADLX custom color is not
acquired, ADLX controls report unsupported with that reason, and restoring a
baseline with captured ADLX values fails with `BASELINE_RESTORE_FAILED`.

## TypeScript client surface

`@chromashift/native-client` runtime-validates command arguments and successful
results for the activation path. Its typed methods are:

| Method                                      | Native command             |
| ------------------------------------------- | -------------------------- |
| `getServiceHealth()`                        | `service.health`           |
| `sendHeartbeat()`                           | `service.heartbeat`        |
| `getDisplayState(displayId)`                | `display.state`            |
| `refreshDisplayTopology()`                  | `display.topology.refresh` |
| `captureBaseline(displayId)`                | `baseline.capture`         |
| `applyDisplaySettings(displayId, settings)` | `display.apply`            |
| `restoreDisplay(displayId)`                 | `display.restore`          |
| `restoreAllBaselines()`                     | `baseline.restoreAll`      |

Invalid product settings are rejected before a request is written. Malformed
success results are rejected at the client boundary. Native error responses are
raised as `NativeServiceError`, which retains `code`, `command`, `requestId`,
and the original native message for structured recovery and logging.
