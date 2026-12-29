import { distance, clamp, midpoint, type Point } from './view'

/** A finger or stylus point, in drawing coordinates. `pressure` is null if the device does not measure it. */
export type Sample = Point & { t: number; pressure: number | null }

/** A brush dab: goes from (ax, ay) to (x, y) with pressure `p` (0–1) and direction `angle`. */
export type Dab = Point & { ax: number; ay: number; p: number; angle: number }

export interface TracerOptions {
  size: number
  minSize: number
  /** Distance between dabs, as a fraction of the size. */
  spacing: number
  /** 0 = follows the finger exactly; 1 = very steady. */
  smoothing: number
  /** CSS pixels per drawing pixel, so speed is measured the same at any zoom. */
  scale: number
}

type Knot = Point & { p: number }

const INITIAL_PRESSURE = 0.3

export const withPressure = (minimum: number, p: number) => minimum + (1 - minimum) * p

/**
 * Turns the scattered points the screen reports into evenly spaced dabs
 * along a smooth curve. Without a pressure sensor, pressure is inferred from
 * speed: fast thins the line, slow thickens it.
 */
export class Tracer {
  private raw: Sample | null = null
  private smooth: Knot = { x: 0, y: 0, p: 0 }
  private pen: Knot = { x: 0, y: 0, p: 0 }
  private lastDab: Point = { x: 0, y: 0 }
  private dabCount = 0
  private maxPressure = 0
  private carry = 0
  private dabs: Dab[] = []
  private readonly tau: number

  constructor(private readonly o: TracerOptions) {
    this.tau = 3 + o.smoothing * 110
  }

  add(m: Sample): Dab[] {
    this.dabs = []
    this.maxPressure = Math.max(this.maxPressure, m.pressure ?? 1)
    if (!this.raw) {
      const n = { x: m.x, y: m.y, p: m.pressure ?? INITIAL_PRESSURE }
      this.raw = m
      this.smooth = this.pen = n
      this.lastDab = n
      this.dabs.push({ ax: n.x, ay: n.y, x: n.x, y: n.y, p: n.p, angle: 0 })
      return this.dabs
    }
    const dt = clamp(m.t - this.raw.t, 1, 50)
    const k = 1 - Math.exp(-dt / this.tau)
    const before = this.smooth
    const x = before.x + (m.x - before.x) * k
    const y = before.y + (m.y - before.y) * k
    let p = m.pressure
    if (p === null) {
      // Changes with distance, not time, so every stroke starts tapered even if the finger waits.
      const traveled = Math.hypot(x - before.x, y - before.y) * this.o.scale
      p = before.p + (1 / (1 + (traveled / dt) * 0.8) - before.p) * (1 - Math.exp(-traveled / 24))
    }
    const smooth = { x, y, p }
    // Curve from midpoint to midpoint: passes smoothly between the samples.
    this.curve(before, { ...midpoint(before, smooth), p: (before.p + p) / 2 })
    this.smooth = smooth
    this.raw = m
    return this.dabs
  }

  /** Repeats the last point so the line catches up with the finger even when it is still. */
  idle(t: number): Dab[] {
    return this.raw && t > this.raw.t ? this.add({ ...this.raw, t }) : []
  }

  finish(): Dab[] {
    this.dabs = []
    const end = this.raw
    if (!end) return this.dabs
    if (this.dabCount === 0 && distance(end, this.lastDab) < Math.max(1, this.o.spacing * this.o.size)) {
      // A tap without dragging: one dot at the highest pressure reached.
      const { x, y } = this.lastDab
      this.dabs.push({ ax: x, ay: y, x, y, p: this.maxPressure, angle: 0 })
      return this.dabs
    }
    this.walk(this.smooth)
    // The tip tapers when the finger lifts; the stylus already brings its own pressure.
    this.walk({ x: end.x, y: end.y, p: end.pressure ?? this.smooth.p * 0.3 })
    if (this.carry > 0.01) this.emit(this.pen)
    return this.dabs
  }

  private curve(control: Point, end: Knot): void {
    const from = this.pen
    const length = distance(from, control) + distance(control, end)
    const n = clamp(Math.ceil(length / 2), 1, 64)
    for (let i = 1; i <= n; i++) {
      const t = i / n
      const a = (1 - t) * (1 - t)
      const b = 2 * t * (1 - t)
      const c = t * t
      this.walk({
        x: a * from.x + b * control.x + c * end.x,
        y: a * from.y + b * control.y + c * end.y,
        p: from.p + (end.p - from.p) * t,
      })
    }
  }

  private walk(end: Knot): void {
    for (;;) {
      const gap = Math.max(0.5, this.o.spacing * this.o.size * withPressure(this.o.minSize, this.pen.p))
      const segment = distance(this.pen, end)
      if (this.carry + segment < gap) {
        this.carry += segment
        this.pen = end
        return
      }
      const t = segment > 0 ? Math.max(0, gap - this.carry) / segment : 0
      this.pen = {
        x: this.pen.x + (end.x - this.pen.x) * t,
        y: this.pen.y + (end.y - this.pen.y) * t,
        p: this.pen.p + (end.p - this.pen.p) * t,
      }
      this.emit(this.pen)
    }
  }

  private emit(n: Knot): void {
    const { x: ax, y: ay } = this.lastDab
    this.dabs.push({ ax, ay, x: n.x, y: n.y, p: n.p, angle: Math.atan2(n.y - ay, n.x - ax) })
    this.lastDab = { x: n.x, y: n.y }
    this.dabCount++
    this.carry = 0
  }
}
