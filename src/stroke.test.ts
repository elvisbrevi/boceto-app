import { describe, expect, it } from 'vitest'
import { Tracer, type Dab } from './stroke'

const options = { size: 10, minSize: 1, spacing: 0.2, smoothing: 0, scale: 1 }

function walk(length: number, msPerStep: number, extra = {}): Dab[] {
  const t = new Tracer({ ...options, ...extra })
  const dabs: Dab[] = []
  for (let i = 0; i <= 20; i++) dabs.push(...t.add({ x: (length * i) / 20, y: 50, t: i * msPerStep, pressure: null }))
  return [...dabs, ...t.finish()]
}

describe('Tracer', () => {
  it('reaches the point where the finger lifted, even with the stabilizer at maximum', () => {
    for (const smoothing of [0, 1]) {
      const end = walk(300, 8, { smoothing }).at(-1)!
      expect(end.x).toBeCloseTo(300, 0)
      expect(end.y).toBeCloseTo(50)
    }
  })

  it('leaves continuous dabs, evenly spaced and chained', () => {
    const dabs = walk(300, 8)
    for (let i = 1; i < dabs.length; i++) {
      expect(dabs[i].ax).toBeCloseTo(dabs[i - 1].x)
      expect(dabs[i].x - dabs[i].ax).toBeLessThanOrEqual(2.001)
    }
  })

  it('gets thinner when fast and thicker when slow', () => {
    const pressure = (dabs: Dab[]) => dabs[Math.floor(dabs.length / 2)].p
    expect(pressure(walk(900, 8))).toBeLessThan(pressure(walk(60, 16)) - 0.2)
  })

  it('a tap leaves one dot with the highest pressure it had', () => {
    const finger = new Tracer(options)
    finger.add({ x: 5, y: 5, t: 0, pressure: null })
    finger.idle(40)
    expect(finger.finish()).toMatchObject([{ x: 5, y: 5, p: 1 }])

    const stylus = new Tracer(options)
    stylus.add({ x: 5, y: 5, t: 0, pressure: 0.1 })
    stylus.add({ x: 5, y: 5, t: 10, pressure: 0.7 })
    stylus.add({ x: 5, y: 5, t: 20, pressure: 0 })
    expect(stylus.finish()).toMatchObject([{ p: 0.7 }])
  })
})
