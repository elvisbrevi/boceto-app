import { distance, rotate, clamp, type Point } from './view'

export type ShapeKind = 'rect' | 'ellipse' | 'diamond' | 'line' | 'arrow' | 'text' | 'image'

/**
 * An editable shape. For lines and arrows (x, y) is the start and (w, h) the
 * signed vector to the tip; for the rest, the unrotated box.
 */
export interface Shape {
  id: string
  kind: ShapeKind
  x: number
  y: number
  w: number
  h: number
  rotation: number
  stroke: string
  fill: string | null
  thickness: number
  opacity: number
  /** Drawn freehand (or handwritten text) instead of clean. */
  sketchy: boolean
  seed: number
  text?: string
  image?: Blob
}

export type Handle = 'start' | 'end' | 'nw' | 'ne' | 'se' | 'sw' | 'rotate'

const LINE_HEIGHT = 1.25
export const HAND_FONT = '"Patrick Hand"'
const CLEAN_FONT = 'system-ui, sans-serif'

export const isLine = (o: Pick<Shape, 'kind'>) => o.kind === 'line' || o.kind === 'arrow'
const center = (o: Shape): Point => ({ x: o.x + o.w / 2, y: o.y + o.h / 2 })
const lines = (o: Shape) => (o.text ?? '').split('\n')
export const textSize = (o: Shape) => o.h / (lines(o).length * LINE_HEIGHT)
const fontOf = (o: Shape, size: number) => `${size}px ${o.sketchy ? HAND_FONT : CLEAN_FONT}`

const measurer = () => document.createElement('canvas').getContext('2d')!

/** Fits the text box to its content at that font size. */
export function measureText(o: Shape, size: number): Shape {
  const ctx = measurer()
  ctx.font = fontOf(o, size)
  const rows = lines(o)
  return { ...o, w: Math.max(...rows.map((l) => ctx.measureText(l).width), size / 2), h: rows.length * size * LINE_HEIGHT }
}

// ---------------------------------------------------------------- images

const bitmaps = new WeakMap<Blob, ImageBitmap>()

export async function loadImage(image: Blob): Promise<ImageBitmap> {
  const ready = bitmaps.get(image) ?? (await createImageBitmap(image))
  bitmaps.set(image, ready)
  return ready
}

// ---------------------------------------------------------------- drawing

function random(seed: number): () => number {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A straight line as a hand would draw it: two slightly curved passes that do not quite match. */
function sketchyLine(ctx: CanvasRenderingContext2D, a: Point, b: Point, wobble: number, rand: () => number): void {
  const length = distance(a, b)
  const d = Math.min(wobble, length * 0.08)
  const r = (n: number) => (rand() * 2 - 1) * n
  const nx = length ? -(b.y - a.y) / length : 0
  const ny = length ? (b.x - a.x) / length : 0
  for (let i = 0; i < 2; i++) {
    const bow = r(d * 1.4)
    const at = (t: number) => ({ x: a.x + (b.x - a.x) * t + nx * bow + r(d / 3), y: a.y + (b.y - a.y) * t + ny * bow + r(d / 3) })
    const c1 = at(0.35)
    const c2 = at(0.7)
    ctx.moveTo(a.x + r(d / 2), a.y + r(d / 2))
    ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, b.x + r(d / 2), b.y + r(d / 2))
  }
}

function sketchyEllipse(ctx: CanvasRenderingContext2D, a: number, b: number, wobble: number, rand: () => number): void {
  const N = 10
  for (let pass = 0; pass < 2; pass++) {
    const start = rand() * Math.PI * 2
    const points: Point[] = []
    // Goes slightly past a full turn so the ends cross.
    for (let i = 0; i <= N + 2; i++) {
      const ang = start + (i / N) * Math.PI * 2
      const d = Math.min(wobble, Math.min(a, b) * 0.12) * (rand() - 0.5)
      points.push({ x: Math.cos(ang) * (a + d), y: Math.sin(ang) * (b + d) })
    }
    // Catmull-Rom → Bézier.
    ctx.moveTo(points[1].x, points[1].y)
    for (let i = 1; i < points.length - 2; i++) {
      const [p0, p1, p2, p3] = points.slice(i - 1, i + 3)
      ctx.bezierCurveTo(
        p1.x + (p2.x - p0.x) / 6,
        p1.y + (p2.y - p0.y) / 6,
        p2.x - (p3.x - p1.x) / 6,
        p2.y - (p3.y - p1.y) / 6,
        p2.x,
        p2.y,
      )
    }
  }
}

