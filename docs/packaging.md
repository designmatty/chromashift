# Windows packaging

ChromaShift uses Electron Builder 26.18.1 for Windows x64. Application JavaScript
is stored in ASAR. The native helper is published self-contained and copied
outside ASAR with every runtime and native dependency it needs.

The root npm override pins `@electron/get` to 5.1.0 for Electron itself, which
declares `^5.0.0`. A nested override keeps `app-builder-lib` on its own
`@electron/get` 3.1.0, matching its declared `^3.0.0`. Builder 26.18.1 passes Got
options (`agent`, `timeout.request`) to the downloader and reads
`error.response.statusCode`. `@electron/get` 5 uses Fetch, so forcing it on
Builder would break Builder's proxy, timeout, and HTTP retry behavior. Builder's
3.1.0 copy keeps the older `got` download chain on the development-only
packaging path. Remove the nested override once Builder depends on
`@electron/get` 5.

A second override sets `tar` to the range `^8.1.5` for Electron Builder and
`node-gyp`, which still declare `tar` ^7. The lockfile records 8.1.5. Every 7.x
release is affected by high-severity advisories that 8.x fixes. Keep the override
until both packages accept tar 8.

- Electron Builder extracts two tarballs on Windows: the icons bundle and the
  7-Zip toolset. It calls `tar.extract({ file, cwd, strip })`, which works on tar 8. The Electron and FFmpeg downloads are zips.
- `node-gyp` 12.4.0 pipes its Electron header download into
  `tar.extract({ strip, cwd, filter, onwarn })` as a writable stream. Tar 8
  requires an explicit `input` or `file`, so a cold header download fails with
  `extract needs input or file`. ChromaShift has no native Node addons, so
  `@electron/rebuild` compiles nothing and packaging never reaches that path.
  Adding a native Node addon requires revisiting the tar override first.

With npm 11.6.2, a new or changed override applied only to a fresh resolution,
with no `package-lock.json` and no `node_modules`. Against an existing lockfile
or install tree, npm kept the previous resolution. Upgrading a package whose
dependencies are overridden can lose the override the same way: the Electron
Builder 26.18.1 upgrade nested `tar` 7.5.24 under `app-builder-lib` until the
lockfile was regenerated. After editing `overrides` or upgrading Electron Builder:

1. Rename `node_modules` (and any workspace `node_modules`) aside, for example to
   `node_modules.old`. Don't delete it recursively, because its workspace
   entries are junctions.
2. Delete `package-lock.json` and run `npm install --package-lock-only`.
3. Run `npm ci`, then remove each renamed folder from Command Prompt with
   `rmdir /s /q node_modules.old`, which doesn't follow junctions. In PowerShell,
   run it as `cmd /c rmdir /s /q node_modules.old`; PowerShell's own `rmdir` is
   `Remove-Item`, which doesn't accept these switches.

Confirm the pinned versions from the lockfile's `packages` entries, such as
`node_modules/tar`, `node_modules/@electron/get`, and
`node_modules/app-builder-lib/node_modules/@electron/get`. `npm ls` exits 1 with
`ELSPROBLEMS` for overridden packages whose version falls outside the declared
range. That's expected, so don't use its exit code as the check. Validate changes
with `npm ci`, `npm run verify`, and `npm run package:win`.

## Commands

Run from the repository root:

```powershell
npm run package:dir
npm run package:win
npm run check:package-budget
npm run smoke:package
```

`package:dir` produces `apps/desktop/release/win-unpacked`. `package:win` also
produces `apps/desktop/release/ChromaShift-<version>-x64-setup.exe` and its block
map plus `latest.yml`. Release output is generated and ignored by Git.

Both package commands run the footprint checker after Electron Builder. The
unpacked app, ASAR, DisplayService, locales, and NSIS installer have separate
budgets so a copied benchmark directory, loose production dependencies, extra
locales, or a publish-layout regression fails the build.

## Packaged layout

```text
ChromaShift.exe
resources/
  app.asar
  display-service/
    ChromaShift.DisplayService.exe
    NvAPIWrapper.dll
    THIRD-PARTY-NOTICES.txt
    licenses/
      GPL-3.0.txt
      LGPL-3.0.txt
```

`ChromaShift.DisplayService.exe` is a self-contained, partially trimmed .NET
single-file publish except for the replaceable `NvAPIWrapper.dll`. Protocol JSON
uses source-generated metadata so application-owned code
remains trim analyzed. The copied NVAPI provider assembly is rooted because its
reflection paths cannot be inferred by the linker; narrowly scoped linker
suppressions document only that dependency's known warnings. EDID discovery
reads the Windows display registry instead of `System.Management`, whose WMI
implementation is not compatible with trimming. Internal .NET bundle compression
is deliberately disabled: NSIS compresses the distributable more effectively,
while leaving the long-lived helper payload uncompressed avoids a measured
private-memory penalty at runtime.

