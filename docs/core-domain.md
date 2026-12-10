# Core domain

`packages/core` has no dependency on Electron, Node APIs, or GPU vendors. It owns
profile persistence, migration, matching, and activation selection.

## Profile configuration

The persisted root object has schema version 3:

```json
{
  "schemaVersion": 3,
  "profiles": [],
  "settings": { "defaultProfileId": null }
}
```

A profile contains executable triggers and display targets keyed by stable physical
display ID. Triggers remain stored as application rules in the `applications`
array; the UI name does not change the persistence schema. Every assigned target
owns the complete vendor-neutral color vector:

```json
{
  "id": "tarkov-night",
  "name": "Tarkov - Night",
  "enabled": true,
  "applications": [{ "executableName": "EscapeFromTarkov.exe" }],
  "displays": [
    {
      "displayId": "display:abc",
      "color": {
        "brightness": 84,
        "contrast": 50,
        "gamma": 1.15,
        "saturation": 65,
        "hue": 0,
        "colorTemperature": 50
      }
    }
  ]
}
```

The neutral color settings are brightness 50, contrast 50, gamma 1, saturation
50, hue 0, and color temperature 50. Brightness, contrast, saturation, hue, and
color temperature use values from 0 through 100. Gamma uses the physical product
range 0.3 through 2.8 and the brightness-dependent color safety envelope:

| Brightness | Gamma minimum | Gamma maximum |
| ---------- | ------------- | ------------- |
| 0-6        | 0.5           | 2.8           |
| 7-29       | 0.4           | 2.8           |
| 30-86      | 0.3           | 2.8           |
| 87-89      | 0.3           | 2.7           |
| 90-91      | 0.3           | 2.6           |
| 92-96      | 0.3           | 2.5           |
| 97-99      | 0.3           | 2.4           |
| 100        | 0.3           | 2.3           |

The desktop displays hue as `round(value × 3.59)` degrees, 0–359°. Degree input
rounds back to the nearest stored 0–100 value. This is presentation only; profile
storage, validation, and native command units are unchanged.

A missing display target means the display stays at its captured original state.
Individual settings cannot be omitted or disabled in persistence. Unsupported
values remain stored so user intent survives hardware changes; Electron filters
them only when constructing capability-aware native commands.

For an application profile, presence in `displays` assigns that display. The
permanent Default profile implicitly covers every connected display, but a
missing persisted target still leaves that display at its original settings.
Disconnected targets remain persisted and are omitted from the normal editor.

Zod validates the complete document and rejects unknown fields. Profile IDs and
display targets must be unique case-insensitively. `JsonProfileRepository` owns
validation, serialization, CRUD, duplication, and Default-profile maintenance.
Returned values are cloned so mutation requires a successful save.

## Migration

Loading older JSON rewrites it at schema version 3:

- Version 0 moves the top-level `defaultProfileId` into `settings`.
- Version 1 copies shared profile color values to every existing display target.
  Unassigned values are discarded with a structured diagnostic because they were
  never applied to a display.
- Version 2 fills every missing target field with its neutral value, discards
  `lastColorValues`, and clamps gamma to the safety envelope for that target's
  brightness.

Migration notices are written to structured diagnostics and are not shown in the
app. Invalid or unknown versions fail explicitly and are never replaced with an
empty configuration.

## Application matching

Application matching is Windows-case-insensitive and supports both slash forms.
Each rule stores an executable filename and may store a preferred full path.

- When both paths are known, only an exact normalized path matches.
- When either path is unavailable, executable filename is the fallback.
- Exact path matches outrank filename-only matches; ties preserve profile order.
- Disabled profiles never match.

Windows notification popups and Notification Center (`ShellExperienceHost.exe`),
Start (`StartMenuExperienceHost.exe`), Search (`SearchHost.exe`), and Quick Settings
(`ShellHost.exe`) keep the current profile, as do ChromaShift's own windows.
These hosts are recognized by their exact installation paths under `%SystemRoot%`.
Windows `explorer.exe` is ignored only for `Shell_TrayWnd`,
`Shell_SecondaryTrayWnd`, `NotifyIconOverflowWindow`, and
`TopLevelWindowForOverflowXamlIsland`. Clicking the taskbar, tray, Start, Search,
Quick Settings, or Notification Center keeps the current profile. File Explorer
(`CabinetWClass`), the desktop (`Progman`, `WorkerW`), and Explorer events without
a window class remain normal, matchable applications. Ignored events are logged
as `ForegroundApplicationIgnored` with their reason and available window class.

An ignored window keeps the remembered application only while that application's
process still has an application window: visible (minimized counts), uncloaked,
unowned, and not a tool window. The check uses `foreground.windowPresent` and
does not need a readable path or title. When the window is gone, for example
after the app closed or closed to the tray, automatic activation resolves with
no application: Default, or the manual override if one is active. The cleared
app is logged as `RememberedApplicationCleared`. Because a closing app can yield
focus before its last window hides, a present answer gets one follow-up check
after 500 ms, outside the activation queue. A newer foreground event, a display
transition, a helper exit, Preview beginning or ending, a confirmed quit, or
disposal cancels it. A follow-up that comes due while activation is still
starting runs once startup finishes, unless one of those has superseded it.

From a confirmed quit until the user keeps ChromaShift running after a failed
restore, ignored handoffs start no check, and the activation queue refuses
foreground-driven work at admission: foreground events, presence results, and
startup or recovery-start activations. A refused activation writes nothing and
changes no deduplication; it is logged once as `ForegroundActivationRefused`.
Work admitted before the quit still drains, and shutdown, retry, and emergency
restoration still run. Disposal refuses the same work permanently.

Startup after a helper restart, suspended startup, and Resume apply the same
check when their foreground snapshot is ignored. Ignored events that arrive
before activation is enabled are buffered in order with other foreground
events; when the last buffered event is ignored, startup checks the app it
followed. If newer foreground events are buffered while that check runs, its
answer is dropped and the newer events apply instead. A present answer for the
latest buffered handoff gets the same 500 ms follow-up. A failed check keeps the remembered application and logs
`ForegroundWindowPresenceCheckFailed`. A foreground event that arrives during
the check wins. An answer that spans a helper exit is discarded, and so is one
that spans the start of a display transition, except during startup, where a
transition only holds writes. A discarded answer fails Resume into Safety
blocked, without releasing the newer transition hold, and fails startup so
helper recovery retries. Known limitation: nothing is checked while an ignored
window stays in the foreground, so if the remembered app closes then, its profile
stays until the next foreground event.

## Activation

`selectActivation` implements this precedence:

```text
valid enabled manual override
  > foreground application profile
  > valid enabled Default profile
  > original settings
```

`ActivationResolver` reports only target transitions so the integration layer can
avoid duplicate writes. Electron serializes profile switching, preview, pause,
restore, and topology work, then restores the immutable captured baseline before
applying the newly selected complete desired state.
