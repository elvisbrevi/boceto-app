import { describe, expect, it } from 'vitest'
import { toDrawing, clampRect, toScreen, fit, pinch } from './view'

describe('view', () => {
  const v = { x: 30, y: -12, scale: 1.7, rotation: 0.6 }

  it('a round trip between screen and drawing does not move the point', () => {
    const p = toDrawing(v, toScreen(v, { x: 123, y: 456 }))
    expect(p.x).toBeCloseTo(123)
    expect(p.y).toBeCloseTo(456)
  })

  it('when pinching, whatever was under each finger follows it', () => {
    const [a0, b0] = [{ x: 100, y: 200 }, { x: 260, y: 240 }]
    const [a1, b1] = [{ x: 80, y: 260 }, { x: 330, y: 90 }]
    const next = pinch(v, a0, b0, a1, b1)
    for (const [before, after] of [[a0, a1], [b0, b1]]) {
      const p = toScreen(next, toDrawing(v, before))
      expect(p.x).toBeCloseTo(after.x)
      expect(p.y).toBeCloseTo(after.y)
    }
  })

  it('a canvas sized to the screen is shown pixel for pixel', () => {
    expect(fit(1170, 2001, { x: 0, y: 47, w: 390, h: 667 }, 3)).toEqual({ x: 0, y: 47, scale: 1 / 3, rotation: 0 })
  })

  it('clamps to whole pixels inside the drawing', () => {
    expect(clampRect({ x: -5.5, y: 3.2, w: 20, h: 4 }, 100, 100)).toEqual({ x: 0, y: 3, w: 15, h: 5 })
    expect(clampRect({ x: 200, y: 0, w: 5, h: 5 }, 100, 100)).toBeNull()
  })
})