Only compiled main, preload, and renderer output enters ASAR. Electron Vite
bundles main-process workspace and third-party dependencies, so the package does
not copy `node_modules`. Electron ships only the `en-US` locale because the
current product UI is English-only.

ChromaShift has no audio or video playback feature, so Electron Builder replaces
the stock FFmpeg library with Electron's official non-proprietary codec build.
The package footprint checker caps `ffmpeg.dll` at 2 MiB to prevent the stock
media library from returning unnoticed.

The packaged tray icon comes from the icon already embedded in
`ChromaShift.exe`; development still loads `build/icon.png`. This avoids copying
the same PNG into `resources` solely to render a 16-pixel tray image.

The Windows package also removes Electron's DirectX 12 shader compiler pair and
Vulkan SwiftShader files after extraction and before signing. ChromaShift
disables hardware acceleration, and its software GPU process explicitly uses
ANGLE's D3D11 WARP path with `d3dcompiler_47.dll`, `libGLESv2.dll`, and
`libEGL.dll`. Packaged process-module inspection and repeated app/mini/tray/reopen
runs found no load of `dxcompiler.dll`, `dxil.dll`, `vk_swiftshader.dll`, or
`vulkan-1.dll`. Package smoke requires the five pruned runtime files to remain
absent. Chromium's software-rasterizer fallback is also disabled while the app
has no WebGL or GPU-heavy surface; real desktop smoke and packaged performance
cover that rendering decision.

Production code resolves the helper only from
`process.resourcesPath/display-service/ChromaShift.DisplayService.exe`. Development uses
the debug build or an explicit `CHROMASHIFT_DISPLAY_SERVICE_PATH`; production
does not honor that override.

Packaged startup uses the same protocol/version/health handshake as development.
The external helper must arm its heartbeat watchdog before automation starts.
Bounded restart is permitted only after the previous helper confirmed restoration
or owned no baseline; otherwise the app remains alive and fails closed instead of
recapturing potentially modified output.

Production Electron binaries disable `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, and
Node inspector arguments; enable cookie encryption, embedded ASAR integrity, and
ASAR-only application loading; and verify those exact fuse states in package
smoke. The local renderer still loads from `file://`, so its required file-protocol
privileges remain enabled deliberately until a custom protocol has a concrete
containment requirement and dedicated tests. Renderer windows remain sandboxed,
deny all new windows and cross-document navigation, and use a production CSP that
does not allow arbitrary WebSocket connections.

The installer defaults to a per-user install and also offers an elevated
all-users install. Uninstall removes the application directory and its
Start menu shortcut, but preserves Electron's user-data directory.
`profiles.json` therefore remains outside the install directory and is not
deleted by the NSIS uninstaller.

Both assisted installer and uninstaller use the branded 164 x 314 BMP sidebar in
`apps/desktop/build/chromashift-installer-sidebar.bmp`. This is maintained artwork;
replace the BMP directly when updating the design. Export an uncompressed 24-bit
Windows 3.x BMP with a 40-byte header; a Windows V5 header renders as a blank
sidebar in NSIS. The smaller branded header
remains separate. The package description is
`ChromaShift`, which Builder also uses as the NSIS file description shown by UAC.

The configuration location is explicitly pinned to
`%APPDATA%\ChromaShift\profiles.json`. On first startup after upgrading from a
pre-packaging build, ChromaShift copies the legacy
`%APPDATA%\@chromashift\desktop\profiles.json` only when the stable destination
does not exist. It never moves or overwrites either file. Command-line
`--user-data-dir` overrides remain isolated for smoke tests and diagnostics.
Unpackaged development launches without an explicit override use
`%APPDATA%\ChromaShift-development\<worktree>-<hash>` so parallel Git worktrees
cannot read or mutate production or each other's configuration. Production data
and its legacy migration paths are unchanged.

Main-process and native-service diagnostics are written as rotated JSONL at
`<user-data>\logs\main.jsonl` as well as the console. The log records startup,
health/owner identities, profile matching and activation, per-display failures,
transition/recovery decisions, and restoration/exit outcomes. The Diagnostics
settings page reads a bounded tail through the narrow preload API and presents
the latest 250 validated events newest-first; the sandboxed renderer has no file
path or direct filesystem access.

## Code signing