export function drawShape(ctx: CanvasRenderingContext2D, o: Shape): void {
  ctx.save()
  const c = center(o)
  ctx.translate(c.x, c.y)
  ctx.rotate(o.rotation)
  ctx.globalAlpha = o.opacity
  ctx.strokeStyle = o.stroke
  ctx.lineWidth = o.thickness
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const a = o.w / 2
  const b = o.h / 2
  const rand = random(o.seed)
  const wobble = 3 + o.thickness * 0.6

  if (o.kind === 'image') {
    const bitmap = o.image && bitmaps.get(o.image)
    if (bitmap) ctx.drawImage(bitmap, -a, -b, o.w, o.h)
  } else if (o.kind === 'text') {
    const size = textSize(o)
    ctx.font = fontOf(o, size)
    ctx.fillStyle = o.stroke
    lines(o).forEach((l, i) => ctx.fillText(l, -a, -b + size * (i * LINE_HEIGHT + 0.95)))
  } else if (isLine(o)) {
    const from = { x: -a, y: -b }
    const end = { x: a, y: b }
    const segments: [Point, Point][] = [[from, end]]
    if (o.kind === 'arrow') {
      const length = Math.min(distance(from, end) * 0.4, 14 + o.thickness * 3.5)
      const ang = Math.atan2(b, a)
      for (const side of [-0.45, 0.45]) {
        segments.push([end, { x: a - Math.cos(ang + side) * length, y: b - Math.sin(ang + side) * length }])
      }
    }
    ctx.beginPath()
    for (const [p, q] of segments) {
      if (o.sketchy) sketchyLine(ctx, p, q, wobble, rand)
      else {
        ctx.moveTo(p.x, p.y)
        ctx.lineTo(q.x, q.y)
      }
    }
    ctx.stroke()
  } else {
    const clean = new Path2D()
    const corners =
      o.kind === 'diamond'
        ? [{ x: 0, y: -b }, { x: a, y: 0 }, { x: 0, y: b }, { x: -a, y: 0 }]
        : [{ x: -a, y: -b }, { x: a, y: -b }, { x: a, y: b }, { x: -a, y: b }]
    if (o.kind === 'ellipse') clean.ellipse(0, 0, a, b, 0, 0, Math.PI * 2)
    else if (o.kind === 'rect' && !o.sketchy) clean.roundRect(-a, -b, o.w, o.h, Math.min(a, b) * 0.18)
    else {
      corners.forEach((p) => clean.lineTo(p.x, p.y))
      clean.closePath()
    }
    if (o.fill) {
      ctx.fillStyle = o.fill
      ctx.fill(clean)
    }
    if (o.sketchy) {
      ctx.beginPath()
      if (o.kind === 'ellipse') sketchyEllipse(ctx, a, b, wobble, rand)
      else corners.forEach((p, i) => sketchyLine(ctx, p, corners[(i + 1) % 4], wobble, rand))
      ctx.stroke()
    } else ctx.stroke(clean)
  }
  ctx.restore()
}

// ---------------------------------------------------------------- editing

/** Box from any two corners. */
export function boxBetween(a: Point, b: Point): Pick<Shape, 'x' | 'y' | 'w' | 'h'> {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }
}

/** With no Shift key on mobile, a gentle snap straightens lines and squares boxes. */
export function snap(kind: ShapeKind, from: Point, end: Point): Point {
  const dx = end.x - from.x
  const dy = end.y - from.y
  if (isLine({ kind })) {
    const step = Math.PI / 4
    const ang = Math.atan2(dy, dx)
    const straight = Math.round(ang / step) * step
    if (Math.abs(ang - straight) > 0.06) return end
    const length = Math.hypot(dx, dy)
    return { x: from.x + Math.cos(straight) * length, y: from.y + Math.sin(straight) * length }
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy))
  if (Math.abs(Math.abs(dx) - Math.abs(dy)) > side * 0.07) return end
  return { x: from.x + Math.sign(dx) * side, y: from.y + Math.sign(dy) * side }
}

