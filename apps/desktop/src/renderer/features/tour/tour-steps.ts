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
    body: 'Click this status pill to pause ChromaShift and restore your original display settings. Press Ctrl+Alt+Win+R anytime for an emergency restore.'
  },
  {
    id: 'mode',
    selector: '[data-part="mode-toggle"]',
    side: 'right',
    radius: 8,
    title: 'Automatic or manual switching',
    body: 'Automatic switches profiles when you focus a matching app and falls back to Default. Manual locks one profile on screen until you switch back.'
  },
  {
    id: 'profiles',
    selector: '[data-part="profile-list-section"]',
    side: 'right',
    radius: 12,
    title: 'Your color profiles',
    body: 'Create profiles with New, drag to set matching priority, or click any profile to preview it live without changing your active mode.'
  },
  {
    id: 'triggers',
    selector: '[data-part="profile-triggers"]',
    side: 'bottom',
    radius: 8,
    title: 'App triggers',
    body: 'Assign games or apps to a profile so it activates automatically whenever that window is in focus. Default covers every other app.'
  },
  {
    id: 'controls',
    selector: '[data-part="display-tab-bar"], [data-part="profile-color-controls"]',
    side: 'top',
    radius: 8,
    title: 'Per-display color controls',
    body: 'Pick a monitor here, then adjust its brightness, contrast, gamma, saturation, and hue below. Edits preview live until you update or discard them.'
  },
  {
    id: 'mini-panel',
    selector: '[data-part="panel-toggle"]',
    side: 'bottom',
    radius: 8,
    title: 'Mini panel and settings',
    body: 'Switch to Mini view for a compact, always-on-top panel over games, or open Settings in the bottom-left for shortcuts, displays, and theme.'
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
