# Testing

## Test commands

| Command                                 | Scope                                                                                                                                                                               | Environment                    |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `npm run verify`                        | Formatting, lint, typechecking, deterministic tests, dependency and source audits, release preflight, build, renderer budget                                                        | Any supported Windows checkout |
| `npm run native:test:integration`       | Real helper lifecycle, display discovery, capabilities, topology refresh, watchdog restoration                                                                                      | Interactive Windows hardware   |
| `npm run smoke:desktop`                 | Real Electron windows, renderer IPC, profiles, preview, tray, shortcuts, display writes, restoration                                                                                | Interactive Windows desktop    |
| `npm run smoke:compare`                 | Hold to compare in app and mini, both themes, sticky header, rename focus, exact saved/draft output and restoration                                                                 | Interactive Windows desktop    |
| `npm run smoke:capability-log`          | Manual/Automatic switches with state refreshes write the display without repeated `DisplayCapabilityResolved` entries                                                               | Interactive Windows desktop    |
| `npm run smoke:hdr`                     | NVIDIA saturation and hue, and AMD ADLX controls, on a display already in HDR: capture records HDR, SDR-only fields refused (NVIDIA), read-back, exact restore; skipped without HDR | Interactive Windows desktop    |
| `npm run smoke:desktop:crash`           | Forced Electron exit and helper restoration                                                                                                                                         | Interactive Windows desktop    |
| `npm run smoke:desktop:native-recovery` | Baseline-free helper termination and bounded recovery                                                                                                                               | Interactive Windows desktop    |
| `npm run package:win`                   | Windows x64 unpacked app and NSIS installer                                                                                                                                         | Windows                        |
| `npm run smoke:package`                 | Packaged helper, install, upgrade, exit, uninstall, and retained data                                                                                                               | Interactive Windows desktop    |
| `npm run measure:performance`           | Packaged latency, memory, CPU, renderer release, and footprint budgets                                                                                                              | Reference Windows host         |

`npm run verify` is the canonical non-interactive gate and the command used by
GitHub CI. It does not claim native hardware, visible desktop, installation, or
restoration behavior. Run the relevant real command when changing those paths.
A change confined to `apps/website` skips the Windows CI and runs the faster
Website CI instead: website formatting, lint, typecheck, tests, and build.
Windows CI uses the runner image's .NET SDK through `global.json` and always
runs `npm ci` from a restored npm download cache. Caches of `node_modules` and
NuGet packages were measured and dropped: each saved about 10s or less, and a
cached `node_modules` skipped `npm ci`'s lockfile validation.

The desktop test command installs Electron's binary once before starting Vitest
workers. This prevents concurrent first-import extraction after a clean `npm ci`.
For targeted desktop tests invoked directly through Vitest, first run
`npm exec --workspace @chromashift/desktop -- install-electron --no`.

Display-mutating tests keep a separate restoration guard alive, use mild values,
and compare the exact pre-run and post-run state. Do not run them in a remote or
non-interactive session where restoration cannot be observed and recovered.

## Deterministic coverage

Settings coverage includes preferences v1/v2 to v3 migration fixtures in
`fixtures/preferences`, retained invalid files, the End preview shortcut with
clean, dirty and absent sessions, sender-checked fixed external links, Startup
window disabling, diagnostic filtering/search, and guarded Settings Escape.
The desktop smoke also checks the new Settings controls and shortcut groups.
Deterministic checks do not establish native-window focus or real shortcut delivery.

The TypeScript and native test suites cover these contracts:

- Profile schema version 3, version 0 through 2 migrations, complete color
  vectors, neutral defaults, gamma safety bounds, CRUD, duplication,
  case-insensitive display IDs, matching, and activation precedence
