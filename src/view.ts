export type Point = { x: number; y: number }
export type Rect = { x: number; y: number; w: number; h: number }

/** How the drawing is viewed: first rotated and scaled, then translated (in CSS pixels). */
export type View = { x: number; y: number; scale: number; rotation: number }

const MIN_SCALE = 0.05
const MAX_SCALE = 24
const ROTATION_SNAP = (5 * Math.PI) / 180

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
export const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
export const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

export function rotate(p: Point, center: Point, angle: number): Point {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const dx = p.x - center.x
  const dy = p.y - center.y
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos }
}

export function toScreen(v: View, p: Point): Point {
  const g = rotate(p, { x: 0, y: 0 }, v.rotation)
  return { x: v.x + g.x * v.scale, y: v.y + g.y * v.scale }
}

export function toDrawing(v: View, p: Point): Point {
  return rotate({ x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale }, { x: 0, y: 0 }, -v.rotation)
}

/** View after moving two fingers from (a0, b0) to (a1, b1): what was under them follows. */
export function pinch(v: View, a0: Point, b0: Point, a1: Point, b1: Point): View {
  const factor = distance(a1, b1) / Math.max(1, distance(a0, b0))
  const turn = Math.atan2(b1.y - a1.y, b1.x - a1.x) - Math.atan2(b0.y - a0.y, b0.x - a0.x)
  let rotation = v.rotation + turn
  const square = Math.round(rotation / (Math.PI / 2)) * (Math.PI / 2)
  if (Math.abs(rotation - square) < ROTATION_SNAP) rotation = square
  return anchor(v, clamp(v.scale * factor, MIN_SCALE, MAX_SCALE), rotation, midpoint(a0, b0), midpoint(a1, b1))
}

/** Changes scale and rotation, leaving what was at `before` exactly at `after`. */
export function anchor(v: View, scale: number, rotation: number, before: Point, after: Point): View {
  const next = { x: 0, y: 0, scale: clamp(scale, MIN_SCALE, MAX_SCALE), rotation }
  const p = toScreen(next, toDrawing(v, before))
  return { ...next, x: after.x - p.x, y: after.y - p.y }
}

/** Whole drawing centered within `area`, aligned to physical pixels so it looks sharp. */
export function fit(width: number, height: number, area: Rect, dpr: number): View {
  const fitScale = Math.min(area.w / width, area.h / height)
  // If it is almost one drawing pixel per screen pixel, use exactly that.
  const scale = Math.abs(fitScale * dpr - 1) < 0.02 ? 1 / dpr : fitScale
  const snapToPixel = (n: number) => Math.round(n * dpr) / dpr
  return {
    x: snapToPixel(area.x + (area.w - width * scale) / 2),
    y: snapToPixel(area.y + (area.h - height * scale) / 2),
    scale,
    rotation: 0,
  }
}

export function union(a: Rect | null, b: Rect): Rect {
  if (!a) return b
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/** Clips to whole pixels within width×height; null if it falls outside. */
export function clampRect(r: Rect, width: number, height: number): Rect | null {
  const x = Math.max(0, Math.floor(r.x))
  const y = Math.max(0, Math.floor(r.y))
  const w = Math.min(width, Math.ceil(r.x + r.w)) - x
  const h = Math.min(height, Math.ceil(r.y + r.h)) - y
  return w > 0 && h > 0 ? { x, y, w, h } : null
}
