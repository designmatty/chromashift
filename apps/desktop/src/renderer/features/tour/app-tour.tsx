import { Box, Button, Flex, Heading, IconButton, Portal, Text } from '@chakra-ui/react'
import { X } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  clipRect,
  placeTourBubble,
  type TourPlacement,
  type TourRect
} from '@/features/tour/tour-placement'
import type { AppTourStep } from '@/features/tour/tour-steps'

const SPOTLIGHT_PADDING = 6

export interface AppTourProps {
  open: boolean
  steps: readonly AppTourStep[]
  onClose(): void
}

interface MeasuredLayout {
  spotlight: TourRect | null
  spotlightRadius: number
  placement: TourPlacement
}

function findStepTarget(selector: string): Element | null {
  for (const candidate of selector.split(',')) {
    const trimmed = candidate.trim()
    if (trimmed.length === 0) continue
    const match = document.querySelector(trimmed)
    if (match !== null) return match
  }
  return null
}

function toRect(box: DOMRect): TourRect {
  return { x: box.x, y: box.y, width: box.width, height: box.height }
}

export function AppTour({ open, steps, onClose }: AppTourProps): React.JSX.Element | null {
  const [stepIndex, setStepIndex] = useState(0)
  const [animated, setAnimated] = useState(false)
  const [layout, setLayout] = useState<MeasuredLayout | null>(null)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const nextButtonRef = useRef<HTMLButtonElement | null>(null)
  const titleId = useId()
  const bodyId = useId()

  const safeIndex = Math.min(stepIndex, Math.max(0, steps.length - 1))
  const step = steps[safeIndex]

  useEffect(() => {
    if (!open) {
      setAnimated(false)
      setLayout(null)
      return
    }
    setStepIndex(0)
    // Wait one paint before turning on transitions so the first step does not fly in from (0, 0).
    let frameTwo = 0
    const frameOne = requestAnimationFrame(() => {
      frameTwo = requestAnimationFrame(() => setAnimated(true))
    })
    return () => {
      cancelAnimationFrame(frameOne)
      cancelAnimationFrame(frameTwo)
    }
  }, [open])

  const measure = useCallback(() => {
    if (!open || step === undefined || typeof document === 'undefined') return
    const bubbleElement = bubbleRef.current
    if (bubbleElement === null) return

    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const bubbleSize = {
      width: bubbleElement.offsetWidth || 312,
      height: bubbleElement.offsetHeight || 168
    }

    const target = findStepTarget(step.selector)
    const rawBox = target?.getBoundingClientRect()
    if (rawBox === undefined || (rawBox.width === 0 && rawBox.height === 0)) {
      setLayout({
        spotlight: null,
        spotlightRadius: 0,
        placement: placeTourBubble(
          { x: viewport.width / 2, y: viewport.height, width: 0, height: 0 },
          bubbleSize,
          viewport,
          'top'
        )
      })
      return
    }

    let box = toRect(rawBox)
    const scrollContainer = target?.closest('[data-part="main-panel"]')
    if (scrollContainer instanceof HTMLElement && scrollContainer !== target) {
      box = clipRect(box, toRect(scrollContainer.getBoundingClientRect()))
    }
    if (box.width === 0 || box.height === 0) {
      setLayout({
        spotlight: null,
        spotlightRadius: 0,
        placement: placeTourBubble(
          { x: viewport.width / 2, y: viewport.height, width: 0, height: 0 },
          bubbleSize,
          viewport,
          'top'
        )
      })
      return
    }

    const spotlight: TourRect = {
      x: Math.max(2, box.x - SPOTLIGHT_PADDING),
      y: Math.max(2, box.y - SPOTLIGHT_PADDING),
      width: Math.min(viewport.width - 4, box.width + SPOTLIGHT_PADDING * 2),
      height: Math.min(viewport.height - 4, box.height + SPOTLIGHT_PADDING * 2)
    }
    const placement = placeTourBubble(spotlight, bubbleSize, viewport, step.side)
    setLayout({
      spotlight,
      spotlightRadius: step.radius + SPOTLIGHT_PADDING,
      placement
    })
  }, [open, step])

  useLayoutEffect(() => {
    if (!open || step === undefined || typeof document === 'undefined') return
    const target = findStepTarget(step.selector)
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    measure()
    nextButtonRef.current?.focus({ preventScroll: true })

    const onViewportChange = (): void => measure()
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)

    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure())
    if (target instanceof Element) observer?.observe(target)
    if (bubbleRef.current !== null) observer?.observe(bubbleRef.current)

    return () => {
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
      observer?.disconnect()
    }
  }, [open, step, measure])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  if (!open || step === undefined) return null

  const isFirst = safeIndex === 0
  const isLast = safeIndex === steps.length - 1
  const placement = layout?.placement
  const side = placement?.side ?? 'none'
  const motionTransition = animated
    ? 'translate 280ms cubic-bezier(0.2, 0, 0, 1), width 280ms cubic-bezier(0.2, 0, 0, 1), height 280ms cubic-bezier(0.2, 0, 0, 1), border-radius 280ms ease'
    : 'none'

  return (
    <Portal>
      <Box
        data-part="app-tour"
        data-step={step.id}
        position="fixed"
        inset="0"
        zIndex="1400"
        pointerEvents="none"
      >
        {layout?.spotlight !== null && layout?.spotlight !== undefined && (
          <Box
            data-part="tour-spotlight"
            position="absolute"
            top="0"
            left="0"
            style={{
              translate: `${Math.round(layout.spotlight.x)}px ${Math.round(layout.spotlight.y)}px`,
              width: `${Math.round(layout.spotlight.width)}px`,
              height: `${Math.round(layout.spotlight.height)}px`,
              borderRadius: `${layout.spotlightRadius}px`
            }}
            boxShadow={{
              base: '0 0 0 9999px rgba(9, 9, 11, 0.42), 0 0 0 2px rgba(255, 255, 255, 0.9)',
              _dark: '0 0 0 9999px rgba(0, 0, 0, 0.58), 0 0 0 2px rgba(255, 255, 255, 0.78)'
            }}
            transition={motionTransition}
            _motionReduce={{ transition: 'none' }}
          />
        )}
        <Box
          ref={bubbleRef}
          data-part="tour-bubble"
          data-side={side}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          position="absolute"
          top="0"
          left="0"
          w="min(316px, calc(100vw - 24px))"
          p="14px 16px"
          rounded="2xl"
          bg={{ base: '#18181b', _dark: '#fafafa' }}
          color={{ base: '#fafafa', _dark: '#09090b' }}
          boxShadow="0 24px 60px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.24)"
          pointerEvents="auto"
          visibility={placement === undefined ? 'hidden' : 'visible'}
          style={
            placement === undefined
              ? undefined
              : ({
                  translate: `${Math.round(placement.x)}px ${Math.round(placement.y)}px`,
                  '--tour-arrow': `${Math.round(placement.arrow)}px`
                } as React.CSSProperties)
          }
          transition={motionTransition}
          _motionReduce={{ transition: 'none' }}
          css={{
            '&::before': {
              position: 'absolute',
              width: '12px',
              height: '12px',
              borderRadius: '2px',
              background: 'inherit',
              content: '""',
              rotate: '45deg'
            },
            '&[data-side="left"]::before': {
              top: 'var(--tour-arrow)',
              right: '-5px',
              translate: '0 -50%'
            },
            '&[data-side="right"]::before': {
              top: 'var(--tour-arrow)',
              left: '-5px',
              translate: '0 -50%'
            },
            '&[data-side="top"]::before': {
              bottom: '-5px',
              left: 'var(--tour-arrow)',
              translate: '-50% 0'
            },
            '&[data-side="bottom"]::before': {
              top: '-5px',
              left: 'var(--tour-arrow)',
              translate: '-50% 0'
            },
            '&[data-side="none"]::before': {
              display: 'none'
            }
          }}
        >
          <Flex align="center" justify="space-between" mb="0.5">
            <Text
              data-tour-step=""
              fontFamily="mono"
              fontSize="xs"
              color={{ base: 'whiteAlpha.700', _dark: 'blackAlpha.600' }}
            >
              {safeIndex + 1} of {steps.length}
            </Text>
            <IconButton
              data-tour-skip=""
              variant="ghost"
              size="2xs"
              rounded="full"
              mr="-1"
              aria-label="Close tour"
              color={{ base: 'whiteAlpha.700', _dark: 'blackAlpha.600' }}
              _hover={{
                bg: { base: 'whiteAlpha.200', _dark: 'blackAlpha.100' },
                color: { base: '#fafafa', _dark: '#09090b' }
              }}
              onClick={onClose}
            >
              <X size={14} />
            </IconButton>
          </Flex>
          <Heading id={titleId} data-tour-title="" as="h2" fontSize="md" fontWeight="600" mb="1">
            {step.title}
          </Heading>
          <Text
            id={bodyId}
            data-tour-body=""
            fontSize="sm"
            lineHeight="1.45"
            color={{ base: 'whiteAlpha.800', _dark: 'blackAlpha.800' }}
          >
            {step.body}
          </Text>
          <Flex align="center" gap="1.5" mt="3.5">
            <Button
              data-tour-skip=""
              variant="plain"
              size="xs"
              px="1"
              mr="auto"
              color={{ base: 'whiteAlpha.700', _dark: 'blackAlpha.600' }}
              _hover={{ color: { base: '#fafafa', _dark: '#09090b' } }}
              onClick={onClose}
            >
              Skip tour
            </Button>
            {!isFirst && (
              <Button
                data-tour-back=""
                variant="plain"
                size="xs"
                rounded="full"
                px="3"
                h="7"
                bg={{ base: 'whiteAlpha.200', _dark: 'blackAlpha.100' }}
                color={{ base: '#fafafa', _dark: '#09090b' }}
                _hover={{ bg: { base: 'whiteAlpha.300', _dark: 'blackAlpha.200' } }}
                onClick={() => setStepIndex((current) => Math.max(0, current - 1))}
              >
                Back
              </Button>
            )}
            <Button
              ref={nextButtonRef}
              data-tour-next=""
              variant="plain"
              size="xs"
              rounded="full"
              px="3.5"
              h="7"
              fontWeight="500"
              bg={{ base: '#fafafa', _dark: '#09090b' }}
              color={{ base: '#09090b', _dark: '#fafafa' }}
              _hover={{ bg: { base: 'whiteAlpha.900', _dark: '#27272a' } }}
              onClick={() => {
                if (isLast) onClose()
                else setStepIndex((current) => Math.min(steps.length - 1, current + 1))
              }}
            >
              {isLast ? 'Done' : 'Next'}
            </Button>
          </Flex>
        </Box>
      </Box>
    </Portal>
  )
}
