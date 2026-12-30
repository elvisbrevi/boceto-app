import { loadImage, drawShape, type Shape } from './shapes'
import { DEFAULT_CELL } from './grid'
import { clampRect, clamp, type Rect } from './view'

export type BlendMode = 'source-over' | 'multiply' | 'screen' | 'overlay' | 'lighter' | 'darken' | 'lighten'

interface LayerData {
  id: string
  name: string
  kind: 'drawing' | 'shapes'
  visible: boolean
  opacity: number
  blendMode: BlendMode
  /** Paint only lands on what is already painted. */
  alphaLocked: boolean
  shapes: Shape[]
}

export interface Layer extends LayerData {
  canvas: HTMLCanvasElement
}

export interface Background {
  color: string
  visible: boolean
}

export interface Entry {
  id: string
  name: string
  modified: number
  thumbnail: Blob
}

export interface SavedDrawing {
  id: string
  width: number
  height: number
  background: Background
  active: string
  /** Missing in drawings from before the grid existed. */
  cell?: number
  layers: (LayerData & { pixels: Blob | null })[]
}

interface State {
  layers: Layer[]
  active: string
  background: Background
}

/** Applying a change swaps it with what was there, so it works for both undo and redo. */
type Change = ({ kind: 'pixels'; layer: string; area: Rect; patch: HTMLCanvasElement } | { kind: 'state'; state: State; cost: number }) & {
  /** Undone together with the previous change. */
  chained: boolean
}

// Safari on iOS limits total canvas memory; these caps keep it in check.
const MAX_LAYER_PIXELS = 36e6
const MAX_HISTORY_PIXELS = 18e6
const MAX_CHANGES = 80

export const newId = () => crypto.randomUUID()

export function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

export function ctx2d(c: HTMLCanvasElement, options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D {
  const ctx = c.getContext('2d', options)
  if (!ctx) throw new Error('The device ran out of canvas memory')
  return ctx
}

export function copyArea(from: HTMLCanvasElement, to: CanvasRenderingContext2D, z: Rect): void {
  to.drawImage(from, z.x, z.y, z.w, z.h, z.x, z.y, z.w, z.h)
}

function crop(from: HTMLCanvasElement, z: Rect): HTMLCanvasElement {
  const c = newCanvas(z.w, z.h)
  ctx2d(c).drawImage(from, -z.x, -z.y)
  return c
}

const encoder = new Worker(new URL('./encoder.ts', import.meta.url), { type: 'module' })
const encoderBroken = new Promise<null>((ok) => encoder.addEventListener('error', () => ok(null)))

/**
 * Encodes in a worker because Chromium leaves canvas.toBlob for idle time, up to
 * a second, and a phone may freeze the app before that. If the worker cannot do it, it is done here.
 */
export async function toBlob(c: HTMLCanvasElement): Promise<Blob> {
  const { port1, port2 } = new MessageChannel()
  const bitmap = await createImageBitmap(c)
  const reply = new Promise<Blob | null>((ok) => (port1.onmessage = (e) => ok(e.data)))
  encoder.postMessage(bitmap, [bitmap, port2])
  const encoded = await Promise.race([reply, encoderBroken])
  port1.close()
  if (encoded) return encoded
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('Could not encode the image')))))
}

/** Safari is slow to collect canvases; emptying them frees their memory right away. */
function releasePatch(c: Change): void {
  if (c.kind === 'pixels') c.patch.width = 0
}

export class Drawing {
  id: string = newId()
  layers: Layer[] = []
  active = ''
  background: Background = { color: '#ffffff', visible: true }
  /** Side of the grid squares. */
  cell = DEFAULT_CELL

  readonly whole: Rect
  readonly maxLayers: number
  /** The flattened drawing, at its own resolution. */
  readonly composite: HTMLCanvasElement
  /** Working copy of the layer being painted; the original does not change until the end. */
  readonly blend: HTMLCanvasElement
  /** Stroke in progress and its helper canvas for the grain. */
  readonly stroke: HTMLCanvasElement
  readonly scratch: HTMLCanvasElement
  /** Layer shown from `blend`. */
  inProgress: string | null = null

  private past: Change[] = []
  private future: Change[] = []
  private encoded = new WeakMap<HTMLCanvasElement, Promise<Blob>>()

  constructor(
    readonly width: number,
    readonly height: number,
    /** Called after every change that needs saving. */
    public onModified: () => void = () => {},
  ) {
    this.whole = { x: 0, y: 0, w: width, h: height }
    this.maxLayers = clamp(Math.floor(MAX_LAYER_PIXELS / (width * height)), 3, 16)
    this.composite = newCanvas(width, height)
    this.blend = newCanvas(width, height)
    this.stroke = newCanvas(width, height)
    this.scratch = newCanvas(width, height)
  }

  static blank(width: number, height: number): Drawing {
    const doc = new Drawing(width, height)
    doc.addLayer('drawing')
    doc.compose()
    return doc
  }

