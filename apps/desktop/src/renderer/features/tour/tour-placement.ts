export type TourSide = 'top' | 'bottom' | 'left' | 'right'

export interface TourRect {
  x: number
  y: number
  width: number
  height: number
}

export interface TourPlacement {
  side: TourSide | null
  x: number
  y: number
  /** Arrow offset along the bubble edge that faces the target. */
  arrow: number
}

const opposite: Record<TourSide, TourSide> = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left'
}

/**
 * Clips a target rectangle to an enclosing scroll container so a tall scrolled
 * section keeps its spotlight frame inside the visible pane.
 */
export function clipRect(rect: TourRect, bounds: TourRect): TourRect {
  const left = Math.max(rect.x, bounds.x)
  const top = Math.max(rect.y, bounds.y)
  const right = Math.min(rect.x + rect.width, bounds.x + bounds.width)
  const bottom = Math.min(rect.y + rect.height, bounds.y + bounds.height)
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  }
}

/**
 * Places the bubble beside the spotlighted target, trying the preferred side,
 * then its opposite, then the remaining sides. If no side fits, centers near
 * the bottom edge.
 */
export function placeTourBubble(
  target: TourRect,
  bubble: { width: number; height: number },
  viewport: { width: number; height: number },
  preferred: TourSide,
  gap = 14,
  margin = 12
): TourPlacement {
  const order: TourSide[] = [preferred, opposite[preferred], 'top', 'bottom', 'left', 'right']
  const centerX = target.x + target.width / 2
  const centerY = target.y + target.height / 2
  const clampX = (x: number): number =>
    Math.max(margin, Math.min(x, viewport.width - bubble.width - margin))
  const clampY = (y: number): number =>
    Math.max(margin, Math.min(y, viewport.height - bubble.height - margin))

  for (const side of new Set(order)) {
    const fits =
      side === 'top'
        ? target.y - gap - bubble.height >= margin
        : side === 'bottom'
          ? target.y + target.height + gap + bubble.height <= viewport.height - margin
          : side === 'left'
            ? target.x - gap - bubble.width >= margin
            : target.x + target.width + gap + bubble.width <= viewport.width - margin
    if (!fits) continue

    if (side === 'top' || side === 'bottom') {
      const x = clampX(centerX - bubble.width / 2)
      const y = side === 'top' ? target.y - gap - bubble.height : target.y + target.height + gap
      return { side, x, y, arrow: arrowOffset(centerX - x, bubble.width) }
    }
    const y = clampY(centerY - bubble.height / 2)
    const x = side === 'left' ? target.x - gap - bubble.width : target.x + target.width + gap
    return { side, x, y, arrow: arrowOffset(centerY - y, bubble.height) }
  }

  return {
    side: null,
    x: clampX((viewport.width - bubble.width) / 2),
    y: clampY(viewport.height - bubble.height - margin),
    arrow: 0
  }
}

function arrowOffset(offset: number, size: number): number {
  return Math.max(18, Math.min(offset, size - 18))
}