No certificate or secret is committed. The tag workflow authenticates to Azure
through GitHub OIDC and signs through the `release-signing` environment. It signs
`ChromaShift.exe` and `ChromaShift.DisplayService.exe` in the unpacked directory,
then uses `electron-builder.release.yml` to sign the generated uninstaller before
NSIS embeds it and sign the finished installer. The hook verifies each signature
immediately. After signing changes the installer bytes, the workflow regenerates
its block map and update manifest hashes. Final preflight checks the uninstaller
extracted from the finished installer as well as the other signed executables.
Unsigned local builds use the base configuration. See `signing.md` for signing
order and SmartScreen expectations.

The LGPL-3.0 `NvAPIWrapper.dll` already ships beside the helper with its license
texts, notice, corresponding-source link, and replacement-loading coverage.

## In-app updates

Installed Windows builds use `electron-updater` 6.8.11 for NSIS downloads and
installation. About checks `https://updates.chromashift.io/v1/releases.json`,
includes previews only for preview builds, and pins the selected release's
existing GitHub `latest.yml` URL. The feed is published by a separate static
Cloudflare Worker after a GitHub release is public. It pins the repository's
numeric ID and carries its current owner/name, so repository transfers and
renames do not require another client update. See
[`update-service.md`](update-service.md) for deployment and release procedures.
Downloads require manifest version and filename agreement, SHA-512 integrity,
and a valid Authenticode signature with the same publisher subject as the running
application. The cached hash and signature are rechecked before installation.
Unsigned local builds cannot install updates automatically.

`build/app-update.yml` is copied explicitly into packaged `resources`. The signed
release workflow builds a `dir` target, then uses `--prepackaged` for NSIS, which
does not generate this configuration automatically. The package footprint gate
and artifact preflight require its updater cache configuration. The download
smoke checks the public Cloudflare feed and uses the configuration beside the
supplied signed application, without creating a substitute. It never starts the
display helper or installer:

```powershell
node apps/desktop/scripts/update-download-smoke.mjs <signed-app.exe> <installed-version> <update-version>
```

The updater's automatic install-on-quit option is disabled. **Restart and install**
uses the normal shutdown coordinator and starts the silent per-user NSIS upgrade
only after confirmed display restoration. NSIS reopens ChromaShift when complete.
Closing to the tray does not install an update, and a failed restoration retains
the application and downloaded installer for retry.

## Release preflight

`npm run release:preflight` is part of canonical verification and checks that the
root package, desktop package, and both lockfile entries agree on a valid version;
that Electron Builder targets only Windows x64 with the expected artifact pattern;
and that GitHub update metadata points at `designmatty/chromashift`. With `--tag`,
the tag must be exactly `v<version>` and development version `0.0.0` is rejected.
With `--artifacts`, the installer, block map, and `latest.yml` must agree on
version, filename, architecture, size, and SHA-512 metadata.

The serialized tag workflow in `.github/workflows/release.yml` installs from
scratch without restoring a cache, then waits for CI to pass on `main` for the
exact tagged commit (`scripts/require-ci-success.mjs`) instead of repeating
canonical verification. It also repeats the dependency audit, so an advisory
published after CI passed still blocks the release. Tag the release PR's merge
commit. A later website-only merge skips Windows CI, so tagging it stops the
release after three minutes with no CI run; re-tag the release merge commit,
which starts a new release run. If the tagged commit's CI failed or was canceled, re-run CI
for that commit, then re-run the release. Each `main` push runs CI in its own
concurrency group, so a later merge cannot cancel or replace it. The workflow
then packages, validates generated artifacts, uploads them, and creates a draft
GitHub release. Every tag now requires Azure Artifact Signing. The final preflight
rejects missing, invalid, untimestamped, or publisher-mismatched signatures before
artifact upload or draft creation. Publication is never canceled by a newer run.
Real display and package smoke remain pre-release actions on suitable Windows
hardware; hosted CI does not infer them from compilation.

## Package smoke test

The package smoke test asserts the exact external-resource paths, production
fuses, CSP, and renderer sandbox, then tests both unpacked and installed layouts.
It launches `ChromaShift.DisplayService.exe`, verifies its version/health/watchdog handshake
and display enumeration, captures a baseline, requests service shutdown, and
checks the per-display restoration acknowledgement. It also starts the Electron
app with isolated user data and invokes the shared restore-safe exit path. The
installed-app path creates a disposable profile, dispatches its registered global
shortcut, and verifies the manual selection and confirmed active profile through
product state. Finally, it silently installs, reinstalls over the same directory,
starts the installed app, uninstalls it while it is running, verifies that the
process exits and the application directory and Start menu shortcut are removed,
and verifies that the profile configuration survives.

These checks make low-impact no-change capture/restore calls on the current
display hardware. AMD runtime behavior remains unverified on machines without an
AMD-driven display, as recorded in `display-research.md`.