/** Where the handles go; `gap` moves the rotation handle away from the top edge. */
export function handles(o: Shape, gap: number): [Handle, Point][] {
  if (isLine(o)) {
    return [
      ['start', { x: o.x, y: o.y }],
      ['end', { x: o.x + o.w, y: o.y + o.h }],
    ]
  }
  const c = center(o)
  const g = (x: number, y: number) => rotate({ x, y }, c, o.rotation)
  return [
    ['nw', g(o.x, o.y)],
    ['ne', g(o.x + o.w, o.y)],
    ['se', g(o.x + o.w, o.y + o.h)],
    ['sw', g(o.x, o.y + o.h)],
    ['rotate', g(o.x + o.w / 2, o.y - gap)],
  ]
}

export function moveHandle(o: Shape, handle: Handle, p: Point): Shape {
  if (handle === 'start') {
    const end = { x: o.x + o.w, y: o.y + o.h }
    const q = snap(o.kind, end, p)
    return { ...o, x: q.x, y: q.y, w: end.x - q.x, h: end.y - q.y }
  }
  if (handle === 'end') {
    const q = snap(o.kind, o, p)
    return { ...o, w: q.x - o.x, h: q.y - o.y }
  }
  const c = center(o)
  if (handle === 'rotate') {
    const free = Math.atan2(p.y - c.y, p.x - c.x) + Math.PI / 2
    const straight = Math.round(free / (Math.PI / 4)) * (Math.PI / 4)
    return { ...o, rotation: Math.abs(free - straight) < 0.07 ? straight : free }
  }
  const sx = handle === 'ne' || handle === 'se' ? 1 : -1
  const sy = handle === 'sw' || handle === 'se' ? 1 : -1
  // The opposite corner stays put; the size is measured along the shape's own axes.
  const fixed = rotate({ x: c.x - (sx * o.w) / 2, y: c.y - (sy * o.h) / 2 }, c, o.rotation)
  const local = rotate(p, fixed, -o.rotation)
  let w = Math.max(4, (local.x - fixed.x) * sx)
  let h = Math.max(4, (local.y - fixed.y) * sy)
  if (o.kind === 'text' || o.kind === 'image') {
    // Projection onto the diagonal: keeps the aspect ratio.
    const f = Math.max(4 / Math.min(o.w, o.h), (w * o.w + h * o.h) / (o.w * o.w + o.h * o.h))
    w = o.w * f
    h = o.h * f
  }
  const newCenter = rotate({ x: fixed.x + (sx * w) / 2, y: fixed.y + (sy * h) / 2 }, fixed, o.rotation)
  return { ...o, x: newCenter.x - w / 2, y: newCenter.y - h / 2, w, h }
}

/** Distance from `p` to the shape's edge, and whether it falls inside. */
function proximity(o: Shape, p: Point): { edge: number; inside: boolean } {
  if (isLine(o)) {
    const lengthSq = o.w * o.w + o.h * o.h
    const t = lengthSq ? clamp(((p.x - o.x) * o.w + (p.y - o.y) * o.h) / lengthSq, 0, 1) : 0
    return { edge: distance(p, { x: o.x + o.w * t, y: o.y + o.h * t }) - o.thickness / 2, inside: false }
  }
  const c = center(o)
  const q = rotate(p, c, -o.rotation)
  const dx = Math.abs(q.x - c.x)
  const dy = Math.abs(q.y - c.y)
  const a = Math.max(1, o.w / 2)
  const b = Math.max(1, o.h / 2)
  if (o.kind === 'ellipse' || o.kind === 'diamond') {
    const r = o.kind === 'ellipse' ? Math.hypot(dx / a, dy / b) : dx / a + dy / b
    return { edge: Math.abs(r - 1) * Math.min(a, b) - o.thickness / 2, inside: r <= 1 }
  }
  const inside = dx <= a && dy <= b
  const edge = inside ? Math.min(a - dx, b - dy) : Math.hypot(Math.max(0, dx - a), Math.max(0, dy - b))
  return { edge: edge - o.thickness / 2, inside }
}

/**
 * The shape the finger meant to touch: the topmost one whose edge or content
 * is under it or, failing that, the smallest one that encloses it.
 */
export function hitTest(shapes: Shape[], p: Point, margin: number): Shape | null {
  let enclosing: Shape | null = null
  for (const o of shapes.toReversed()) {
    const { edge, inside } = proximity(o, p)
    const solid = o.fill !== null || o.kind === 'text' || o.kind === 'image'
    if (edge <= margin || (inside && solid)) return o
    if (inside && (!enclosing || o.w * o.h < enclosing.w * enclosing.h)) enclosing = o
  }
  return enclosing
}

