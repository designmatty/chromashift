import { describe, expect, it } from 'vitest'
import { clipRect, placeTourBubble } from '@/features/tour/tour-placement'
import {
  APP_TOUR_STEPS,
  TOUR_SEEN_STORAGE_KEY,
  hasSeenAppTour,
  markAppTourSeen,
  shouldAutoStartAppTour
} from '@/features/tour/tour-steps'

const viewport = { width: 1080, height: 740 }
const bubble = { width: 316, height: 168 }

describe('tour bubble placement', () => {
  it('uses the preferred side when it fits', () => {
    const placed = placeTourBubble(
      { x: 20, y: 80, width: 245, height: 40 },
      bubble,
      viewport,
      'right'
    )
    expect(placed).toEqual({ side: 'right', x: 279, y: 16, arrow: 84 })
  })

  it('falls back to the opposite side when preferred overflows', () => {
    const placed = placeTourBubble(
      { x: 800, y: 200, width: 240, height: 100 },
      bubble,
      viewport,
      'right'
    )
    expect(placed.side).toBe('left')
    expect(placed.x).toBe(470)
  })

  it('keeps the bubble on screen and points the arrow at the target', () => {
    const placed = placeTourBubble(
      { x: 960, y: 620, width: 80, height: 40 },
      bubble,
      viewport,
      'top'
    )
    expect(placed.side).toBe('top')
    expect(placed.x).toBe(752)
    expect(placed.arrow).toBe(248)
  })

  it('centers near the bottom when no side fits', () => {
    const placed = placeTourBubble(
      { x: 0, y: 0, width: 1080, height: 740 },
      bubble,
      viewport,
      'left'
    )
    expect(placed).toEqual({ side: null, x: 382, y: 560, arrow: 0 })
  })

  it('clips a tall scrolled target to its scroll container', () => {
    expect(
      clipRect(
        { x: 300, y: 240, width: 700, height: 600 },
        { x: 280, y: 60, width: 760, height: 640 }
      )
    ).toEqual({ x: 300, y: 240, width: 700, height: 460 })
    expect(
      clipRect(
        { x: 300, y: 800, width: 700, height: 200 },
        { x: 280, y: 60, width: 760, height: 640 }
      )
    ).toEqual({ x: 300, y: 800, width: 700, height: 0 })
  })
})

describe('app tour steps and auto-start', () => {
  it('defines unique, non-empty steps targeting core UI parts', () => {
    const ids = APP_TOUR_STEPS.map((step) => step.id)
    expect(new Set(ids).size).toBe(APP_TOUR_STEPS.length)
    expect(APP_TOUR_STEPS.length).toBe(7)
    for (const step of APP_TOUR_STEPS) {
      expect(step.selector).toContain('[data-part=')
      expect(step.title.length).toBeGreaterThan(0)
      expect(step.body.length).toBeGreaterThan(0)
    }
  })

  it('persists seen state in storage', () => {
    const map = new Map<string, string>()
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value)
      }
    }
    expect(hasSeenAppTour(storage)).toBe(false)
    markAppTourSeen(storage)
    expect(map.get(TOUR_SEEN_STORAGE_KEY)).toBe('1')
    expect(hasSeenAppTour(storage)).toBe(true)
  })

  it('auto-starts only on unseen active clean Profiles view with no modal open', () => {
    const eligible = {
      seen: false,
      view: 'profiles' as const,
      status: 'active' as const,
      dirty: false,
      hasUnsavedPreview: false,
      modalOpen: false
    }
    expect(shouldAutoStartAppTour(eligible)).toBe(true)
    expect(shouldAutoStartAppTour({ ...eligible, seen: true })).toBe(false)
    expect(shouldAutoStartAppTour({ ...eligible, view: 'settings' })).toBe(false)
    expect(shouldAutoStartAppTour({ ...eligible, status: 'paused' })).toBe(false)
    expect(shouldAutoStartAppTour({ ...eligible, status: 'safetyBlocked' })).toBe(false)
    expect(shouldAutoStartAppTour({ ...eligible, dirty: true })).toBe(false)
    expect(shouldAutoStartAppTour({ ...eligible, hasUnsavedPreview: true })).toBe(false)
    expect(shouldAutoStartAppTour({ ...eligible, modalOpen: true })).toBe(false)
  })
})
