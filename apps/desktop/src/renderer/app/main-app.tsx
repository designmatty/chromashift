import { Alert, Button, CloseButton, Flex, Icon, Stack, Text, VStack } from '@chakra-ui/react'
import { Power } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ActivationMode, ColorProfile } from '@chromashift/core'
import { Empty, TitleBar } from '@/components/layout/presentational'
import { Tooltip } from '@/components/ui/tooltip'
import { DisplaysView } from '@/features/settings/displays-view'
import { DiagnosticsPanel } from '@/features/settings/diagnostics-panel'
import { ProfileDetail } from '@/features/profiles/profile-detail'
import { PROFILE_HEADER_HEIGHT } from '@/features/profiles/profile-layout'
import { ProfileList } from '@/features/profiles/profile-list'
import { ProfileActionDialog } from '@/features/profiles/profile-action-dialog'
import {
  liveProfile,
  shouldPreviewProfile,
  isProfileClickNoop,
  replacesPreviewInPlace,
  previewBannerVisible,
  discardPlan,
  updatePlan
} from '@/features/profiles/app-preview-state'
import { DeleteProfileDialog } from '@/features/profiles/delete-profile-dialog'
import { applyOverrideTargets } from '@/features/profiles/override-targets'
import {
  commitAppPreview,
  deleteAppProfile,
  revertAppPreview,
  saveAppPreview
} from '@/features/profiles/app-preview-actions'
import { usePreviewDraft } from '@/features/profiles/use-preview-draft'
import { AboutPanel } from '@/features/settings/about-panel'
import { SettingsNav } from '@/features/settings/settings-nav'
import { SettingsPanel } from '@/features/settings/settings-panel'
import { ShortcutsPanel } from '@/features/settings/shortcuts-panel'
import { AppTour } from '@/features/tour/app-tour'
import {
  APP_TOUR_STEPS,
  hasSeenAppTour,
  markAppTourSeen,
  shouldAutoStartAppTour
} from '@/features/tour/tour-steps'
import { useProductTheme } from '@/hooks/use-product-theme'
import { run } from '@/lib/product-result'
import type { AppPanelView, ProductError, ProductResult, ProductState } from '@shared/product-api'
import { formatShortcutAccelerator } from '@shared/shortcut-constants'
import { autoSwitchingOnHold, hasUnsavedSession } from '@shared/unsaved-changes'
import {
  appSessionDraft,
  initialAppView,
  shouldEndPreviewOnMinimize
} from '@/features/profiles/app-preview-state'

import {
  controlPill,
  modeToggleDecision,
  previewMarkerProfileId
} from '@/features/profiles/control-presentation'

const LAST_PROFILE_KEY = 'chromashift.app-panel.selected-profile'
const LAST_VIEW_KEY = 'chromashift.app-panel.view'
const SIDEBAR_COLLAPSED_KEY = 'chromashift.app-panel.sidebar-collapsed'

/** Identifies one main preview session, so cleanup never ends a newer one. */
interface SwitchedSession {
  sessionId: number
  profileId: string
}

function switchedSession(preview: ProductState['preview']): SwitchedSession | null {
  return preview.state === 'active'
    ? { sessionId: preview.sessionId, profileId: preview.profileId }
    : null
}

