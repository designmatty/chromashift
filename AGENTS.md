# ChromaShift repository instructions

ChromaShift is a Windows 11 display profile manager built with Electron, React,
TypeScript, Chakra UI, and a separate C# display helper. Reliability and exact
restoration outrank feature breadth.

## Route work to the focused guidance

Read `docs/architecture.md` plus the matching skill before changing these areas:

- `.agents/skills/chromashift-desktop-ui/SKILL.md` for renderer, Chakra UI,
  app-panel, mini-panel, accessibility, theme, or native-window interaction
- `.agents/skills/chromashift-display-safety/SKILL.md` for DisplayService,
  providers, HDR, topology, foreground events, baselines, or hardware validation
- `.agents/skills/chromashift-profile-model/SKILL.md` for profiles, persistence,
  migrations, matching, activation, color settings, or preview rollback
- `.agents/skills/chromashift-packaging-release/SKILL.md` for packaging, helper
  shutdown, signing, versioning, CI, installers, or release automation

Repository workflows:

- GitHub issues are the tracker. Read `docs/agents/issue-tracker.md` before issue
  or pull-request operations.
- Triage labels are defined in `docs/agents/triage-labels.md`.
- Domain terminology and ADR rules are defined in `docs/agents/domain.md` and
  `CONTEXT.md`.

## Product and process boundaries

- Electron owns product behavior. Keep profiles, matching, activation precedence,
  preview, settings, tray behavior, and user-facing errors in
  TypeScript.
- `ChromaShift.DisplayService.exe` owns Windows and GPU interaction only. Keep
  native handles, display enumeration, foreground hooks, capability discovery,
  state reads and writes, baseline ownership, and restoration in C#.
- Communicate with the helper through the typed NDJSON protocol. Do not add a Node
  native addon or expose vendor APIs through renderer IPC.
- Keep profiles vendor-neutral. Product `saturation` maps to NVIDIA Digital
  Vibrance or AMD Saturation inside the provider.
- Treat each physical display independently. Mixed NVIDIA, AMD, Intel, and unknown
  adapters must remain valid.
- Use stable physical display IDs for persistence. Native endpoint IDs remain
  separate restoration targets and may fan out behind one physical profile target.
- Use normal Windows and GPU display APIs. ChromaShift does not inject into
  applications, inspect process memory, hook rendering, install a driver, or
  interact with anti-cheat software.

Avoid speculative features, new frameworks, and dependencies without a current
product requirement and measured benefit.

## Display safety

Original settings mean the state captured before ChromaShift first modifies a
display during the current control session. They are not factory defaults and are
not the Default profile.

- Capture supported state before the first mutation.
- Calculate every profile from the immutable captured baseline. Never compound
  one profile transform onto another.
- Validate and clamp values in TypeScript, IPC schemas, native commands, and the
  provider before a write.
- Read back native writes. On a partial apply failure, restore the whole display.
  If that restoration cannot be confirmed, the apply reports
  `BASELINE_RESTORE_FAILED`. A rejected GDI gamma ramp may retry toward neutral
  in 0.05 steps without intervening restoration. Each accepted step requires
  read-back; exhaustion through neutral or any other failure follows
  whole-display restoration.
- Treat HDR as a capability change. While HDR is active, profile, preview, and
  override apply may write only NVIDIA saturation and hue and the AMD ADLX
  controls (brightness, contrast, saturation, hue, color temperature), after
  restoring the captured baseline, with read-back. Windows ramp controls stay
  SDR-only: gamma on every adapter, and brightness and contrast outside AMD. The
  GDI ramp is written under HDR only to restore captured original settings, and
  every transformed ramp write re-checks HDR first. Every display may capture
  under HDR, and the baseline records the color mode. A display with no
  HDR-applicable control restores immediately on an HDR-on transition. Preserve
  the draft and SDR output until the user discards or HDR turns off. NVIDIA HDR
  saturation and hue are owner-confirmed on the G60SD with HDR on (reported 2026-11-23).
- An unconfirmed restoration stops subsequent profile writes in the current
  transition and in queued work. Retry confirms tracked restoration before
  applying targets. In-session recovery preserves the full draft and session;
  saving the draft remains available while Safety blocked.