  /** On closing the drawing: frees the memory of all its canvases. */
  release(): void {
    const changes = [...this.past, ...this.future]
    const canvases = [
      this.composite,
      this.blend,
      this.stroke,
      this.scratch,
      ...this.layers.map((c) => c.canvas),
      ...changes.flatMap((c) => (c.kind === 'pixels' ? [c.patch] : c.state.layers.map((k) => k.canvas))),
    ]
    for (const l of canvases) l.width = l.height = 0
  }

  // -------------------------------------------------------------- layers

  get activeLayer(): Layer {
    return this.layers[this.activeIndex]
  }

  get activeIndex(): number {
    return Math.max(0, this.layers.findIndex((c) => c.id === this.active))
  }

  /** Adds an empty layer above the active one and makes it active. */
  addLayer(kind: Layer['kind']): Layer {
    const base = kind === 'drawing' ? 'Drawing' : 'Shapes'
    const used = new Set(this.layers.map((c) => c.name))
    let n = 1
    while (used.has(`${base} ${n}`)) n++
    const layer: Layer = {
      id: newId(),
      name: `${base} ${n}`,
      kind,
      visible: true,
      opacity: 1,
      blendMode: 'source-over',
      alphaLocked: false,
      shapes: [],
      canvas: newCanvas(this.width, this.height),
    }
    this.layers.splice(this.layers.length ? this.activeIndex + 1 : 0, 0, layer)
    this.active = layer.id
    return layer
  }

  duplicateLayer(): void {
    const c = this.activeLayer
    const canvas = crop(c.canvas, this.whole)
    const copy = { ...c, id: newId(), name: `${c.name} (copy)`, shapes: c.shapes.map((o) => ({ ...o, id: newId() })), canvas }
    this.layers.splice(this.activeIndex + 1, 0, copy)
    this.active = copy.id
  }

  deleteLayer(): void {
    const i = this.activeIndex
    this.layers.splice(i, 1)
    if (!this.layers.length) this.addLayer('drawing')
    else this.active = this.layers[Math.max(0, i - 1)].id
  }

  moveLayer(delta: number): void {
    const i = this.activeIndex
    const j = i + delta
    if (j < 0 || j >= this.layers.length) return
    const [c] = this.layers.splice(i, 1)
    this.layers.splice(j, 0, c)
  }

  clearLayer(): void {
    const c = this.activeLayer
    c.canvas = newCanvas(this.width, this.height)
    c.shapes = []
  }

  /** Flattens the active layer onto the one below; shapes are no longer editable. */
  mergeDown(): void {
    const i = this.activeIndex
    const [below, above] = [this.layers[i - 1], this.layers[i]]
    const canvas = newCanvas(this.width, this.height)
    const ctx = ctx2d(canvas)
    ctx.globalAlpha = below.opacity
    ctx.drawImage(below.canvas, 0, 0)
    if (above.visible) {
      ctx.globalAlpha = above.opacity
      ctx.globalCompositeOperation = above.blendMode
      ctx.drawImage(above.canvas, 0, 0)
    }
    this.layers.splice(i - 1, 2, { ...below, kind: 'drawing', shapes: [], opacity: 1, canvas })
    this.active = below.id
  }

  setShapes(layer: Layer, shapes: Shape[]): void {
    layer.shapes = shapes
    this.paintShapes(layer)
  }

  private paintShapes(layer: Layer): void {
    const ctx = ctx2d(layer.canvas)
    ctx.clearRect(0, 0, this.width, this.height)
    for (const o of layer.shapes) drawShape(ctx, o)
  }

  // -------------------------------------------------------------- compositing

  compose(z: Rect = this.whole): void {
    const ctx = ctx2d(this.composite)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(z.x, z.y, z.w, z.h)
    if (this.background.visible) {
      ctx.fillStyle = this.background.color
      ctx.fillRect(z.x, z.y, z.w, z.h)
    }
    this.paintLayers(ctx, z)
  }

  /** What is drawn inside `z`, without the paper. */
  cutOut(z: Rect): HTMLCanvasElement {
    const c = newCanvas(z.w, z.h)
    const ctx = ctx2d(c)
    ctx.translate(-z.x, -z.y)
    this.paintLayers(ctx, z)
    return c
  }

  private paintLayers(ctx: CanvasRenderingContext2D, z: Rect): void {
    for (const c of this.layers) {
      if (!c.visible) continue
      ctx.globalAlpha = c.opacity
      ctx.globalCompositeOperation = c.blendMode
      copyArea(c.id === this.inProgress ? this.blend : c.canvas, ctx, z)
    }
  }