export function MainApp({ product }: { product: ProductState }): React.JSX.Element {
  const [view, setView] = useState<AppPanelView>(() => initialAppView(product, readLastView()))
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true'
  )
  const [selectedId, setSelectedId] = useState(() => appSessionDraft(product)?.id ?? null)
  const [error, setError] = useState<ProductError | null>(null)
  const [busy, setBusy] = useState(false)
  const [namingProfileId, setNamingProfileId] = useState<string | null>(null)
  const [profilePendingDeletion, setProfilePendingDeletion] = useState<ColorProfile | null>(null)
  // Destination of a preview-to-preview switch, keeping the banner mounted
  // while the previous session rolls back and the next one starts.
  const [pendingPreviewId, setPendingPreviewId] = useState<string | null>(null)
  // A profile destination lets the unsaved-changes choice replace the session in place.
  const [pendingContinuation, setPendingContinuation] = useState<{
    work: () => Promise<void>
    destination?: ColorProfile
  } | null>(null)
  const [pendingDisable, setPendingDisable] = useState<{
    profile: ColorProfile
    accelerator: string
  } | null>(null)
  const [tourOpen, setTourOpen] = useState(() =>
    shouldAutoStartAppTour({
      seen: hasSeenAppTour(),
      view: initialAppView(product, readLastView()),
      status: product.chromaShift.status,
      dirty: hasUnsavedSession(product.preview),
      hasUnsavedPreview: hasUnsavedSession(product.preview),
      modalOpen: false
    })
  )
  const taskTail = useRef(Promise.resolve())
  const actionVersion = useRef(0)
  const runningVersion = useRef(0)
  const queuedTasks = useRef(0)
  const followingLive = useRef(true)
  const locallyEdited = useRef(false)
  // A session a profile switch gave up without ending it (#78), until a start
  // replaces it or it ends. Only the newest profile switch may take it over.
  const handedOff = useRef<SwitchedSession | null>(null)
  const newestSwitch = useRef(0)
  const savedSelection =
    product.configuration.profiles.find((profile) => profile.id === selectedId) ?? null
  const {
    draft,
    dirty,
    canCompare,
    comparing,
    pressCompare,
    releaseCompare,
    updateDraft: changeDraft,
    resetTo: resetDraft,
    invalidateSync,
    settlePreview,
    handOffPreview,
    rollbackPreview
  } = usePreviewDraft({
    kind: 'edit',
    session: product.preview,
    enabled: view === 'profiles' && !busy && product.chromaShift.status === 'active',
    onError: setError,
    initialDraft: () => appSessionDraft(product),
    initialDirty: () => hasUnsavedSession(product.preview),
    savedProfile: savedSelection,
    gammaLimits: product.gammaLimits,
    capabilityReports: product.capabilityReports
  })
  const selected = savedSelection ?? liveProfile(product)
  const activeSession = product.preview.state === 'active' ? product.preview : null
  const temporaryOverride = activeSession?.kind === 'override' ? activeSession : null
  const currentProfileId = liveProfile(product)?.id ?? null
  const inSettings = view !== 'profiles'
  useEffect(() => {
    if (view === 'profiles' && selected?.id !== undefined)
      void run(window.chromaShift.openProfile(selected.id), setError)
  }, [view, selected?.id])
  useProductTheme(product.settings.theme)
  useEffect(() => {
    localStorage.setItem(LAST_VIEW_KEY, view)
  }, [view])
  useEffect(() => {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(sidebarCollapsed))
  }, [sidebarCollapsed])
  useEffect(() => {
    if (selectedId === null) localStorage.removeItem(LAST_PROFILE_KEY)
    else localStorage.setItem(LAST_PROFILE_KEY, selectedId)
  }, [selectedId])
  useEffect(() => {
    // Main can still publish an older dirty draft after the user has reverted it.
    if (!dirty && !locallyEdited.current && selected !== null) {
      const unsaved = hasUnsavedSession(product.preview) && activeSession?.profileId === selected.id
      resetTo(unsaved ? appSessionDraft(product) : selected, { dirty: unsaved })
    }
  }, [selected, activeSession?.profileId, activeSession?.kind])
  useEffect(() => {
    if (followingLive.current && !dirty && activeSession === null) setSelectedId(currentProfileId)
  }, [currentProfileId, activeSession, dirty])
  useEffect(() => {
    if (pendingPreviewId !== null && activeSession?.profileId === pendingPreviewId)
      setPendingPreviewId(null)
  }, [activeSession, pendingPreviewId])

  function updateDraft(profile: ColorProfile): void {
    locallyEdited.current = true
    changeDraft(profile)
  }
  function resetTo(profile: ColorProfile | null, options?: { dirty?: boolean }): void {
    locallyEdited.current = false
    resetDraft(profile, options)
  }

  async function value<T>(request: Promise<ProductResult<T>>): Promise<T> {
    const result = await request
    if (!result.ok) throw result.error
    return result.value
  }
  // Serialize buffered main requests and clicks arriving before the busy paint.
  function perform(work: () => Promise<void>): void {
    const version = ++actionVersion.current
    queuedTasks.current += 1
    setBusy(true)
    taskTail.current = taskTail.current.then(async () => {
      runningVersion.current = version
      setError(null)
      try {
        await releaseCompare()
        await work()
      } catch (cause) {
        setError(
          typeof cause === 'object' && cause !== null && 'code' in cause
            ? (cause as ProductError)
            : {
                code: 'OPERATION_FAILED',
                message: cause instanceof Error ? cause.message : String(cause)
              }
        )
      } finally {
        queuedTasks.current -= 1
        setBusy(queuedTasks.current > 0)
      }
    })
  }
  function isCurrentAction(): boolean {
    // Queued product commands still finish in order. Their older UI decisions
    // must not overwrite a selection or destination accepted while they waited.
    return runningVersion.current === actionVersion.current
  }
  async function action<T>(
    request: Promise<ProductResult<T>>,
    done?: (result: T) => void
  ): Promise<boolean> {
    const result = await run(request, setError)
    if (result !== undefined) done?.(result)
    return result !== undefined
  }
  async function returnToLive(): Promise<void> {
    const profile = liveProfile(await value(window.chromaShift.getState()))
    if (!isCurrentAction()) return
    setPendingPreviewId(null)
    followingLive.current = true
    setSelectedId(profile?.id ?? null)
    resetTo(profile)
  }
  async function rollback(): Promise<void> {
    handedOff.current = null
    await rollbackPreview(true)
    const state = await value(window.chromaShift.getState())
    if (state.preview.state === 'active')
      throw new Error('The preview could not be ended. Try again.')
  }
  async function updateProfile(profile = draft): Promise<void> {
    if (profile === null) return
    const saved = await commitAppPreview(profile, settlePreview, window.chromaShift)
    if (isCurrentAction()) resetTo(saved)
  }
  // Header Update stays on the shown profile. Only the live profile commits and
  // ends its session; any other profile saves while its preview keeps running.
  async function updateShownProfile(): Promise<void> {
    if (draft === null) return
    const state = await value(window.chromaShift.getState())
    if (updatePlan(state, draft.id) === 'commit') {
      await updateProfile()
      await returnToLive()
      return
    }
    const saved = await saveAppPreview(draft, settlePreview, window.chromaShift)
    if (!isCurrentAction()) return
    followingLive.current = false
    setSelectedId(saved.id)
    resetTo(saved)
  }
  // Header Discard stays on the shown profile, previewing its saved values as
  // if it had just been clicked.
  async function discardShownChanges(): Promise<void> {
    const profileId = draft?.id ?? selected?.id
    if (profileId === undefined) return
    await settlePreview()
    const state = await value(window.chromaShift.getState())
    if (!isCurrentAction()) return
    const saved = state.configuration.profiles.find((item) => item.id === profileId)
    const plan = discardPlan(state, saved)
    if (plan === 'returnToLive' || saved === undefined) {
      await rollback()
      await returnToLive()
      return
    }
    followingLive.current = false
    setSelectedId(saved.id)
    if (plan === 'revertSession') {
      await revertAppPreview(saved, settlePreview, window.chromaShift)
      if (isCurrentAction()) resetTo(saved)
      return
    }
    const previews = shouldPreviewProfile(state, saved)
    if (previews) setPendingPreviewId(saved.id)
    try {
      await rollback()
      if (!isCurrentAction()) return
      resetTo(saved)
      if (previews) await value(window.chromaShift.startPreview(saved, 'preview'))
    } catch (cause) {
      setPendingPreviewId(null)
      throw cause
    }
  }
  function continueAfterChanges(work: () => Promise<void>, destination?: ColorProfile): void {
    void releaseCompare()
    if (dirty) {
      const version = ++actionVersion.current
      requestAnimationFrame(() => {
        if (version === actionVersion.current) setPendingContinuation({ work, destination })
      })
    } else {
      perform(work)
      // A profile switch replaces or ends a handed-off session itself.
      if (destination !== undefined) newestSwitch.current = actionVersion.current
    }
  }
  // Save in the session, as header Update does, so the next preview can replace it.
  async function saveBeforeSwitch(): Promise<void> {
    if (draft === null) return
    const saved = await saveAppPreview(draft, settlePreview, window.chromaShift)
    if (isCurrentAction()) resetTo(saved)
  }
  function resolveChanges(update: boolean): void {
    const next = pendingContinuation
    if (next === null) return
    perform(async () => {
      // Switching to another profile's Preview replaces this session in place
      // (#78). The choice still saves or drops the draft, but never ends the
      // session first, so the displays do not show the live target in between.
      const state = await value(window.chromaShift.getState())
      const previous =
        next.destination !== undefined && replacesPreviewInPlace(state, next.destination)
          ? switchedSession(state.preview)
          : null
      if (update) await (previous !== null ? saveBeforeSwitch() : updateProfile())
      else {
        await (previous !== null ? handOffPreview() : rollback())
        if (isCurrentAction()) resetTo(selected)
      }
      if (previous !== null) handedOff.current = previous
      setPendingContinuation((current) => (current === next ? null : current))
      try {
        if (isCurrentAction()) await next.work()
      } finally {
        // If no switch replaced it, the choice still ends this session, as
        // before, unless main keeps it for Retry or a newer switch takes it over.
        if (previous !== null)
          await (isCurrentAction() ? settleUnreplaced(previous) : releaseHandedOff())
      }
    })
    if (next.destination !== undefined) newestSwitch.current = actionVersion.current
  }
  // End a session that no switch replaced, as the old rollback-first order
  // would have, but only while it is still main's active session under Active
  // control. A session main keeps for Retry stays, and the editor shows it.
  async function settleUnreplaced(session: SwitchedSession): Promise<void> {
    if (handedOff.current?.sessionId === session.sessionId) handedOff.current = null
    const state = await value(window.chromaShift.getState())
    const preview = state.preview
    if (
      preview.state !== 'active' ||
      preview.sessionId !== session.sessionId ||
      preview.profileId.toLowerCase() !== session.profileId.toLowerCase()
    )
      return
    if (state.chromaShift.status === 'active') {
      await rollback()
      return
    }
    if (!isCurrentAction()) return
    setPendingPreviewId(null)
    const saved =
      state.configuration.profiles.find(
        (item) => item.id.toLowerCase() === preview.profileId.toLowerCase()
      ) ?? null
    const unsaved = hasUnsavedSession(preview)
    followingLive.current = false
    setSelectedId(saved?.id ?? preview.profileId)
    resetTo(unsaved ? appSessionDraft(state) : saved, { dirty: unsaved })
  }
  // A superseded switch leaves its handed-off session only to a newer profile
  // switch, which replaces or ends it. After any other newer action the session
  // would stay applied under the destination's banner, so it ends here.
  async function releaseHandedOff(): Promise<void> {
    setPendingPreviewId(null)
    const session = handedOff.current
    if (session === null || newestSwitch.current === actionVersion.current) return
    await settleUnreplaced(session)
  }
  async function openProfile(profile: ColorProfile): Promise<void> {
    if (!isCurrentAction()) return await releaseHandedOff()
    const before = await value(window.chromaShift.getState())
    if (!isCurrentAction()) return await releaseHandedOff()
    // Main replaces a Preview or Edit in place (#78): the displays go from the
    // current profile's values to the destination's without the live target.
    const previous = replacesPreviewInPlace(before, profile)
      ? switchedSession(before.preview)
      : null
    if (previous !== null) setPendingPreviewId(profile.id)
    // Every exit before main accepts the destination settles the previous session.
    let previousSettled = previous === null
    const settlePrevious = async (): Promise<void> => {
      if (previousSettled) return
      previousSettled = true
      await settleUnreplaced(previous!)
    }
    const superseded = async (): Promise<void> => {
      previousSettled = true
      await releaseHandedOff()
    }
    try {
      const keepingOverride =
        before.preview.state === 'active' &&
        before.preview.kind === 'override' &&
        before.preview.profileId === profile.id
      if (before.chromaShift.status !== 'active') {
        // Paused or recovering control owns any earlier handed-off session.
        handedOff.current = null
        await settlePreview()
      } else if (previous !== null) {
        await handOffPreview()
        handedOff.current = previous
      } else if (!keepingOverride) await rollback()
      if (!isCurrentAction()) return await superseded()
      await value(window.chromaShift.openProfile(profile.id))
      const state = await value(window.chromaShift.getState())
      if (!isCurrentAction()) return await superseded()
      const current = state.configuration.profiles.find((item) => item.id === profile.id)
      if (current === undefined) {
        setPendingPreviewId(null)
        return await settlePrevious()
      }
      followingLive.current = liveProfile(state)?.id === current.id
      setSelectedId(current.id)
      resetTo(keepingOverride ? appSessionDraft(state) : current, { dirty: keepingOverride })
      setView('profiles')
      // The pending destination clears once its session reaches the renderer.
      if (shouldPreviewProfile(state, current)) {
        // Main replaces the session, or restores or retains it if the start fails.
        if (previous !== null) handedOff.current = null
        await value(window.chromaShift.startPreview(current, 'preview'))
        previousSettled = true
      } else {
        setPendingPreviewId(null)
        await settlePrevious()
      }
    } catch (cause) {
      setPendingPreviewId(null)
      // A rejected start can leave the previous session running, for example
      // after an admission rejection. It is never cancelled blindly.
      await settlePrevious()
      throw cause
    }
  }
  function selectProfile(profile: ColorProfile): void {
    if (isProfileClickNoop(view, profile.id, selected?.id ?? null)) return
    if (!dirty) {
      followingLive.current = profile.id === currentProfileId
      setSelectedId(profile.id)
      resetTo(profile)
      setView('profiles')
    }
    continueAfterChanges(() => openProfile(profile), profile)
  }
  function selectActivation(profileId: string | null): void {
    const lifetime = window.chromaShift.getPanelLifetime()
    if (lifetime === null) return
    continueAfterChanges(async () => {
      await rollback()
      if (!isCurrentAction() || window.chromaShift.getPanelLifetime() !== lifetime) return
      await value(
        profileId === null
          ? window.chromaShift.enableAutomatic(lifetime)
          : window.chromaShift.activateProfile(profileId, lifetime)
      )
      await returnToLive()
    })
  }
  function selectMode(requested: ActivationMode['kind']): void {
    // Pin the live row the user saw, before rollback can release queued automation.
    const decision = modeToggleDecision(
      product.chromaShift.intendedMode,
      requested,
      currentProfileId
    )
    if (decision === null) return
    selectActivation(decision.kind === 'automatic' ? null : decision.profileId)
  }
  function navigate(nextView: AppPanelView): void {
    if (nextView === view) return
    if (!dirty) setView(nextView)
    continueAfterChanges(async () => {
      if (view === 'profiles' && temporaryOverride === null) await rollback()
      await returnToLive()
      // Clean navigation already painted its destination. Replaying it after
      // queued work can overwrite a newer click, such as Back from About.
      if (dirty && isCurrentAction()) setView(nextView)
    })
  }
  // Main's buffered navigation wins over initial selection.
  useLayoutEffect(() => {
    window.chromaShift.onAppPanelNavigation(navigate)
  })
  useEffect(() => {
    const endAppPreview = (includeOverride = false) => {
      invalidateSync()
      setPendingContinuation(null)
      perform(async () => {
        if (includeOverride || temporaryOverride === null) await rollback()
        await returnToLive()
      })
    }
    window.chromaShift.onAppPanelClosed(endAppPreview)
    window.chromaShift.onAppPanelMinimized(() => {
      void releaseCompare()
      if (shouldEndPreviewOnMinimize(dirty)) endAppPreview(true)
    })
  })
  function endPreview(): void {
    continueAfterChanges(async () => {
      await rollback()
      await returnToLive()
    })
  }
  useLayoutEffect(() => {
    window.chromaShift.onEndPreviewRequested((request) => {
      void releaseCompare()
      if (
        activeSession !== null &&
        activeSession.kind !== 'override' &&
        activeSession.profileId === request.profileId &&
        activeSession.sessionId === request.sessionId &&
        window.chromaShift.getPanelLifetime() === request.lifetime
      ) {
        // The renderer may have buffered edits that did not reach main before
        // its flush timeout. A prompt must also be visible in that case.
        if (dirty) void run(window.chromaShift.openAppPanel('profiles'), setError)
        endPreview()
      }
    })
  })
  function requestProfileDeletion(profile: ColorProfile): void {
    requestAnimationFrame(() => setProfilePendingDeletion(profile))
  }
  function confirmProfileDeletion(): void {
    const profile = profilePendingDeletion
    if (profile === null) return
    perform(async () => {
      await deleteAppProfile(profile.id, rollback, window.chromaShift)
      // Reselect before closing: the dialog restores focus to the selected
      // profile row when it closes, and the deleted row is gone by then.
      if (selected?.id.toLowerCase() === profile.id.toLowerCase()) await returnToLive()
      setProfilePendingDeletion(null)
    })
  }
  function toggleProfileEnabled(profile: ColorProfile): void {
    continueAfterChanges(async () => {
      const state = await value(window.chromaShift.getState())
      const current = state.configuration.profiles.find((item) => item.id === profile.id)
      if (current === undefined) return
      if (current.id === selectedId) followingLive.current = false
      const binding = state.settings.shortcutBindings.find(
        (item) =>
          item.action.kind === 'profile' &&
          item.action.profileId.toLowerCase() === current.id.toLowerCase()
      )
      if (current.enabled && binding !== undefined) {
        const version = runningVersion.current
        requestAnimationFrame(() => {
          if (version !== actionVersion.current) return
          setPendingDisable({
            profile: current,
            accelerator: formatShortcutAccelerator(binding.accelerator)
          })
        })
      } else {
        const saved = await value(
          window.chromaShift.saveProfile({ ...current, enabled: !current.enabled })
        )
        if (isCurrentAction() && saved.id === selectedId) resetTo(saved)
      }
    })
  }
  function createProfile(copy?: ColorProfile): void {
    continueAfterChanges(async () => {
      await rollback()
      const profile = await value(
        copy === undefined
          ? window.chromaShift.createProfile('New profile')
          : window.chromaShift.duplicateProfile(copy.id)
      )
      if (!isCurrentAction()) return
      await openProfile(profile)
      if (copy === undefined && isCurrentAction()) setNamingProfileId(profile.id)
    })
  }
  const savedProfile = draft ?? selected
  const shownProfile =
    !dirty &&
    temporaryOverride !== null &&
    savedProfile !== null &&
    temporaryOverride.profileId === savedProfile.id
      ? applyOverrideTargets(savedProfile, temporaryOverride.targets)
      : savedProfile
  const showPreviewBanner =
    view === 'profiles' && previewBannerVisible(product, shownProfile, pendingPreviewId)
  const onHold = autoSwitchingOnHold(product) || (dirty && product.chromaShift.status === 'active')
  const pill = controlPill(product, dirty)
  const pausedOverlay =
    view === 'profiles' && shownProfile !== null && product.chromaShift.status === 'paused'
  const tourAllowed =
    view === 'profiles' &&
    product.chromaShift.status === 'active' &&
    pendingContinuation === null &&
    pendingDisable === null &&
    profilePendingDeletion === null
  function closeTour(): void {
    markAppTourSeen()
    setTourOpen(false)
  }
  function startTour(): void {
    if (view !== 'profiles') navigate('profiles')
    setTourOpen(true)
  }

  return (
    <VStack data-part="app-shell" w="full" h="full" gap="4" alignItems={'stretch'} bg={'bg.subtle'}>
      <TitleBar
        onShowMiniPanel={() =>
          continueAfterChanges(async () => {
            if (temporaryOverride === null) await rollback()
            await returnToLive()
            await value(window.chromaShift.showMiniPanel())
          })
        }
        brandAccessory={
          <Tooltip
            content={
              onHold
                ? 'Auto-switching on hold — unsaved changes. Update profile or discard changes to continue.'
                : `${pill.label}. ${chromaShiftActionLabel(product)}`
            }
          >
            <Button
              data-part="chromashift-control"
              data-status={product.chromaShift.status}
              size="2xs"
              variant="subtle"
              colorPalette={pill.palette}
              bg={pill.previewing ? 'profile.live/15' : undefined}
              color={pill.previewing ? 'profile.previewFg' : undefined}
              maxW="170px"
              minW="0"
              rounded="sm"
              _hover={{ bg: pill.previewing ? 'profile.live/25' : 'colorPalette.muted' }}
              disabled={product.chromaShift.transitionInProgress}
              loading={product.chromaShift.transitionInProgress}
              aria-label={chromaShiftActionLabel(product)}
              onClick={() => {
                const control = async (): Promise<void> => {
                  if (product.chromaShift.status === 'active') await rollback()
                  await value(window.chromaShift.controlChromaShift(chromaShiftAction(product)))
                  if (!dirty) await returnToLive()
                }
                if (product.chromaShift.status === 'active') continueAfterChanges(control)
                else perform(control)
              }}
            >
              <Power size={14} />
              <Text as="span" truncate>
                {pill.label}
              </Text>
            </Button>
          </Tooltip>
        }
      />
      {error !== null && (
        <Alert.Root status="error" flex={'none'} size={'sm'} mx={2} width={'auto'}>
          <Alert.Indicator />
          <Alert.Title width={'full'}>{error.message}</Alert.Title>
          <CloseButton
            size={'2xs'}
            boxSize={'16px'}
            padding={0}
            aria-label="Dismiss error"
            onClick={() => setError(null)}
          />
        </Alert.Root>
      )}
      <Flex
        data-part="app-body"
        overflow="hidden"
        minH={0}
        gap="4"
        flex={1}
        paddingX={4}
        paddingBottom={4}
      >
        {inSettings ? (
          <SettingsNav
            page={view}
            collapsed={sidebarCollapsed}
            onCollapsedChange={setSidebarCollapsed}
            onSelect={(page) => void navigate(page)}
            onBack={() => void navigate('profiles')}
          />
        ) : (
          <ProfileList
            profiles={product.configuration.profiles}
            shortcutBindings={product.settings.shortcutBindings}
            selectedId={shownProfile?.id ?? null}
            currentId={currentProfileId}
            dirtyProfileId={dirty ? (shownProfile?.id ?? null) : null}
            previewingProfileId={previewMarkerProfileId(product.preview)}
            mode={product.chromaShift.intendedMode}
            controlStatus={product.chromaShift.status}
            busy={busy || product.chromaShift.transitionInProgress}
            collapsed={sidebarCollapsed}
            onCollapsedChange={setSidebarCollapsed}
            onSelect={(profile) => void selectProfile(profile)}
            onCreate={() => createProfile()}
            onModeChange={selectMode}
            onUseProfile={(profile) => selectActivation(profile.id)}
            onOpenSettings={() => navigate('settings')}
            onStartTour={startTour}
            onDuplicate={createProfile}
            onToggleEnabled={toggleProfileEnabled}
            onDelete={requestProfileDeletion}
            onReorder={async (profileIds, interactionId) => {
              if (!(await action(window.chromaShift.reorderProfiles(profileIds, interactionId))))
                throw new Error('Could not save profile order.')
            }}
          />
        )}
        <Flex flex={1} minW={0} minH={0} flexDir="column" gap={3}>
          <Flex position="relative" flex={1} minH={0} flexDir="column">
            {pausedOverlay && (
              // Inputs are already disabled while Paused; the overlay makes the state
              // obvious over the whole pane and keeps Resume in reach.
              <Flex
                data-part="paused-overlay"
                position="absolute"
                inset="0"
                zIndex="1"
                justify="center"
                align="center"
                p="6"
                bg="bg/70"
                backdropFilter="blur(2px)"
                rounded="xl"
              >
                <Flex
                  role="status"
                  direction="column"
                  align="center"
                  gap="3"
                  px="6"
                  py="4"
                  bg="bg.panel"
                  borderWidth="1px"
                  borderTopColor={{ base: 'border', _dark: 'whiteAlpha.200' }}
                  rounded="lg"
                  shadow="md"
                >
                  <Text fontWeight="medium">ChromaShift is paused</Text>
                  <Text fontSize="sm" color="fg.muted" textAlign="center">
                    Displays stay at their original settings until you resume.
                  </Text>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy || product.chromaShift.transitionInProgress}
                    onClick={() =>
                      perform(async () => {
                        await value(window.chromaShift.controlChromaShift('resume'))
                        if (!dirty) await returnToLive()
                      })
                    }
                  >
                    Resume
                  </Button>
                </Flex>
              </Flex>
            )}
            <Flex
              as="main"
              data-part="main-panel"
              isolation="isolate"
              flex={1}
              gap={2}
              flexDir={'column'}
              minH={0}
              p="20px"
              overflow={pausedOverlay ? 'hidden' : 'auto'}
              scrollPaddingTop={
                view === 'profiles' ? `calc(${PROFILE_HEADER_HEIGHT} + {spacing.1})` : undefined
              }
              rounded="xl"
              bg={{ base: 'bg', _dark: 'bg.muted' }}
              // A hairline with a lit top edge. Borders, not an inset shadow, so
              // the sticky profile header cannot cover the edge while scrolling.
              borderWidth="1px"
              borderColor={{ base: 'border', _dark: 'border.muted' }}
              borderTopColor={{ base: 'border', _dark: 'whiteAlpha.200' }}
              inert={pausedOverlay}
              aria-hidden={pausedOverlay || undefined}
            >
              {view === 'profiles' && (
                <>
                  {shownProfile === null ? (
                    <Empty title="No profile selected" />
                  ) : (
                    <ProfileDetail
                      key={shownProfile.id}
                      startNaming={namingProfileId === shownProfile.id}
                      onNamingEnded={() => setNamingProfileId(null)}
                      profile={shownProfile}
                      product={product}
                      busy={busy}
                      dirty={dirty}
                      compare={
                        savedSelection === null || !canCompare
                          ? undefined
                          : {
                              showingSaved: comparing,
                              savedProfile: savedSelection,
                              onPress: pressCompare,
                              onRelease: releaseCompare
                            }
                      }
                      onChange={updateDraft}
                      onCancel={() => perform(discardShownChanges)}
                      onSave={() => perform(updateShownProfile)}
                      onCopy={() => createProfile(shownProfile)}
                      onDelete={() => requestProfileDeletion(shownProfile)}
                      onToggleEnabled={() => toggleProfileEnabled(shownProfile)}
                      onError={setError}
                    />
                  )}
                </>
              )}
              {view === 'displays' && <DisplaysView product={product} onError={setError} />}
              {view === 'settings' && <SettingsPanel product={product} onError={setError} />}
              {view === 'shortcuts' && <ShortcutsPanel product={product} onError={setError} />}
              {view === 'diagnostics' && <DiagnosticsPanel onError={setError} />}
              {view === 'about' && (
                <AboutPanel
                  version={product.version}
                  onStartTour={startTour}
                  tourDisabled={product.chromaShift.status !== 'active'}
                />
              )}
            </Flex>
          </Flex>
          {showPreviewBanner && shownProfile !== null && (
            <Flex
              data-part="preview-banner"
              flexShrink={0}
              p="3"
              gap="2"
              align="center"
              rounded="lg"
              bg="colorPalette.subtle"
              color="fg"
              colorPalette="blue"
            >
              <Icon asChild size="md">
                <svg
                  aria-hidden="true"
                  focusable="false"
                  xmlns="http://www.w3.org/2000/svg"
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M10 3H8" />
                  <path d="M12 17v4" />
                  <path d="M14 17H4a2 2 0 01-2-2v-2.536" />
                  <path d="M14 3h6a2 2 0 012 2v6.536" />
                  <path d="M20 15v4" />
                  <path d="M22 17h-4" />
                  <path d="M4 5v4" />
                  <path d="M6 7H2" />
                  <path d="M8 21h8" />
                  <path d="M9 2v2" />
                </svg>
              </Icon>
              <Stack flex="1" minW="0" gap="0">
                <Text truncate>Previewing: {shownProfile.name}</Text>
              </Stack>
              <Button size="xs" variant="surface" disabled={busy} onClick={endPreview}>
                End preview
              </Button>
              <Button
                size="xs"
                disabled={busy}
                onClick={() => {
                  if (!shownProfile.enabled) {
                    toggleProfileEnabled(shownProfile)
                    return
                  }
                  const lifetime = window.chromaShift.getPanelLifetime()
                  if (lifetime === null) return
                  perform(async () => {
                    if (dirty) await updateProfile()
                    else await rollback()
                    if (!isCurrentAction() || window.chromaShift.getPanelLifetime() !== lifetime)
                      return
                    await value(window.chromaShift.activateProfile(shownProfile.id, lifetime))
                    await returnToLive()
                  })
                }}
              >
                {shownProfile.enabled ? 'Use this profile' : 'Enable'}
              </Button>
            </Flex>
          )}
        </Flex>
      </Flex>
      <ProfileActionDialog
        open={pendingContinuation !== null}
        title={`${shownProfile?.name ?? 'Profile'} has unsaved changes`}
        description="Update or discard them before continuing."
        primaryLabel="Update profile"
        busy={busy}
        onPrimary={() => resolveChanges(true)}
        onDiscard={() => resolveChanges(false)}
        onCancel={() => setPendingContinuation(null)}
      />
      <ProfileActionDialog
        open={pendingDisable !== null}
        title={`Disable ${pendingDisable?.profile.name ?? 'profile'}?`}
        description={`Its shortcut ${pendingDisable?.accelerator ?? ''} will be removed.`}
        primaryLabel="Disable"
        danger
        busy={busy}
        onPrimary={() => {
          const pending = pendingDisable
          if (pending === null) return
          perform(async () => {
            await value(
              window.chromaShift.saveProfile({ ...pending.profile, enabled: false }, true)
            )
            setPendingDisable(null)
          })
        }}
        onCancel={() => setPendingDisable(null)}
      />
      <DeleteProfileDialog
        profile={profilePendingDeletion}
        busy={busy}
        onCancel={() => setProfilePendingDeletion(null)}
        onConfirm={confirmProfileDeletion}
      />
      <AppTour open={tourOpen && tourAllowed} steps={APP_TOUR_STEPS} onClose={closeTour} />
    </VStack>
  )
}

function chromaShiftAction(product: ProductState): 'pause' | 'resume' | 'retry' {
  if (product.chromaShift.status === 'active') return 'pause'
  return product.chromaShift.status === 'safetyBlocked' ? 'retry' : 'resume'
}

function chromaShiftActionLabel(product: ProductState): string {
  if (product.chromaShift.status === 'active') return 'Pause ChromaShift'
  return product.chromaShift.status === 'safetyBlocked'
    ? 'Retry ChromaShift safety check'
    : 'Resume ChromaShift'
}

const appPanelViews: AppPanelView[] = [
  'profiles',
  'displays',
  'settings',
  'shortcuts',
  'diagnostics',
  'about'
]

function readLastView(): AppPanelView {
  const remembered = localStorage.getItem(LAST_VIEW_KEY)
  return appPanelViews.find((candidate) => candidate === remembered) ?? 'profiles'
}
