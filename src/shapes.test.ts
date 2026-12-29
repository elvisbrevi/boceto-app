import { describe, expect, it } from 'vitest'
import { handles, snap, moveHandle, hitTest, type Shape } from './shapes'

const shape = (data: Partial<Shape>): Shape => ({
  id: 'a', kind: 'rect', x: 100, y: 100, w: 200, h: 100, rotation: 0, stroke: '#000000', fill: null, thickness: 4, opacity: 1, sketchy: false, seed: 1, ...data,
})
const handle = (o: Shape, name: string) => handles(o, 30).find(([a]) => a === name)![1]

describe('shapes', () => {
  it('dragging a corner keeps the opposite one fixed, even when rotated', () => {
    const o = shape({ rotation: 0.5 })
    const target = { x: 420, y: 330 }
    const n = moveHandle(o, 'se', target)
    expect(handle(n, 'nw').x).toBeCloseTo(handle(o, 'nw').x)
    expect(handle(n, 'nw').y).toBeCloseTo(handle(o, 'nw').y)
    expect(handle(n, 'se').x).toBeCloseTo(target.x)
    expect(handle(n, 'se').y).toBeCloseTo(target.y)
  })

  it('text and images keep their aspect ratio', () => {
    const n = moveHandle(shape({ kind: 'image' }), 'se', { x: 500, y: 210 })
    expect(n.w / n.h).toBeCloseTo(2)
  })

  it('snapping straightens lines and squares boxes only when they are close', () => {
    expect(snap('line', { x: 0, y: 0 }, { x: 100, y: 3 }).y).toBeCloseTo(0)
    expect(snap('line', { x: 0, y: 0 }, { x: 100, y: 20 })).toEqual({ x: 100, y: 20 })
    expect(snap('rect', { x: 0, y: 0 }, { x: 100, y: -97 })).toEqual({ x: 100, y: -100 })
    expect(snap('rect', { x: 0, y: 0 }, { x: 100, y: 60 })).toEqual({ x: 100, y: 60 })
  })

  it('tapping prefers the topmost edge and, inside several hollow shapes, the smallest', () => {
    const large = shape({ id: 'large', x: 0, y: 0, w: 400, h: 400 })
    const small = shape({ id: 'small' })
    const line = shape({ id: 'line', kind: 'line', x: 300, y: 300, w: 80, h: 0 })
    const all = [small, line, large]
    expect(hitTest(all, { x: 200, y: 150 }, 5)?.id).toBe('small')
    expect(hitTest(all, { x: 340, y: 303 }, 5)?.id).toBe('line')
    expect(hitTest(all, { x: 2, y: 200 }, 5)?.id).toBe('large')
    expect(hitTest(all, { x: 600, y: 600 }, 5)).toBeNull()
  })
})
