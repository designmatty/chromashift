# Preview Release Persistence Fixtures (#133)

Persisted file shapes written by ChromaShift releases from `v0.1.0-preview.1`
through `v0.1.0-preview.18`, used to verify lossless loading and migration in
`1.0.0`.

## Shape timeline by file

| File | Fixture | First written by | Covers |
| --- | --- | --- | --- |
| `profiles.json` | `profiles-preview-1-v2.json` | `v0.1.0-preview.1` | `preview.1` – `preview.4` (schema v2) |
| `profiles.json` | `profiles-preview-5-v3.json` | `v0.1.0-preview.5` | `preview.5` – `preview.18` (schema v3) |
| `preferences.json` | `preferences-legacy-v1.json` | Legacy v1 (accepted from `preview.1`) | Pre-v2 installs with `profileChangeNotifications` |
| `preferences.json` | `preferences-preview-1-v2.json` | `v0.1.0-preview.1` | `preview.1` – `preview.15` (schema v2 with `notificationsEnabled`) |
| `preferences.json` | `preferences-pre-preview-16-v3-notifications.json` | Dev builds between #94 and #98 | Schema v3 with `endPreview` shortcut and `notificationsEnabled` |
| `preferences.json` | `preferences-preview-16-v3.json` | `v0.1.0-preview.16` | `preview.16` – `preview.18` (schema v3 without notifications) |
| `window-state.json` | `window-state-preview-1-v1.json` | `v0.1.0-preview.1` | `preview.1` – `preview.18` (schema v1) |
| `chroma-shift.json` | `chroma-shift-preview-1-v1.json` | `v0.1.0-preview.1` | `preview.1` – `preview.18` (schema v1) |
| `display-limits.json` | `display-limits-preview-16-v1.json` | `v0.1.0-preview.16` | `preview.16` – `preview.18` (schema v1; absent in `preview.1` – `preview.15`) |

## Fields that do not carry forward (for 1.0 release notes)

- `profiles.json` (schema v2, `preview.1` – `preview.4`):
  - Omitted per-display color fields are filled with neutral defaults (`brightness: 50`, `contrast: 50`, `gamma: 1`, `saturation: 50`, `hue: 0`, `colorTemperature: 50`).
  - Inactive remembered `lastColorValues` entries are discarded with a `ProfileConfigurationMigrationNotice` diagnostic log.
  - Gamma values outside the brightness-dependent safety envelope (for example `gamma: 2.7` at `brightness: 100`) are clamped to the nearest safe bound (`2.3`) with a diagnostic log.
- `preferences.json` (schema v1 / v2 / pre-`preview.16` v3):
  - `profileChangeNotifications` (v1) and `notificationsEnabled` (v2 and early v3) are ignored on load because Windows notifications were removed in #98. The file is left intact on load; the next preferences save writes schema v3 without those fields.
