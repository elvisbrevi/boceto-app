import { toHex } from './color'
import { withPressure, type Dab } from './stroke'
import { clamp, type Rect } from './view'

export interface Brush {
  id: string
  name: string
  group: 'paint' | 'erase'
  tip: 'line' | 'stamp' | 'bristles' | 'smudge'
  size: number
  opacity: number
  /** Fraction of the size and load left at zero pressure. */
  minSize: number
  minLoad: number
  /** Opacity of each dab; builds up within the stroke to 1. */
  flow: number
  hardness: number
  spacing: number
  /** How much the paper shows through (0–1). */
  grain: number
}

const base = { group: 'paint', opacity: 1, minSize: 1, minLoad: 1, flow: 1, hardness: 1, spacing: 0.08, grain: 0 } as const

export const BRUSHES: Brush[] = [
  { ...base, id: 'pencil', name: 'Pencil', tip: 'stamp', size: 8, minSize: 0.55, minLoad: 0.2, flow: 0.6, hardness: 0.55, spacing: 0.12, grain: 0.5 },
  { ...base, id: 'ink', name: 'Ink', tip: 'line', size: 14, minSize: 0.1 },
  { ...base, id: 'fineliner', name: 'Fineliner', tip: 'line', size: 6 },
  { ...base, id: 'marker', name: 'Marker', tip: 'line', size: 54, opacity: 0.45 },
  { ...base, id: 'brush', name: 'Paintbrush', tip: 'bristles', size: 46, minSize: 0.35, minLoad: 0.4, flow: 0.45, spacing: 0.04 },
  { ...base, id: 'airbrush', name: 'Airbrush', tip: 'stamp', size: 170, opacity: 0.8, minSize: 0.9, minLoad: 0.2, flow: 0.05, hardness: 0, spacing: 0.035 },
  { ...base, id: 'charcoal', name: 'Charcoal', tip: 'stamp', size: 48, minSize: 0.7, minLoad: 0.2, flow: 0.4, hardness: 0.7, spacing: 0.1, grain: 1 },
  { ...base, id: 'smudge', name: 'Smudge', tip: 'smudge', size: 64, opacity: 0.7, hardness: 0.2, spacing: 0.1 },
  { ...base, id: 'eraser', name: 'Hard eraser', group: 'erase', tip: 'line', size: 44, minSize: 0.6 },
  { ...base, id: 'soft-eraser', name: 'Soft eraser', group: 'erase', tip: 'stamp', size: 110, minSize: 0.7, minLoad: 0.2, flow: 0.12, hardness: 0, spacing: 0.04 },
]

export const brushById = (id: string) => BRUSHES.find((p) => p.id === id) ?? BRUSHES[0]

const STAMP_SIZE = 128

function canvas(side: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = c.height = side
  return [c, c.getContext('2d')!]
}

/** The brush's dab, already tinted. */
export function createStamp(brush: Brush, color: string): HTMLCanvasElement {
  const [c, ctx] = canvas(STAMP_SIZE)
  const r = STAMP_SIZE / 2
  if (brush.tip === 'bristles') {
    for (let i = 0; i < 90; i++) {
      const ang = Math.random() * Math.PI * 2
      const d = Math.sqrt(Math.random()) * (r - 6)
      ctx.fillStyle = color + toHex(30 + Math.random() * 200)
      ctx.beginPath()
      ctx.arc(r + Math.cos(ang) * d, r + Math.sin(ang) * d, 1.5 + Math.random() * 5, 0, Math.PI * 2)
      ctx.fill()
    }
    return c
  }
  const g = ctx.createRadialGradient(r, r, 0, r, r, r)
  for (let i = 0; i <= 10; i++) {
    const t = i / 10
    const s = Math.max(0, (t - brush.hardness) / (1 - brush.hardness || 1))
    g.addColorStop(t, color + toHex((1 - s * s * (3 - 2 * s)) * 255))
  }
  ctx.fillStyle = g
  ctx.fillRect(0, 0, STAMP_SIZE, STAMP_SIZE)
  return c
}

let paper: HTMLCanvasElement | null = null

/** Paper relief: fine noise over gentle undulations; the opaque parts are what the pencil doesn't reach. */
function createPaper(): HTMLCanvasElement {
  const side = 256
  const [c, ctx] = canvas(side)
  const noise = Float32Array.from({ length: side * side }, () => Math.random() - 0.5)
  /** Noise smoothed over a disc of radius r (a square would show a visible weave), at its original amplitude. */
  const average = (x: number, y: number, r: number) => {
    let sum = 0
    let n = 0
    for (let j = -r; j <= r; j++) {
      for (let i = -r; i <= r; i++) {
        if (i * i + j * j > r * r + 1) continue
        sum += noise[((y + j + side) % side) * side + ((x + i + side) % side)]
        n++
      }
    }
    return sum / Math.sqrt(n)
  }
  const image = ctx.createImageData(side, side)
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const n = 0.5 + average(x, y, 0) * 0.2 + average(x, y, 2) * 0.6 + average(x, y, 4) * 0.35
      image.data[(y * side + x) * 4 + 3] = clamp(n, 0, 1) * 255
    }
  }
  ctx.putImageData(image, 0, 0)
  return c
}

/** Removes from the stroke whatever falls in the hollows of the paper. */
export function applyGrain(ctx: CanvasRenderingContext2D, z: Rect, grain: number): void {
  paper ??= createPaper()
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.globalAlpha = grain
  ctx.fillStyle = ctx.createPattern(paper, 'repeat')!
  ctx.fillRect(z.x, z.y, z.w, z.h)
  ctx.restore()
}

export function paintDab(
  ctx: CanvasRenderingContext2D,
  brush: Brush,
  stamp: HTMLCanvasElement,
  color: string,
  size: number,
  dab: Dab,
): void {
  const d = size * withPressure(brush.minSize, dab.p)
  ctx.globalAlpha = brush.flow * withPressure(brush.minLoad, dab.p)
  if (brush.tip === 'line') {
    if (dab.x === dab.ax && dab.y === dab.ay) {
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.arc(dab.x, dab.y, d / 2, 0, Math.PI * 2)
      ctx.fill()
      return
    }
    ctx.strokeStyle = color
    ctx.lineWidth = d
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(dab.ax, dab.ay)
    ctx.lineTo(dab.x, dab.y)
    ctx.stroke()
  } else if (brush.tip === 'bristles') {
    ctx.save()
    ctx.translate(dab.x, dab.y)
    ctx.rotate(dab.angle)
    ctx.drawImage(stamp, -d / 2, -d / 2, d, d)
    ctx.restore()
  } else {
    ctx.drawImage(stamp, dab.x - d / 2, dab.y - d / 2, d, d)
  }
}
