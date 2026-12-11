import type { AppPanelView, ProductState } from '@shared/product-api'
import type { TourSide } from '@/features/tour/tour-placement'

export const TOUR_SEEN_STORAGE_KEY = 'chromashift.app-panel.tour-seen'

export interface AppTourStep {
  id: string
  selector: string
  side: TourSide
  radius: number
  title: string
  body: string
}

export const APP_TOUR_STEPS: readonly AppTourStep[] = [
  {
    id: 'control',
    selector: '[data-part="chromashift-control"]',
    side: 'bottom',
    radius: 6,
    title: 'Pause or restore anytime',
    body: 'Click here to pause ChromaShift and return your monitors to their original settings. You can also press Ctrl+Alt+Win+R anytime for an emergency restore.'
  },
  {
    id: 'mode',
    selector: '[data-part="mode-toggle"]',
    side: 'right',
    radius: 8,
    title: 'Automatic or manual mode',
    body: 'In Automatic mode, ChromaShift switches profiles when you switch apps and falls back to the Default profile. To manually activate a profile, use its menu, the preview bar, the mini panel, or the system tray.'
  },
  {
    id: 'profiles',
    selector: '[data-part="profile-list-section"]',
    side: 'right',
    radius: 12,
    title: 'Profiles',
    body: 'Click New to create a profile for a game or app, drag profiles to set matching priority, or click any profile to preview it live.'
  },
  {
    id: 'triggers',
    selector: '[data-part="profile-triggers"]',
    side: 'bottom',
    radius: 8,
    title: 'App triggers',
    body: 'Add games or apps to a profile so it activates automatically when that window is in focus. The Default profile applies to everything else.'
  },
  {
    id: 'controls',
    selector: '[data-part="display-tab-bar"], [data-part="profile-color-controls"]',
    side: 'top',
    radius: 8,
    title: 'Per-display color controls',
    body: 'Pick a monitor, then adjust its brightness, contrast, gamma, saturation, and hue below. Changes preview live until you save or discard them.'
  },
  {
    id: 'mini-panel',
    selector: '[data-part="panel-toggle"]',
    side: 'bottom',
    radius: 8,
    title: 'Mini panel',
    body: 'Switch to Mini view for a compact, always-on-top panel you can drag over games for quick adjustments.'
  },
  {
    id: 'settings',
    selector: '[data-part="profile-list-footer"] [aria-label="Settings"]',
    side: 'right',
    radius: 6,
    title: 'Settings',
    body: 'Open Settings to configure shortcuts, check display capabilities, change the theme, or replay this tour from About.'
  }
]

export function hasSeenAppTour(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return (storage ?? globalThis.localStorage)?.getItem(TOUR_SEEN_STORAGE_KEY) === '1'
  } catch {
    return true
  }
}

export function markAppTourSeen(storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    ;(storage ?? globalThis.localStorage)?.setItem(TOUR_SEEN_STORAGE_KEY, '1')
  } catch {
    // Ignore storage quota or sandbox errors; the tour still closes cleanly.
  }
}

export function shouldAutoStartAppTour(params: {
  seen: boolean
  view: AppPanelView
  status: ProductState['chromaShift']['status']
  dirty: boolean
  hasUnsavedPreview: boolean
  modalOpen: boolean
}): boolean {
  return (
    !params.seen &&
    params.view === 'profiles' &&
    params.status === 'active' &&
    !params.dirty &&
    !params.hasUnsavedPreview &&
    !params.modalOpen
  )
}