- Serialized activation, baseline capture before apply, baseline-first profile
  changes, duplicate suppression after success, per-display failures, retry,
  disconnected targets, HDR projection to NVIDIA saturation and hue and to AMD ADLX controls (#122) with restore-then-apply,
  HDR deferral with immediate baseline restore when nothing applies, HDR-projected write
  tracking for preview sessions, `HDR_UNSAFE` races that never deduplicate, unconfirmed
  cleanup after a failed write stopping remaining and queued writes, and topology reapply
- Review #90 proof regressions: baseline-first Apply restoration failures keep
  Safety blocked; failed HDR restoration stops SDR writes in the same transition
  and already queued foreground work; recovery confirms tracked restoration
  before profile writes. A queued preview also checks suspension after activation
  drains. Dirty Edit and override sessions retain metadata and all display targets
  through repeated failure, ownership validation, Retry and HDR-off reapply.
  Update profile saves the retained draft while blocked without display writes.
  Round-two proofs cover teardown superseding interrupted HDR continuation,
  Retry attempting every pending display before resumption, and successful
  End preview completing recovery after failed continuation retries. Recovery
  retains its preview reason in memory through restore, ownership, and resume
  failures while persisting only schema-v1 `resume`.
- Preview start, update, promotion, save, rollback after pending writes, dirty
  navigation, mini-panel overrides, per-control neutral reset, target removal,
  close-time restoration before renderer release, visible failure guidance and
  retries, disconnected baseline retention and confirmed HDR restoration, and
  overlapping close controllers after renderer recovery. #89 adds NVIDIA HDR
  saturation and hue reapplied mid-Edit and mid-override with the draft kept,
  HDR edits, in-place Discard, End preview, failed HDR writes with unconfirmed
  cleanup entering recovery and Retry, and untargeted HDR displays during an
  override (kept when HDR-projected, restored when they may carry SDR ramp
  values). The #88 cases run on Intel displays, where nothing applies under HDR.
  #122 adds an AMD HDR preview edit that writes ADLX controls and applies the
  withheld gamma on HDR off.
  A refused HDR projection against a baseline captured without NVIDIA state,
  over a transformed SDR ramp, restores and holds the display in activation,
  mid-Edit and at override start. The draft stays, and an unconfirmed restore
  enters Safety blocked or recovery. The next draft edit, transition or
  activation retries from a fresh capture. A persistent refusal holds again on
  each edit without rejecting it, while the session, draft, Update profile,
  Discard and other displays continue.
- Panel close and handoff reasons with the shared fake native: app close rolls
  back dirty Edit and Temporary override to the exact prior automatic/manual
  target; mini close (and Escape where the panel can take focus) roll back overrides; both handoffs carry an
  override while app-to-mini reverts Edit. Dirty minimize and Windows blur keep
  the session. Close during an in-flight write waits before restoring; a failed
  mini close retains Safety blocked until Retry confirms restoration. App close
  keeps its retry dialog, and a caption close supersedes a pending handoff.
- Unconfirmed preview restoration retained across End preview, Discard, close
  Try again, and persistent failures; Safety blocked prevents automatic/manual
  writes until Retry confirms restoration and serialized activation reasserts
  intent. Fake-native runtime coverage includes failed topology reapply plus
  failed rollback, renderer-free emergency restore-all clearing tracking into
  Paused, a held Retry resuming after emergency restore, shutdown retry, and
  disconnected retention without blocking and HDR restore failure recovery. Pending preview restoration
  persists as schema-v1 `resume` recovery, with Retry restoring tracked previews
  before resuming and working after restart without an in-memory session.
- Physical-display grouping, safe capability intersection, endpoint fanout,
  target rewrite, provider ownership, and restore-result aggregation. Under HDR,
  any HDR endpoint withholds the Windows ramp controls from every endpoint,
  and an Intel endpoint in HDR restores every endpoint without writes.
- Renderer color controls in both panels: NVIDIA-HDR enables saturation and hue
  and disables brightness, contrast, and gamma ("Disabled while HDR is on."),
  even with a stale report. The HDR notice is a single warning Alert with the
  status role and the short copy for NVIDIA-HDR, AMD-HDR and Intel-HDR. AMD-HDR
  disables only gamma; Intel-HDR disables every control. Safety blocked copy covers both, and SDR shows no notice. The
  learned gamma limit tooltip appears once, on the shield only. The "HDR" badge
  appears once, before the name, on HDR display tabs and in the mini display
  select's trigger and options.
- Profile, preference, intent, window-state, diagnostic-log, and legacy-path
  persistence, including atomic writes and concurrent update queues
- Pause, Resume, Safety blocked, restore-and-pause, emergency restore,
  global-shortcut replacement, tray commands, and
  renderer-free operation
- Main-process composition, startup buffering, helper handshake and heartbeat,
  bounded helper recovery, renderer recovery circuits, shutdown ordering, and
  failure messages
- Sender-validated Zod IPC, sandboxed preload behavior, CSP, navigation policy,
  Electron fuses, package layout, staged Azure signing order, signed-installer
  update metadata, release preflight, renderer size, and package footprint
- Native gamma transforms, restore-only HDR writes with gamma read-back and
  captured vendor baselines. #89 adds NVIDIA capture under HDR recording `hdr`,
  and the HDR apply allowlist refusing brightness, contrast, gamma, color
  temperature, empty requests and displays without an HDR provider with zero
  writes. #122 adds AMD capture under HDR, AMD HDR apply of every ADLX control
  after a baseline restore with no transformed ramp, gamma and empty AMD
  requests refused with zero writes, and a failed ADLX write restoring the
  whole display. HDR saturation and hue write after a baseline
  restore with read-back. A failed NVIDIA write or read-back restores the whole
  display, and an unconfirmed cleanup reports `BASELINE_RESTORE_FAILED`, in SDR
  too. The SDR path refuses a transformed ramp after HDR turns on during the
  baseline restore or before a rejected-ramp retry. An ownership change writes
  nothing after detection, and the HDR capability report is checked for NVIDIA,
  AMD (every ADLX control but gamma) and Intel. Also covered: foreground-window resolution,
  heartbeat deadlines, parent monitoring, display identity, baseline ownership,
  and explicit shutdown policy. AMD fake-provider write failure, custom-color and
  ramp read-back mismatches retain ownership and succeed on retry for single and
  restore-all routes. The production lifecycle loop is exercised through EOF,
  parent exit and watchdog expiry with fake providers and an HDR display,
  including a baseline captured and applied under HDR.
- #124 ADLX display selection:
  - The serial pass, with no extra Windows read. Covered:
    - unusable serials, a shared serial with one distinguishing name, unreadable
      EDIDs and whole-token matching;
    - a serial reported by another AMD-vendor endpoint, with or without the same
      physical ID, or by an unknown-vendor endpoint of another physical display,
      refused without trying the name;
    - a same-panel unknown-vendor or NVIDIA endpoint with the serial, which
      doesn't block.
  - The name pass works only in a single-AMD-display world. It is refused when
    ADLX lists more than one display, when either Windows enumeration has
    another AMD-vendor endpoint (even with the requested physical ID) or an
    unknown-vendor endpoint of another physical display, or lacks the requested
    endpoint, and when the fresh read fails. NVIDIA, Intel and same-panel
    unknown-vendor endpoints don't block. No confirmed match is not found.
  - A synthetic ADLX vtable drives the production provider and baseline manager.
    Four re-review fixtures are covered:
    - a peer that leaves Windows between reads;
    - an unknown-vendor peer with a fallback name and no serial;
    - two manufacturers' panels sharing a serial while ADLX lists only the other
      one;
    - two panels sharing a physical ID while ADLX lists only the other one.

    In each, no custom color is obtained, the restore fails with
    `BASELINE_RESTORE_FAILED`, and the baseline is kept. A second AMD monitor
    added after a name-pass capture blocks restore and strict restore-all until
    it is removed, and restore then succeeds.

  - A serial restore makes no Windows read beyond resolving the display, and
    survives a failing one. A name restore fails closed when the fresh read
    fails, and succeeds on retry.
  - The #119 VG278 and #122 G60SD configurations select their ADLX display, the
    G60SD beside its own DP endpoint on NVIDIA or an unknown adapter, through
    either pass.
  - Logging: a throwing log writer changes no selection, restore or error.
    Success is logged after the color action, repeats are dropped whatever the
    ADLX order, and the entry has no ADLX name, EDID text or serial. Every
    acquired interface is released.
  - An ADLX lookup that fails after capture reports `BASELINE_RESTORE_FAILED`
    for restore and apply with no ADLX write. One that fails at capture leaves
    ADLX unwritable while Windows ramp gamma still applies.

`fixtures/gamma-envelope.json` is shared by the core, native-client, website,
and C# tests. It covers both sides of the brightness boundaries 6/7, 29/30,
86/87, 89/90, 91/92, 96/97, and 99/100. At each brightness, both gamma limits
are tested exactly, one 0.05 step inside, and one 0.05 step outside. This checks
agreement between the four implementations, not whether hardware accepts a ramp.

The native gamma-rejection regression fakes a `SetDeviceGammaRamp` failure inside
the envelope and asserts baseline-first application, whole-display rollback
including NVIDIA color, a value-specific error, and a `GammaSettingsRejected`
diagnostic with display, adapter identity, brightness, contrast, gamma, and the
underlying provider error. A TypeScript preview regression checks full-vector
restoration, the Electron user-facing message, and forwarding that structured
diagnostic to the existing logger. No protocol version or error-envelope change
is needed. Hue conversion tests round-trip every integer stored value; renderer
tests cover temperature visibility and disabled non-neutral values in both panels,
plus plain mini-panel values and app-panel edit buttons. Fractional hue, gamma,
and brightness edit regressions cover unchanged Enter/blur, Escape cancellation,
and actual changes without silently rounding stored values.

Repository tests also enforce the public-source policy files, verify local
Markdown links, and scan reachable Git history for credential-bearing filenames,
private keys, and high-confidence service credentials.

## Native integration

Owner retest for issues #73 and #79 remains outstanding. No smoke, desktop
driving, display writes, or process stops were run for this fix. On suitable
interactive hardware with a restoration guard:

1. Preview or edit mild values over a known automatic or manual target. Induce a
   connected-display restore failure and End preview or Discard. Confirm the red
   Safety blocked pill with Retry and inline row in the app panel, and the red
   Retry power control in the mini panel. Confirm disabled inputs and absence
   of an editable stuck preview. Check Diagnostics for the display.
2. Keep the failure present and retry from the pill, mini panel, tray, and close
   `Try again`. Each attempt must restore again and remain blocked on failure.
   Remove the failure and retry; confirm Active and the exact prior target, or
   the latest intended selection remembered while blocked.
3. During preview, induce failed topology reapply followed by failed restoration
   and unavailable prior-target apply. Confirm Safety blocked, retained tracking,
   and no subsequent profile writes until a successful restore Retry.
4. From that blocked state, use `Ctrl+Alt+Windows+R` without a renderer. Confirm
   exact Original settings, cleared pending tracking, and Paused after successful
   restore-all. Repeat with Retry or Resume in flight, delaying topology refresh
   until the direct emergency restore finishes. Release the refresh and confirm
   Original settings again, Paused, and no later profile writes. Separately
   confirm Exit retries restoration and stays alive on a connected-display
   failure, then exits only after restoration succeeds.
5. Confirm disconnected baselines remain deferred without Safety blocked, HDR
   baselines restore immediately, and an ordinary mini-panel override survives
   closing the app panel.

These are owner retest instructions, not hardware verification evidence. AMD
writes remain hardware-unverified.

### Owner HDR retest for #88

Required before merge on the owner's NVIDIA-driven HDR display with a second
display in SDR. No smoke, native integration, desktop driving, process stops, or
real-display writes were run to implement #88. Unit and fake-native results do
not establish HDR restore safety or hardware acceptance. Use an independent
restoration guard with known original ramp hash and NVIDIA vibrance/hue values.

1. Start in SDR over a known automatic or manual target. Edit mild brightness and
   saturation values without saving, with a separate draft target on the SDR
   display. Enable HDR in Windows. Confirm immediate original output and exact
   baseline read-back on the HDR display, unchanged draft and Update/Discard
   actions, and unchanged draft output on the SDR display.
2. Check both app and mini panels. The HDR notice must explain original settings
   and disabled target values that apply when HDR is off. Check both themes and
   scrolling in the fixed-size, non-activating mini panel. Turn HDR off and
   confirm the unsaved draft reapplies. Repeat with a mini-panel override.
3. With HDR on, test Discard, End preview, a same-display profile switch, a switch
   to a profile without that target, and Default. The HDR display must stay at
   original settings. Turn HDR off after each and confirm the saved or intended
   target rather than the discarded edits.
4. Edit again, turn HDR on, then tray Exit and choose Discard. Confirm exact
   restoration and normal exit without an HDR deferral. Separately exercise the
   helper watchdog and parent-exit/EOF restoration under the owner's guarded
   hardware procedure, confirming the original ramp and vendor values before
   any relaunch. The implementation agent must not stop a running app.
5. Under a controlled restore failure or read-back mismatch in HDR, confirm
   Safety blocked, disabled inputs, retained baseline ownership, and repeated
   Retry or Exit failure until restoration can be confirmed. The HDR notice
   must not claim restoration succeeded. Confirm a disconnected display still
   retains its baseline for reconnect and explicit shutdown discards only
   unreachable restoration records.
6. Keep the restore failure present, turn HDR off, and Retry. A failure during
   baseline-first Apply must remain Safety blocked. With a restore held, queue a
   different foreground profile and then fail restoration. Confirm neither the
   current transition nor queued work changes SDR output after the failure.
7. Make an unsaved Edit or mini-panel override with different targets on both
   displays. Fail HDR restoration once, then allow Retry to succeed. Confirm the
   full draft and SDR output survive, editing still works, and HDR-off reapplies
   the draft. Separately save with Update profile while blocked, confirm the
   saved values and no new display writes, then recover with Retry.
8. After a failed HDR restore during Edit, end the preview and fail restoration
   on the SDR display instead. Retry must attempt that SDR restore and remain
   Safety blocked until it succeeds, with no profile writes during failure.
   After confirmation, the preview ends and the intended target resumes.
9. Fail an HDR continuation Retry, then allow restoration and choose End preview.
   Confirm all pending displays restore and control becomes Active without an
   additional Retry.

Record GPU/driver, display model, Windows HDR toggle method, original and final
ramp hashes and vendor values, logs, and any visual difference between read-back
and output. The owner's 2026-11-08 retest of #90, recorded on #88, covered steps
1 to 4 for HDR-on during an edit, HDR-off, Discard, a profile switch and tray
Exit on NVIDIA. The watchdog kill path, the mini-panel notice, a real restore
failure remain hardware-unverified. AMD restore under HDR was verified in #122.
HDR profile support is #89, below.

### Owner HDR retest for #89

Required before merge on the owner's NVIDIA-driven HDR display (G60SD) with a
second display in SDR. No smoke, native integration, desktop driving, process
stops, or real-display writes were run to implement #89. Unit and fake-native
results do not establish hardware behavior. NVIDIA saturation and hue under HDR
are owner-confirmed on the G60SD with HDR on (reported 2026-11-23). AMD under HDR is #122. Use an independent restoration guard. Before starting,
record the SDR baseline: ramp hash (the G60SD's known neutral hash is
`3432e90b96d6a0ac86e6989ffcf60cfd73415e57666fff3253d187eba5601edf`) and NVIDIA
vibrance/hue (expected 50/0). `npm run smoke:hdr` runs the native-only HDR
check when a display already reports HDR, and skips otherwise. It never toggles
HDR.

1. **Apply in HDR, with read-back.** With HDR on, select a profile whose
   G60SD target has saturation 70, hue 5%, and brightness 30. Confirm visible
   saturation and hue changes, no brightness change, and `DisplaySettingApplied`
   with `colorMode: "hdr"` and the expected saturation and hue values. Confirm
   NVIDIA Control Panel shows the same vibrance and hue. The app and mini panels
   must show the warning alert "ChromaShift isn't fully compatible with HDR.
   Some controls are disabled while HDR is on.", with Saturation and Hue enabled,
   and Brightness, Contrast and Gamma disabled at their target values with the
   tooltip "Disabled while HDR is on." The G60SD's display tab and its mini-panel
   select entry show the "HDR" badge before its name; the SDR display shows none.
2. **Preview and override in HDR.** Click another profile to preview, drag
   saturation and hue in the app panel, then make a mini-panel override. Each
   change must take effect on the G60SD while brightness stays at the baseline.
   Discard, Update profile and Hold to compare must behave as in SDR for
   saturation and hue.
3. **HDR on and off mid-Edit.** In SDR, edit the G60SD to brightness 30,
   saturation 85, hue 5% without saving, with a separate SDR draft on the second
   display. Turn HDR on. The brightness change must disappear while saturation
   and hue stay, and the draft and Update/Discard must stay. Turn HDR off. The
   full draft, including brightness 30, must reapply. Repeat with a mini-panel
   override.
4. **Untargeted HDR display during an override.** With the live profile
   applying saturation to the G60SD in HDR, start a mini-panel override that
   changes only the second display. The G60SD must keep its saturation. Then,
   during an override that started in SDR, turn HDR on: an untargeted G60SD
   returns to original settings, and the live profile's saturation comes back
   after the override ends.
5. **Exact restore.** In HDR, after each of Discard, End preview, a switch to a
   profile without a G60SD target, and tray Exit, confirm vibrance/hue return to
   the recorded baseline with `BaselineRestored`. Then kill the Electron
   process from outside during an HDR apply (watchdog/parent-exit path, under
   the guarded procedure). Before relaunching, confirm vibrance/hue and, after
   turning HDR off, the ramp hash match the recorded baseline.
6. **Start with HDR already on.** Quit ChromaShift. With HDR on, start it with
   a profile targeting the G60SD. Confirm `BaselineCaptured` with
   `colorMode: "hdr"` and saturation applied. Turn HDR off. The full vector must
   apply, and the native log's captured `gammaRampHash` must equal the known SDR
   hash. Exit, and confirm the ramp hash read from a fresh helper still matches
   the known SDR capture.
7. **Failure handling.** Under a controlled NVIDIA read-back failure in HDR
   (guarded procedure), confirm whole-display restoration. If the cleanup
   restoration also fails, confirm `BASELINE_RESTORE_FAILED`, Safety blocked,
   no further writes to either display, the retained draft, and recovery on
   Retry.

Record GPU/driver, display model, Windows HDR toggle method, the recorded and
final ramp hashes, vibrance/hue values, the `smoke:hdr` output, and logs.

`npm run native:test:integration` launches the real
`ChromaShift.DisplayService.exe`. It verifies:

- protocol version, service health, and heartbeat arming
- foreground application resolution
- stable physical and endpoint display identities
- primary display, adapter, HDR, capability, and current-state reporting
- explicit errors for unknown commands
- non-mutating topology refresh
- restore-aware shutdown
- ADLX runtime availability on the current machine

Its guarded watchdog case captures a real baseline, applies a mild gamma change,
stops Electron-side heartbeats, observes exact restoration and helper exit, then
starts a fresh helper and compares the restored gamma-ramp hash.

## Desktop smoke

`npm run smoke:desktop` builds and launches the actual Electron application. It
checks the sandboxed preload bridge and drives the visible app and mini panel
through Chromium debugging plus Windows interaction.

The restoration guard owns the first SDR display with brightness support. Pass
`-- --display-vendor=amd` (or another adapter vendor) to guard only a display on
that vendor, for example an AMD-driven display beside NVIDIA ones. A scoped run
also runs only that vendor's HDR check: `npm run smoke:hdr -- --display-vendor=amd`
checks only an AMD display that already reports HDR.

The close-retry presentation fixture uses the production close controller and
native dialog adapter with a fake restore error. It starts no DisplayService and
writes no displays. It checks the window-modal prompt, both button labels, the
native capture at `close-retry-guidance-native.png`, Keep open through native
Cancel, and a later successful close. Actual hardware restore failures remain
distinct from this presentation evidence. A deterministic two-window regression
covers renderer recovery during a pending close without starving either drain.

The flow covers independent profile navigation, the Automatic | Manual toggle
in expanded horizontal and collapsed vertical A / M forms, keeping the live profile when entering
Manual over a preview, row-menu activation, pill labels, shortcut tooltips,
Enabled/Disabled availability, paused presentation and explicit resume, profile editing,
per-display tabs, read-only parity, sidebar collapse, pointer and keyboard profile
reordering, cancelled drops, saved order, disabled rows, pinned Default, and list
edge scrolling, capability states,
compact trigger assignment chips and inline heading actions, the profile hotkey in the header actions before the unsaved-changes actions,
Triggers above color controls, live preview and rollback, Default and manual activation,
temporary mini-panel overrides,
Pause and Resume, diagnostics, theme states, profile deletion focus, app and mini
mutual exclusion, native caption behavior, mini-panel non-activation, tray
reopening, and renderer release.

The smoke asserts that Automatic and manual selection while Paused update intent
and remain Paused until explicit Resume. A fake-display runtime regression holds a
topology refresh across emergency restoration and checks that completing the
transition leaves original settings Paused without another profile apply. Native dark/light app and
collapsed-rail captures cover the toggle, live ring and preview/disabled badges.
The deterministic presentation tests cover Shift+Enter activation, clean Edit
preview eyes, and the single-pill precedence: Paused or Safety blocked, unsaved
hold, non-live preview, then Active mode. Safety blocked retains Retry; no native
fault is induced for these label and color checks.

The smoke retains the neutral new-profile, persistent preview-strip,
same-profile no-op, in-place header Update/Discard, truncated-name tooltip,
mini-panel ellipsis, override-hydration and native quit-Cancel checks from main.
After the first new-profile brightness edit, it holds Hold to compare by pointer,
Space and Enter in dark and light. Each hold checks the saved neutral guard
fingerprint, disabled saved sliders, the visible pressed state and the status text. Each
release checks the exact draft fingerprint. A native capture is taken while held
in each theme. Missing-target compare to Original settings is covered by the
fake-native integration test. The real panel-lifecycle step also holds compare in
the mini panel, checks saved and draft native fingerprints and retained unsaved
override state, and captures the visible native mini window in both themes.
The main-owned compare steps passed on hardware at ec829de in the app and mini
panel, in dark and light. The current fix-round additions await owner validation.
It explicitly dismisses any remaining profile menu before inline naming and
waits for the unselected-profile delete dialog to focus Cancel before choosing
an action. Intermittent assertions and native quit automation limits are tracked
in GitHub issue #81; their assertions remain in place.

It records and fires configurable shortcuts with no renderer alive, fires the
fixed `Ctrl+Alt+Windows+R` emergency restore shortcut, and verifies exact display
restoration before exit. Renderer and visible native-window screenshots are
written under `apps/desktop/out/smoke` for visual inspection. Native captures
include the app's Windows caption controls and the actual paused mini-panel
window without activating it. Development ChromaShift removes legacy bare
`Electron.lnk` shortcuts at startup and on normal exit. The development launcher, desktop
smoke, and development performance runner also clean it up after their child exits.
Cleanup checks the shortcut's target, arguments,
and application ID; packaged-app shortcuts and other Electron apps are preserved.
Owned leftovers are removed even when they existed before the run.

Panel lifecycle coverage uses the saved smoke profile, real panel windows, and
the existing independent restoration guard. It checks dirty Edit and override
caption close followed by a renderer-free tray interval and app reopen, mini
close control, both override handoffs through App view and Open settings,
and Edit rollback on app-to-mini. Main-owned `getState` confirms the ended
session and unchanged saved profile; guard fingerprints confirm the exact prior
native target. Dirty minimize keeps both session kinds. A click on a disposable
smoke-owned window checks Windows outside-click behavior. The native quit
warning checks Update / Discard / Cancel and cancels for both session kinds.
The close-retry presentation fixture still fakes restoration failure; it does
not establish hardware failure recovery.

### Owner checks for Hold to compare

For #80, main-owned compare passed on hardware at 5a2ebbe in both panels and
both themes. This fix round has deterministic coverage only. On a
supporting SDR display with a restoration guard, edit a
saved profile, then hold `Hold to compare` with the mouse, Space and Enter.
The displays show the saved values and return to the draft exactly on release.
Repeat with a profile that has no target for one display; that display shows
Original settings while held, with disabled control rows and no on-screen hint.
Keep a rename input open, type a name and press compare with the mouse; focus
and the typed name must survive the hold. Commit with Enter while still holding,
or Alt+Tab so input blur commits before compare releases. The name must survive
release without a color write during the hold. Scroll the app pane to the bottom;
the entire profile header and its actions must stay visible. Bring the display
tab bar into view while still scrolled and hold compare at its right edge.
With many displays, scroll the tab list horizontally; compare stays visible
outside the list, inside the same rounded bar. Rename must not change the header
height, and focusing an earlier color slider must scroll it below the header.
Release by dragging off the button, Alt+Tab,
minimize, the End preview shortcut, a profile hotkey and caption close. Close
must restore the exact prior target, and none may leave saved values applied
under a draft editor. Repeat pointer holds in the mini panel, including pointer
cancel, blur, close and the app handoff. A carried-in override offers compare in
the app without changing its session kind. Check that metadata-only edits never
show compare, color target additions/removals do, and both themes show a clear
pressed state without a Saved badge. While held, verify the tray keeps its unsaved
hold label and quitting still asks about changes, including when no renderer
flush acknowledgement arrives.

`mise.exe exec -- npm run smoke:compare` builds and runs only the compare flow.
After a build, use `mise.exe exec -- npm run smoke:compare -w @chromashift/desktop`
or `node apps/desktop/scripts/smoke.mjs --compare-only`. This early mode reuses
the full smoke's isolated launch, restoration guard, compare helpers, native
captures and exact exit-restoration check; it skips unrelated smoke fixtures.
It covers saved and missing targets, pointer/Space/Enter in the app, rename focus
and commits during a hold, stable header height and unobscured slider focus,
display-tab-bar holds from a scrolled pane, and mini pointer holds with
unchanged panel height. Mini compare must match Update profile's size, pill shape
and subtle surface. Both themes retain a clearly pressed state. The shared steps
also run in the full suite. The orchestrator reports `smoke:compare` passed at
5a2ebbe in the app and mini panel, in dark and light. No smoke was run for the
subsequent focus-ring fix.

`mise.exe exec -- npm run smoke:capability-log` builds and runs only the #102
check (`--capability-log-only`). It saves a mild profile for the guarded display,
then switches Manual and Automatic twice with three `getState()` refreshes after
each switch. The helper must log `DisplayCapabilityResolved` for the first
resolution of each display, then not again while capabilities stay unchanged,
while the switches still write the display. The same check runs early in the full
suite. HDR or topology changes during the run log new entries and fail it.

`mise.exe exec -- npm run smoke:hdr` builds and runs only the HDR checks
(`--hdr-only`): #89 for NVIDIA, then #122 for AMD. `-- --display-vendor=nvidia`
or `-- --display-vendor=amd` runs only one. Each check starts its own
DisplayService, which is also its restoration guard.

The #89 check runs only when an NVIDIA display already reports HDR with
saturation or hue support; otherwise it logs a skip. It confirms the Windows ramp controls
are unsupported, captures with `colorMode: "hdr"`, and checks that a brightness
request is refused with `HDR_UNSAFE` and no change. It then applies mild
saturation and hue (±5 vibrance, ±4 hue degrees), reads both back through
the capability report, restores, and confirms the original values. Shutdown
restores anything left. It never toggles HDR or writes a non-baseline ramp.

The #122 check runs only when an AMD display already reports HDR with an ADLX
control; otherwise it logs a skip. It confirms gamma is unsupported and every
ADLX control uses the AMD provider, captures with `colorMode: "hdr"`, applies
mild ADLX values near neutral, reads them back through the capability report,
restores, and confirms the original values. It sends only ADLX values, so a
mode change mid-run cannot route a gamma request through the SDR path; the
native allowlist tests cover the gamma refusal. The full suite runs both
checks before its other steps.

### Owner checks for panel close and handoff

For #87, the implementation agent updates and syntax-checks the smoke script
without running smoke, native integration, or driving the desktop. The owner
runs `npm run smoke:desktop` on interactive hardware with its restoration guard.
Automated verification and these pending owner checks are separate evidence.

Use mild changes on a supporting SDR display and keep a restoration guard.
Record the saved profile, activation mode, and exact native target before each
case. Repeat rollback checks from Automatic and Manual.

| Action                            | Owner steps and expected result                                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| App caption close / close-to-tray | Make an unsaved Edit, close, and reopen. Repeat with a mini override carried into the app. Both end the session, leave the saved profile unchanged, and restore the exact prior target silently.                   |
| Mini close control                | Change a mini value, press Close mini panel, and reopen. The override ended and the exact prior target is restored.                                                                                                |
| Mini to app                       | Change a mini value, then use App view. Repeat with Open settings. Both open the unsaved draft with the override still applied and Update / Discard available.                                                     |
| App to mini                       | Carry an override into the app, then open mini through its shortcut or tray. The override stays applied. Repeat with a dirty Edit; that Edit rolls back before the app renderer is released.                       |
| App minimize                      | Minimize and restore with each session kind. Unsaved values stay applied and automatic switching stays on hold.                                                                                                    |
| Quit / tray Exit                  | For each session kind, verify Update / Discard / Cancel. Cancel keeps the session, Update saves before restore-safe shutdown, and Discard shuts down without saving. Repeat caption close when configured to quit. |
| Windows outside click             | With a mini override applied, click outside the panel. It stays visible and applied.                                                                                                                               |

Also verify Update profile and Discard changes while each panel is open. For a
restoration failure, use a controlled failure fixture first: app close keeps the
existing retry dialog; mini close stays visible with Safety blocked and Retry.
Retry must confirm restoration before the prior target resumes. A real driver
failure remains a separate hardware check. Close during a pending preview write
must wait and restore the exact prior target, without a late draft write.

The #91 deterministic regressions cover a first mini slider change closed before
the 120 ms debounce, stale requests after reopening the retained mini renderer,
and a new dirty Edit opened during app handoff or mini-close restoration. They
also cover repeated closes, a second close or handoff after reopening during
rollback, delayed saved-profile lookup, and restoration failure with a new Edit
queued. Main lifetime checks are exercised without renderer timer cancellation.
For owner retesting, close immediately after the first mini slider movement and
reopen within five seconds. Confirm no late override appears. Reopen the app and
start a dirty Edit while handoff or mini-close restoration is pending; the new
draft must remain active after the old restore completes. Repeated close and
handoff actions must still honor their latest explicit action. These hardware
and native-window checks remain separate from deterministic verification.

After a build, `node apps/desktop/scripts/smoke.mjs --updates-only` runs the
About update flow against the public Cloudflare release feed, verifies that navigation
retains the last successful check, and captures the visible native window before
and after checking. It uses the same isolated user data and restoration guard as
the full smoke. Deterministic tests cover newer installers, preview and stable
channels, failed requests, timeouts, download URL validation, manifest agreement,
publisher signatures, cache tampering, and restoration before installer launch.

After a build, `node apps/desktop/scripts/smoke.mjs --shortcuts-only` checks the
compact shortcut editor in the real Electron window using isolated user data and
the restoration guard. It covers capture before Save, registration, rejected
reserved bindings, cancellation, keyboard focus, removal, hover, and the overflow
menu. Native window captures of the idle, hover, recording, draft, menu, and
rejected states, plus light-theme captures, are written under
`apps/desktop/out/smoke`.

Phase-4 desktop smoke changes:

- Scope neutral-action selectors to their control and use `Reset to neutral`.
- Check percentage, hue-degree, and two-decimal gamma labels, neutral markers, and
  the absence of numeric stepper controls. Check computed hue and saturation
  gradients so theme backgrounds cannot silently clear them.
- Exercise app-panel inline value Enter, blur, and Escape, value arrow keys, and
  wheel adjustment on the slider and the open value editor using mild brightness
  changes. Scrolling over a closed value changes nothing. Mini-panel values stay
  plain text after a click and ignore the wheel.
- Capture both themes with hatched gamma limits and the sixth temperature row
  while Paused. Restore the saved fixture before Resume and verify unchanged
  native display state. These presentation values are never applied to hardware.
- Capture the app's color controls in dark and light native windows.
- Include preview and control state in timeout diagnostics.

Outstanding human hardware matrix: apply each gamma/brightness corner on real
displays and record the display model, GPU, driver version, accepted/rejected
values, and exact restoration. Include driver-rejected ramps inside the envelope.
AMD writes are verified only on the integrated RDNA 2 record below. Neither
fixtures nor desktop smoke replace this matrix.

In-app download and installation run only in packaged Windows builds. Before a
release, validate a signed installed build against a newer signed release using
the normal package restoration guard. An unsigned local build must reject
automatic installation; a development launch exercises checking only.

`node apps/desktop/scripts/update-download-smoke.mjs` checks the production release
feed, downloads the real signed preview.10 installer from a preview.9 test
identity, and revalidates its hash and publisher against the supplied signed
application. Optional arguments are the signed app path, source version, and
target version. The harness reads that application's packaged updater
configuration, uses an isolated cache, starts no display helper, and never runs
NSIS. It proves the download and verification path, not an installed upgrade.

`npm run smoke:desktop:crash` forcibly terminates Electron and requires the
detached helper to restore before exiting. `npm run
smoke:desktop:native-recovery` terminates the exact baseline-free helper owned by
the test process and requires a bounded version, health, and topology handshake
before the normal smoke sequence continues.

## Package and performance smoke

`npm run package:win` publishes the self-contained helper with replaceable
`NvAPIWrapper.dll`, builds the Windows x64 app, and enforces budgets for the
installer, unpacked application, ASAR, helper, FFmpeg, and locales.

`npm run smoke:package` checks the external helper and license layout, production
fuses and CSP, helper handshake, baseline capture and restoration, unpacked and
installed Electron launches, silent install, in-place upgrade, restore-safe exit,
and uninstall while the installed app is running. Uninstall must stop that process
and remove the application directory and Start menu shortcut while preserving
profile data.

Also inspect the visible Start menu after uninstall. Windows 11 24H2 and 25H2
can retain a dead entry after the shortcut and shell app registration are gone.
Microsoft documents this [Start menu cache issue](https://jpwinsup.github.io/blog/2026/04/16/Shell/Explorer/installed-applications-dont-appear-in-new-StartMenu/)
and a workaround of refreshing the current user's `StartMenuExperienceHost`
process. Distinguish this from a remaining shortcut by checking both user and
common Start menu folders and `Get-StartApps`. Application cleanup must not
automatically restart the user's shell or delete their Start menu database.

`npm run measure:performance` measures packaged startup, app-to-mini and app
reopen latency, visible, mini, and tray private memory, renderer release, idle
CPU, and package footprint. The current budgets and measurements live in
`performance.md`.

## Current hardware evidence

### Learned gamma limits, issue #82

Deterministic coverage includes both retry directions, fractional values and
neutral termination, accepted read-back, no restore between rejected attempts,
final restoration and diagnostics, and unchanged HDR gating. Fake-native tests
cover persistence, activation, Preview/Edit/Temporary override, multi-endpoint
convergence, quiet profile updates, baseline invalidation, Reset, and invalid
stored data retention. Core fixtures validate the new schema-v1 slice; native
protocol tests validate protocol-v2 results. The website retains the starting
envelope because its demo has no real display identity or captured baseline.
Review regressions cover protocol-v1 write rejection, renderer-independent
emergency handling after failed negotiation, unconfirmed persisted limits,
editor and preview baseline changes, disconnected/HDR/unsupported target
preservation, and effective brightness after mixed-endpoint filtering.
Round-four regressions retain all three re-review probes. They cover offline
product/tray/shutdown reachability, recovery only after negotiation, persistent
compatibility status without incompatible retries, invalid configuration
retention, stale panel selections across cancellation/close/reopen and main
activation queues, and a newer navigation remaining actionable after an older
Update finishes.

Owner manual checks, when desktop and hardware runs resume:

1. Use an isolated development data directory and a restoration guard. Record
   display model, stable ID, GPU, driver, SDR mode, baseline hash, and mild
   starting values. Do not force extreme gamma to manufacture a rejection.
2. If normal editing encounters a real rejection, verify 0.05 steps toward
   neutral, the first accepted value in the slider, hatched limits, and the
   note's explanation on hover. Check both panels and both themes. Confirm
   that other unsaved edits survive. Diagnostic logs must
   identify the request, display, accepted bound, and captured baseline.
3. Restart after confirmed restoration. Apply and open a previously saved
   out-of-range profile, including an imported profile. Before normal capture
   confirms the baseline, verify the starting range, no learned note, and no
   permanent clamp. After matching capture, verify quiet permanent clamping.
   Confirm Preview, Edit, and mini-panel overrides obey the range.
4. In Settings → Displays, reset one display. Its range returns to the starting
   envelope and the note disappears, with no display write. Other displays and
   previously clamped saved profile values remain intact.
5. After confirmed exit, change the display's calibration externally. Start a
   new session and capture before applying mild settings. Confirm changed
   captured hashes invalidate the old limits, without recapturing modified
   output during a session. Check separate brightness levels.
6. Verify exact Original settings after cancel and shutdown. Check HDR remains
   restore-only. Exhaustion and read-back faults stay deterministic fake tests
   unless a dedicated hardware fault study is authorized.
7. In an isolated development install, simulate an unavailable or incompatible
   helper before launch. Test explicit and tray-start launches. After dismissing
   the dialog, verify tray navigation, the app, diagnostics, and Exit remain
   reachable. A mismatch keeps its compatibility status and permits no display
   writes or recovery loop. Press the emergency shortcut repeatedly, then
   reinstall matching files and restart to confirm normal negotiation.
8. Delay mini-panel preview cancellation, choose a profile or Automatic, then
   close or hand off to the app. Releasing cancellation must not issue a new
   activation. Reopen and verify fresh selections, tray selections, and shortcuts.
   In a dirty app-panel navigation dialog, delay Update and send a newer tray
   destination. After saving, the newer dialog must remain actionable and lead
   to that destination.

The display-free learned-limits smoke fixture seeds the persisted slice and
checks the production controls and Reset action. It causes no GDI rejections or
display writes. Theme changes call production `applyColorScheme`, wait for a
computed-color change, and assert different dark and light colors before capture.
Smoke remains an owner-run gate; automated verification does
not establish hardware acceptance. AMD is verified only on the integrated RDNA 2
record below.

The current reference host is Windows 11 with an NVIDIA RTX 5090 driving the
Odyssey G60SD. For the #119 record, the ASUS VG278 moved to the motherboard HDMI
output of the Ryzen 9 9950X3D integrated AMD Radeon Graphics (RDNA 2, ADLX 1.4).
For the #122 record, the G60SD moved to that output with Windows HDR on.
The exact values are in `display-research.md`.

Verified on this host:

- Windows gamma capture, mild apply, exact read-back, and exact restoration
- NVIDIA saturation and hue apply, read-back, and restoration
- foreground events for normal Windows applications
- two stable display endpoints and physical-panel grouping
- parent-exit and heartbeat-timeout restoration
- baseline-free helper recovery
- Historical SDR to HDR to SDR apply deferral and reapply with exact final
  restoration
- #88 restore-only writes under HDR on NVIDIA, with read-back: HDR-on during an
  edit, HDR-off, Discard, a profile switch and tray Exit (owner retest of #90,
  recorded on #88)
- active Edit during DisplayPort disconnect, cancel while absent, reconnect, and
  reapply to the same stable display
- HDMI disconnect and reconnect with stable identity and exact restoration
- packaged install, upgrade, restore-safe exit,
  uninstall, retained profiles, and performance budgets
- #119 on the integrated AMD display beside the NVIDIA display: ADLX
  brightness, contrast, saturation, hue, and color temperature, with product
  neutral writing AMD neutral; gamma through the Windows ramp; exact read-back;
  exact restoration on explicit restore, helper stop, and heartbeat watchdog;
  and `smoke:desktop -- --display-vendor=amd`
- #122 on the integrated AMD display with HDR on: ADLX brightness, contrast,
  saturation, hue, and color temperature applied, visible, read back, and
  restored exactly; values and restores held across HDR off and on; gamma stays
  SDR-only; and `smoke:hdr -- --display-vendor=amd`
- #89 NVIDIA saturation and hue while HDR is on, owner-confirmed on the G60SD with HDR on (reported 2026-11-23)

The exact initial hardware values, hashes, provider limits, and identifiers live
in `display-research.md`. Package and runtime measurements live in
`performance.md`.

Not hardware-verified:

- AMD writes on a discrete Radeon card, and AMD-driven multi-monitor behavior,
  including the #124 rule that a host with several AMD-capable displays maps
  them to ADLX only by EDID serial
- The NVIDIA watchdog and real restore-failure paths under HDR
- mixed-GPU display control
- suspend and resume, lock and unlock, refresh-rate and primary-display changes
- NVIDIA driver reset
- a hung Electron parent or a helper failure while it may own a baseline
- clean-VM reputation and SmartScreen behavior

These are issue-driven follow-up tests, not claims implied by CI or the current
NVIDIA record.
