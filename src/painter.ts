import { copyArea, ctx2d, newCanvas, type Layer, type Drawing } from './drawing'
import { applyGrain, createStamp, paintDab, type Brush } from './brushes'
import { withPressure, type Dab } from './stroke'
import { clampRect, union, type Rect } from './view'

export interface PaintOptions {
  color: string
  size: number
  opacity: number
  symmetry: boolean
}

/**
 * Paints a stroke on the working copy of a layer. The stroke builds up
 * separately and is blended in whole at its opacity, so crossing itself doesn't
 * darken it; only the area touched by each dab is redone.
 */
export class Painter {
  private readonly stroke: CanvasRenderingContext2D
  private readonly scratch: CanvasRenderingContext2D
  private readonly blend: CanvasRenderingContext2D
  private readonly stamp: HTMLCanvasElement
  /** Smudge: what each symmetric copy drags along. */
  private readonly loads: { ctx: CanvasRenderingContext2D; full: boolean }[] = []
  private bounds: Rect | null = null

  constructor(
    private readonly doc: Drawing,
    private readonly layer: Layer,
    private readonly brush: Brush,
    private readonly a: PaintOptions,
  ) {
    this.stroke = ctx2d(doc.stroke)
    this.stroke.clearRect(0, 0, doc.width, doc.height)
    this.scratch = ctx2d(doc.scratch)
    this.blend = doc.beginBlend(layer)
    this.stamp = createStamp(brush, a.color)
  }

  paint(dabs: Dab[]): void {
    if (!dabs.length) return
    for (const mirrored of this.a.symmetry ? [false, true] : [false]) {
      let area: Rect | null = null
      for (const dab of dabs) {
        const p = mirrored ? this.mirror(dab) : dab
        if (this.brush.tip === 'smudge') this.smudge(p, mirrored ? 1 : 0)
        else paintDab(this.stroke, this.brush, this.stamp, this.a.color, this.a.size, p)
        const r = this.a.size / 2 + 2
        const [x, y] = [Math.min(p.ax, p.x) - r, Math.min(p.ay, p.y) - r]
        area = union(area, { x, y, w: Math.abs(p.x - p.ax) + r * 2, h: Math.abs(p.y - p.ay) + r * 2 })
      }
      if (this.brush.tip === 'smudge') this.touched(area!)
      else this.blendIn(area!)
    }
  }

  /** Pours a ready-made blot (the fill) as if it were a stroke. */
  pour(blot: ImageData, x: number, y: number): void {
    this.stroke.putImageData(blot, x, y)
    this.blendIn({ x, y, w: blot.width, h: blot.height })
  }

  finish(chained: boolean): void {
    if (this.bounds) this.doc.commitBlend(this.layer, this.bounds, chained)
    else this.doc.discardBlend()
  }

  private mirror(p: Dab): Dab {
    const w = this.doc.width
    return { ...p, ax: w - p.ax, x: w - p.x, angle: Math.PI - p.angle }
  }

  private blendIn(area: Rect): void {
    const z = clampRect(area, this.doc.width, this.doc.height)
    if (!z) return
    const x = this.scratch
    x.globalCompositeOperation = 'source-over'
    x.clearRect(z.x, z.y, z.w, z.h)
    copyArea(this.doc.stroke, x, z)
    if (this.brush.grain) applyGrain(x, z, this.brush.grain)
    // Very transparent dabs lose their hue as they build up in 8 bits: only the stroke's opacity is reliable.
    x.globalCompositeOperation = 'source-atop'
    x.fillStyle = this.a.color
    x.fillRect(z.x, z.y, z.w, z.h)
    const m = this.blend
    m.globalAlpha = 1
    m.globalCompositeOperation = 'source-over'
    m.clearRect(z.x, z.y, z.w, z.h)
    copyArea(this.layer.canvas, m, z)
    m.globalAlpha = this.a.opacity
    m.globalCompositeOperation = this.brush.group === 'erase' ? 'destination-out' : this.layer.alphaLocked ? 'source-atop' : 'source-over'
    copyArea(this.doc.scratch, m, z)
    this.touched(z)
  }

  private smudge(p: Dab, copy: number): void {
    const d = Math.max(4, Math.round(this.a.size * withPressure(this.brush.minSize, p.p)))
    const x = Math.round(p.x - d / 2)
    const y = Math.round(p.y - d / 2)
    const load = (this.loads[copy] ??= { ctx: ctx2d(newCanvas(d, d)), full: false })
    if (load.full) {
      const m = this.blend
      m.globalAlpha = this.a.opacity
      if (this.layer.alphaLocked) m.globalCompositeOperation = 'source-atop'
      else {
        // Removing and adding the same proportion blends transparency too; painting on top would only darken.
        m.globalCompositeOperation = 'destination-out'
        m.drawImage(this.stamp, x, y, d, d)
        m.globalCompositeOperation = 'lighter'
      }
      m.drawImage(load.ctx.canvas, x, y)
    }
    load.ctx.globalCompositeOperation = 'copy'
    load.ctx.drawImage(this.doc.blend, -x, -y)
    load.ctx.globalCompositeOperation = 'destination-in'
    load.ctx.drawImage(this.stamp, 0, 0, d, d)
    load.full = true
  }

  private touched(area: Rect): void {
    const z = clampRect(area, this.doc.width, this.doc.height)
    if (!z) return
    this.bounds = union(this.bounds, z)
    this.doc.compose(z)
  }
}