  /** Shows the layer from the working copy, starting with its current content. */
  beginBlend(layer: Layer): CanvasRenderingContext2D {
    const ctx = ctx2d(this.blend)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(layer.canvas, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    this.inProgress = layer.id
    return ctx
  }

  /** Copies what was painted on the working copy within `area` to the layer. */
  commitBlend(layer: Layer, area: Rect, chained = false): void {
    const z = clampRect(area, this.width, this.height)
    this.inProgress = null
    if (!z) return
    this.push({ kind: 'pixels', layer: layer.id, area: z, patch: crop(layer.canvas, z), chained })
    const ctx = ctx2d(layer.canvas)
    ctx.clearRect(z.x, z.y, z.w, z.h)
    copyArea(this.blend, ctx, z)
    this.encoded.delete(layer.canvas)
    this.compose(z)
    this.onModified()
  }

  discardBlend(): void {
    this.inProgress = null
    this.compose()
  }

  /** After changing layers, shapes or background: recomposes and requests a save. */
  modified(): void {
    this.compose()
    this.onModified()
  }

  // -------------------------------------------------------------- history

  private state(): State {
    return { layers: this.layers.map((c) => ({ ...c })), active: this.active, background: { ...this.background } }
  }

  /** Call before changing layers, shapes or background. `canvases`: how many will be kept alive only by the history. */
  remember(canvases = 0): void {
    this.push({ kind: 'state', state: this.state(), cost: canvases * this.width * this.height, chained: false })
  }

  private push(c: Change): void {
    this.past.push(c)
    this.future.forEach(releasePatch)
    this.future = []
    const cost = (k: Change) => (k.kind === 'pixels' ? k.area.w * k.area.h : k.cost)
    let total = this.past.reduce((s, k) => s + cost(k), 0)
    // At least the last change always stays, and a pair is never split.
    while (this.past.length > 1 && (total > MAX_HISTORY_PIXELS || this.past.length > MAX_CHANGES || this.past[0].chained)) {
      const oldest = this.past.shift()!
      total -= cost(oldest)
      releasePatch(oldest)
    }
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  undo(): void {
    let c: Change | undefined
    do {
      c = this.past.pop()
      if (c) this.future.push(this.swap(c))
    } while (c?.chained)
    this.modified()
  }

  redo(): void {
    do {
      const c = this.future.pop()
      if (c) this.past.push(this.swap(c))
    } while (this.future.at(-1)?.chained)
    this.modified()
  }

  /** Undoes the last change without leaving it for redo: the action was canceled midway. */
  revert(): void {
    this.undo()
    this.future.forEach(releasePatch)
    this.future = []
  }

  private swap(c: Change): Change {
    if (c.kind === 'state') {
      const state = this.state()
      this.layers = c.state.layers.map((k) => ({ ...k }))
      this.active = c.state.active
      this.background = { ...c.state.background }
      for (const k of this.layers) if (k.kind === 'shapes') this.paintShapes(k)
      return { ...c, state }
    }
    const { canvas } = this.layers.find((k) => k.id === c.layer)!
    const patch = crop(canvas, c.area)
    const ctx = ctx2d(canvas)
    ctx.clearRect(c.area.x, c.area.y, c.area.w, c.area.h)
    ctx.drawImage(c.patch, c.area.x, c.area.y)
    releasePatch(c)
    this.encoded.delete(canvas)
    return { ...c, patch }
  }

  // -------------------------------------------------------------- save and open

  /** Everything is captured at the same instant; only the layers that changed are encoded. */
  async serialize(): Promise<{ drawing: SavedDrawing; thumbnail: Blob }> {
    const { id, width, height, active, cell } = this
    const background = { ...this.background }
    const thumbnail = this.thumbnail(480)
    const layers = await Promise.all(
      this.layers.map(async ({ canvas, ...data }) => ({ ...data, pixels: data.kind === 'drawing' ? await this.encode(canvas) : null })),
    )
    return { drawing: { id, width, height, background, active, cell, layers }, thumbnail: await thumbnail }
  }

  private encode(canvas: HTMLCanvasElement): Promise<Blob> {
    let b = this.encoded.get(canvas)
    if (!b) {
      b = toBlob(canvas)
      this.encoded.set(canvas, b)
      b.catch(() => this.encoded.delete(canvas))
    }
    return b
  }

  private thumbnail(side: number): Promise<Blob> {
    const f = Math.min(1, side / Math.max(this.width, this.height))
    const c = newCanvas(Math.max(1, Math.round(this.width * f)), Math.max(1, Math.round(this.height * f)))
    const ctx = ctx2d(c)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(this.composite, 0, 0, c.width, c.height)
    return toBlob(c)
  }

  exportPng(): Promise<Blob> {
    return toBlob(this.composite)
  }

  static async open(g: SavedDrawing): Promise<Drawing> {
    const doc = new Drawing(g.width, g.height)
    doc.id = g.id
    doc.background = g.background
    doc.cell = g.cell ?? DEFAULT_CELL
    for (const { pixels, ...data } of g.layers) {
      const layer: Layer = { ...data, canvas: newCanvas(g.width, g.height) }
      if (pixels) {
        const bitmap = await createImageBitmap(pixels)
        ctx2d(layer.canvas).drawImage(bitmap, 0, 0)
        bitmap.close()
        doc.encoded.set(layer.canvas, Promise.resolve(pixels))
      } else {
        await Promise.all(layer.shapes.map((o) => o.image && loadImage(o.image)))
        doc.paintShapes(layer)
      }
      doc.layers.push(layer)
    }
    doc.active = g.active
    doc.compose()
    return doc
  }
}