- Reacquire native handles after topology changes. Never reuse stale handles.
- A provider or stable-identity mismatch fails closed. Do not recapture output
  that ChromaShift may already have modified.
- Normal exit and explicit shutdown require confirmed restoration for connected
  displays. A genuine restore failure keeps the app and helper alive for retry.
- A disconnected display retains baseline ownership for reconnect during the
  session. Explicit shutdown may discard only unreachable-display restoration
  records; saved profile targets remain.
- The fixed global emergency shortcut must work without a renderer.

AMD writes are hardware-verified only on an integrated RDNA 2 display, in SDR
(#119) and under HDR (#122). Describe discrete Radeon cards and AMD-driven
multi-display behavior as unverified.

## Profiles and activation

Color settings live on per-display profile targets. Every assigned target owns a
complete color vector: brightness 50, contrast 50, gamma 1, saturation 50, hue 0,
and color temperature 50 are the neutral values. Missing targets, not missing
fields, mean captured original settings. Persist unsupported values, but filter
native requests through the display's capabilities.

Activation precedence is:

```text
manual override
  > foreground application profile
  > Default profile
  > original settings
```

- The permanent Default profile is enabled, undeletable, and the only catch-all.
  It cannot receive application assignments.
- Default implicitly covers connected displays. A missing target means that
  display stays at its captured original settings.
- Application profiles target the displays present in their `displays` array.
- Persist disconnected targets by stable ID, but omit them from the normal editor.
- Deduplicate only after a successful transition. Failed transitions remain
  retryable.
- Profile switching, pause, restore, topology work, and preview rollback share the
  serialized activation queue.
- Version persistence changes and provide explicit fixtures. Never reset or
  overwrite invalid user configuration silently.

Preview is user-controlled and has no countdown. Clicking an app-panel profile
starts Preview without changing activation mode; the first change promotes the
unchanged session to Edit without restore or recapture. Update profile saves while
preserving mode; a non-live profile keeps previewing its saved values. Discard
reverts a non-live session to saved values in place; otherwise it rolls back.
End preview, navigation away, close, or failure waits for pending writes and
restores the prior automatic or manual target. Closing either panel to the tray silently
reverts unsaved changes, including a temporary override. Panel handoffs carry
over an override; app-to-mini handoff reverts an Edit. Minimizing ends only a clean
preview; unsaved edits and overrides stay applied. Focus loss does not end Preview.
If connected-display restoration cannot be confirmed, retain pending-restore
tracking and enter Safety blocked. Retry, End preview, Discard, close, and shutdown
must re-attempt restoration before releasing ownership. Disconnected retention
and `baselineNotCaptured` remain non-failures. HDR never defers a restore;
an unconfirmed HDR restore enters Safety blocked.

See `docs/core-domain.md` and `docs/per-display-profile-settings.md` for the full
current contract.

## Display-control states

Use the product terms from `CONTEXT.md`:

- Active: ChromaShift may resolve and apply profiles.
- Paused: the user requested no writes after successful restoration.
- Safety blocked: ChromaShift failed closed because restoration, identity, or
  ownership could not be confirmed.

Pause enters Paused only after complete restoration. An incomplete pause or
resume enters Safety blocked. Explicit profile or Automatic selection updates
intent while staying Paused or Safety blocked. Restore original settings uses
the Pause path and preserves the intended target; after complete restoration,
Paused persists until the user resumes. Restore original settings is a no-op
while Paused or Safety blocked; the emergency shortcut still restores directly.
For an unconfirmed preview rollback, Retry restores the tracked displays before
returning to Active and reasserting the prior target through the activation queue.
Successful emergency restore-all clears that tracking and ends Paused.

## Desktop application

- Keep renderer sandboxing and context isolation enabled. The renderer receives a
  narrow typed preload API, not Node access or a generic IPC primitive.
- Validate privileged IPC sender, input, and output with shared Zod schemas.
- Deny unexpected navigation and new windows. Allow only explicit HTTPS external
  links.
- Use Chakra UI v3 and the established semantic tokens. Do not add Tailwind,
  shadcn, Base UI, or another styling system.
- Keep Electron's native caption controls and `titleBarOverlay`. Preserve Windows
  minimize, maximize, close, Snap, keyboard, and DPI behavior.
- The app and mini panel are mutually exclusive. Closing the app panel releases
  its renderer to the tray.
- The mini panel stays pointer-oriented, non-activating, and always on top. It uses
  `showInactive()` and remains non-resizable unless the user approves a product
  contract change.
- Hardware acceleration stays disabled until a measured interaction requires it.
  Repeat desktop visual and performance gates after changing that decision.
- Keep renderer imports light enough to stay inside the fixed gzip budget.

The current implementation is the source of truth for profile and mini-panel
design changes. Capture the visible native window for comparison; a renderer-only
screenshot is insufficient to verify caption, DPI, focus, or z-order behavior.

## Persistence and diagnostics

Production data lives under `%APPDATA%\ChromaShift`:

- `profiles.json` holds schema-versioned profiles.
- `preferences.json` holds renderer-editable preferences and shortcuts.
- `window-state.json` holds Electron-owned geometry and mini-panel position.
- `chroma-shift.json` holds runtime-owned display-control state and intent.
- `display-limits.json` holds runtime-owned, schema-versioned learned gamma limits
  per stable display ID, color mode, brightness, and captured baseline.
- `logs/main.jsonl` holds rotated diagnostics.

Development data is worktree-specific under
`%APPDATA%\ChromaShift-development\<worktree>-<hash>`. Preserve production and
legacy migration paths. Keep settings-slice ownership separate so one writer
cannot clobber another slice.

The renderer may read only a bounded, validated diagnostic tail through preload.
It never receives a filesystem path.

## Packaging and release

- Use npm workspaces and `package-lock.json`. Do not switch package managers.
- Use mise only for toolchain versions. Do not make it part of application
  runtime.
- Package compiled application code inside ASAR.
- Publish the self-contained helper under
  `resources/display-service/ChromaShift.DisplayService.exe`.
- Ship replaceable `NvAPIWrapper.dll`, GPL/LGPL license texts, and the third-party
  notice beside the helper.
- Resolve packaged resources only from `process.resourcesPath`.
- Preserve user data during install, upgrade, and uninstall.
- Keep local builds unsigned. Release signing uses Azure Artifact Signing after
  the human enrollment and workflow tickets complete.
- Verify version, tag, installer, block map, update metadata, architecture, and
  every required Authenticode signature before draft publication.
- The repository is public. Issue #48 records the approval and publication of
  the signed preview. Future release publication still requires owner direction.

See `docs/packaging.md`, `docs/signing.md`, and `docs/third-party.md`.

## Working and validation rules

- Preserve unrelated tracked and untracked work. Do not overwrite user changes.
- If a request removes or weakens existing behavior, explain the conflict and get
  approval before implementation.
- Prefer small implementation slices at existing boundaries.
- Add dependencies only when they provide clear value. Pin current compatible
  versions through npm.
- Use `npm run verify` as the canonical non-interactive gate.
- Run the relevant single test files and typechecking during implementation.
- Run real Electron flows for shortcuts, focus, tray, native display, packaging,
  or desktop visual work. A passing `npm run verify` does not prove those paths.
- Display-mutating smoke requires a restoration guard and suitable interactive
  hardware. Do not infer hardware success from hosted CI.
- Treat `EmergencyRestoreShortcutUnavailable` as a conflicting running instance.
  Do not stop a user-owned process without permission.

Common commands are defined in `package.json`. Test scope and hardware records
live in `docs/testing.md`; performance and footprint budgets live in
`docs/performance.md`.

## Current release work

Milestones 1 through 8 are shipped. The repository is public, and the signed
`v0.1.0-preview.4` release completed Milestone 8 under #44 through #48.
Work toward the first stable release is tracked in the GitHub `1.0` milestone.
#65 is closed but still holds earlier product-owner approvals.

Sleep, lock, refresh-rate, primary-display, and driver-reset recovery is tracked
in #132. AMD, mixed-GPU, clean-VM, and SmartScreen studies remain issue-driven
follow-up work.
