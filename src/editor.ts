import { saveSettings, loadSettings, type Settings } from './settings'
import { toHex } from './color'
import { ctx2d, Drawing, newId, newCanvas, type Layer } from './drawing'
import {
  handles,
  loadImage,
  boxBetween,
  isLine,
  snap,
  measureText,
  moveHandle,
  textSize,
  hitTest,
  type Handle,
  type Shape,
  type ShapeKind,
} from './shapes'
import type { Action, GestureHost } from './gestures'
import { brushById, type Brush } from './brushes'
import { Painter } from './painter'
import { floodFill } from './fill'
import { cellAt, cellRect, cellsBetween, mirrorCell } from './grid'
import { addTile, builtInTiles, ERASE, ownTiles, removeTile, square, stampTile, type Tile } from './tiles'
import { Tracer, type Sample } from './stroke'
import { toDrawing, clampRect, toScreen, distance, fit, union, type Point, type Rect, type View } from './view'

export type Tool = 'brush' | 'eraser' | 'fill' | 'lasso' | 'shapes' | 'tiles'
export type ShapeTool = 'move' | Exclude<ShapeKind, 'image'>

/** Pixels cut out with the lasso, while they move over their layer. */
interface Floating {
  layer: Layer
  /** The layer without the cut-out pixels. */
  base: HTMLCanvasElement
  pixels: HTMLCanvasElement
  box: Shape
  origin: Rect
  changed: boolean
}

/** What the editor needs from the UI. */
export interface EditorUi {
  /** Something changed: the controls need refreshing. */
  refresh(): void
  notify(text: string): void
  /** Closes the open panel, if any; true if it closed one. */
  closePanel(): boolean
  askText(current: string): Promise<string | null>
  askTileName(current: string): Promise<string | null>
  /** Part of the screen the bars leave free. */
  freeArea(): Rect
}

const HANDLE_RADIUS = 24
const ROTATE_HANDLE_GAP = 34
const MAX_IMAGE_SIDE = 2048

export class Editor implements GestureHost {
  readonly settings: Settings = loadSettings()
  doc!: Drawing
  tool: Tool = 'brush'
  shapeTool: ShapeTool = 'rect'
  symmetry = false
  readonly tiles: Tile[] = builtInTiles()
  /** The next square tapped becomes a new tile. */
  picking = false
  /** Diameter shown while the size slider is moving. */
  previewSize: number | null = null

  private v: View = { x: 0, y: 0, scale: 1, rotation: 0 }
  private fitted = true
  private selection: string | null = null
  private floating: Floating | null = null
  private lasso: Point[] | null = null
  private eyedropper: { at: Point; color: string } | null = null
  private tweaking = false
  private live: Action | null = null
  private requested = 0
  private dpr = 1
  private theme = { desk: '', accent: '', paper: '' }
  private readonly ctx: CanvasRenderingContext2D
  private readonly probe = ctx2d(newCanvas(1, 1), { willReadFrequently: true })

  constructor(
    private readonly screen: HTMLCanvasElement,
    private readonly ui: EditorUi,
  ) {
    this.ctx = ctx2d(screen)
    new ResizeObserver(() => this.measure()).observe(screen)
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.measure())
  }

  setDrawing(doc: Drawing): void {
    this.live = this.floating = this.lasso = this.selection = null
    this.picking = false
    this.doc?.release()
    this.doc = doc
    this.fitted = true
    this.measure()
    this.ui.refresh()
  }

  private measure(): void {
    this.dpr = devicePixelRatio
    this.screen.width = Math.round(this.screen.clientWidth * this.dpr)
    this.screen.height = Math.round(this.screen.clientHeight * this.dpr)
    const css = getComputedStyle(this.screen)
    this.theme = {
      desk: css.getPropertyValue('--desk'),
      accent: css.getPropertyValue('--accent'),
      paper: css.getPropertyValue('--surface'),
    }
    if (!this.doc) return
    if (this.fitted) this.fit()
    this.requestFrame()
  }

  // -------------------------------------------------------------- view

  view(): View {
    return this.v
  }

  setView(v: View): void {
    this.v = v
    this.fitted = false
    this.requestFrame()
    this.ui.refresh()
  }

  fit(): void {
    this.v = fit(this.doc.width, this.doc.height, this.ui.freeArea(), this.dpr)
    this.fitted = true
    this.requestFrame()
    this.ui.refresh()
  }

  get isFitted(): boolean {
    return this.fitted
  }

  get zoom(): number {
    return this.v.scale * this.dpr
  }

  private toDoc(p: Point): Point {
    return toDrawing(this.v, p)
  }

  // -------------------------------------------------------------- sizes and color

  get brush(): Brush {
    return brushById(this.tool === 'eraser' ? this.settings.eraser : this.settings.brush)
  }

  get size(): number {
    const o = this.selected
    if (this.tool === 'fill') return this.settings.tolerance
    if (this.tool === 'tiles') return this.doc.cell
    if (this.tool === 'shapes') return o ? (o.kind === 'text' ? textSize(o) : o.thickness) : this.settings.thickness
    return this.settings.sizes[this.brush.id].size
  }

  set size(n: number) {
    if (this.tool === 'fill') this.settings.tolerance = n
    else if (this.tool === 'tiles') {
      this.doc.cell = n
      this.doc.onModified()
    } else if (this.tool === 'shapes') {
      if (this.selected?.kind !== 'text') this.settings.thickness = n
      this.tweak((o) => (o.kind === 'text' ? measureText(o, Math.max(8, n)) : { ...o, thickness: n }))
    } else this.settings.sizes[this.brush.id].size = n
    this.settingsChanged()
  }

  get opacity(): number {
    if (this.tool === 'fill') return this.settings.fillOpacity
    if (this.tool === 'tiles') return 1
    if (this.tool === 'shapes') return this.selected?.opacity ?? this.settings.shapeOpacity
    return this.settings.sizes[this.brush.id].opacity
  }

  set opacity(n: number) {
    if (this.tool === 'fill') this.settings.fillOpacity = n
    else if (this.tool === 'shapes') {
      this.settings.shapeOpacity = n
      this.tweak((o) => ({ ...o, opacity: n }))
    } else this.settings.sizes[this.brush.id].opacity = n
    this.settingsChanged()
  }

  get color(): string {
    return (this.tool === 'shapes' && this.selected?.stroke) || this.settings.color
  }

  set color(c: string) {
    this.settings.color = c
    if (this.tool === 'shapes') this.tweak((o) => ({ ...o, stroke: c }))
    this.settingsChanged()
  }

  get fill(): string | null {
    const o = this.selected
    return o ? o.fill : this.settings.fill
  }

  set fill(c: string | null) {
    this.settings.fill = c
    this.tweak((o) => ({ ...o, fill: c }))
    this.settingsChanged()
  }

  get sketchy(): boolean {
    return this.selected?.sketchy ?? this.settings.sketchy
  }

  set sketchy(on: boolean) {
    this.settings.sketchy = on
    this.tweak((o) => (o.kind === 'text' ? measureText({ ...o, sketchy: on }, textSize(o)) : { ...o, sketchy: on }))
    this.endTweak()
    this.settingsChanged()
  }

  private useColor(c: string): void {
    this.settings.recents = [c, ...this.settings.recents.filter((r) => r !== c)].slice(0, 8)
    saveSettings(this.settings)
  }

  settingsChanged(): void {
    saveSettings(this.settings)
    this.ui.refresh()
    this.requestFrame()
  }

  // -------------------------------------------------------------- tools

  selectTool(h: Tool): void {
    if (h === this.tool) return
    this.dropSelection()
    this.picking = false
    this.tool = h
    this.ui.refresh()
  }

  selectShapeTool(f: ShapeTool): void {
    if (f !== 'move') this.selection = null
    this.shapeTool = f
    this.ui.refresh()
    this.requestFrame()
  }

  selectLayer(id: string): void {
    this.dropSelection()
    this.doc.active = id
    this.ui.refresh()
  }

  /** Changes the layers or the background as one undoable step. */
  edit(f: (d: Drawing) => void, canvases = 0): void {
    if (this.live) return // another finger is still drawing
    this.dropSelection()
    this.doc.remember(canvases)
    f(this.doc)
    this.doc.modified()
    this.ui.refresh()
    this.requestFrame()
  }

  /** Like `edit`, for controls that are dragged: a single step until `endTweak`. */
  slide(f: (d: Drawing) => void): void {
    if (!this.tweaking) this.doc.remember()
    this.tweaking = true
    f(this.doc)
    this.doc.modified()
    this.requestFrame()
  }

  endTweak(): void {
    this.tweaking = false
  }

  undo(): void {
    if (this.live) return
    if (this.floating) this.cancelFloating()
    else this.doc.undo()
    this.endTweak()
    this.ui.refresh()
    this.requestFrame()
  }

  redo(): void {
    if (this.live) return
    this.dropSelection()
    this.doc.redo()
    this.ui.refresh()
    this.requestFrame()
  }

  // -------------------------------------------------------------- gestures

  stylusOnly(): boolean {
    return this.settings.stylusOnly === true
  }

  stylusSeen(): void {
    if (this.settings.stylusOnly !== null) return
    this.settings.stylusOnly = true
    this.settingsChanged()
    this.ui.notify('Stylus detected: fingers now only move the canvas. You can change this in the menu.')
  }

  tap(fingers: number): void {
    if (fingers === 2 && this.canUndo) {
      this.undo()
      this.ui.notify('Undone')
    } else if (fingers === 3 && this.doc.canRedo) {
      this.redo()
      this.ui.notify('Redone')
    }
  }

  get canUndo(): boolean {
    return !!this.floating || this.doc.canUndo
  }

  start(m: Sample): Action | null {
    if (this.ui.closePanel()) return null
    return this.keepAlive(this.createAction(m))
  }

  hold(m: Sample): Action | null {
    if (this.tool === 'lasso' || this.tool === 'shapes' || this.tool === 'tiles') return null
    if (this.ui.closePanel()) return null
    return this.keepAlive(this.eyedropperAction(m))
  }

  private keepAlive(a: Action | null): Action | null {
    if (!a) return null
    this.live = a
    this.requestFrame()
    const end = (f: () => void) => () => {
      this.live = null
      f()
      this.requestFrame()
      this.ui.refresh()
    }
    return {
      move: (ms) => {
        a.move(ms)
        this.requestFrame()
      },
      finish: end(() => a.finish()),
      cancel: end(() => a.cancel()),
    }
  }

  private createAction(m: Sample): Action | null {
    switch (this.tool) {
      case 'brush':
        return this.brushAction(m)
      case 'eraser':
        return this.doc.activeLayer.kind === 'shapes' ? this.eraseShapesAction(m) : this.brushAction(m)
      case 'fill':
        return this.fillAction(m)
      case 'lasso':
        return this.lassoAction(m)
      case 'shapes':
        if (this.shapeTool === 'move') return this.moveAction(m)
        return this.shapeTool === 'text' ? this.textAction(m) : this.shapeAction(m, this.shapeTool)
      case 'tiles':
        return this.picking ? this.pickSquareAction(m) : this.tileAction(m)
    }
  }

  /**
   * The layer the next action lands on. If the active one is of the other kind, uses
   * the one above it or creates one, so the latest work always stays in view.
   */
  private layerFor(kind: Layer['kind']): { layer: Layer; created: boolean } | null {
    const { doc } = this
    const active = doc.activeLayer
    if (!active.visible) {
      this.ui.notify(`Layer “${active.name}” is hidden`)
      return null
    }
    if (active.kind === kind) return { layer: active, created: false }
    const onTop = doc.layers[doc.activeIndex + 1]
    if (onTop?.kind === kind && onTop.visible) {
      doc.active = onTop.id
      return { layer: onTop, created: false }
    }
    if (!this.hasRoomForLayer()) return null
    doc.remember()
    const layer = doc.addLayer(kind)
    this.ui.notify(`New layer “${layer.name}”`)
    return { layer, created: true }
  }

  hasRoomForLayer(): boolean {
    if (this.doc.layers.length < this.doc.maxLayers) return true
    this.ui.notify(`This size allows ${this.doc.maxLayers} layers. Merge or delete one.`)
    return false
  }

  private brushAction(m0: Sample): Action | null {
    const target = this.layerFor('drawing')
    if (!target) return null
    const { layer, created } = target
    const { brush, size, opacity } = this
    const { color, smoothing } = this.settings
    const painter = new Painter(this.doc, layer, brush, { color, size, opacity, symmetry: this.symmetry })
    const { minSize, spacing } = brush
    const tracer = new Tracer({ size, minSize, spacing, smoothing, scale: this.v.scale })
    const feed = (ms: Sample[]) => painter.paint(ms.flatMap((m) => tracer.add({ ...m, ...this.toDoc(m) })))
    feed([m0])
    return {
      move: feed,
      frame: (t) => painter.paint(tracer.idle(t)),
      finish: () => {
        painter.paint(tracer.finish())
        painter.finish(created)
        if (brush.group === 'paint' && brush.tip !== 'smudge') this.useColor(color)
      },
      cancel: () => {
        this.doc.discardBlend()
        if (created) this.doc.revert()
      },
    }
  }

  private fillAction(m0: Sample): Action {
    let m = m0
    return {
      move: (ms) => (m = ms.at(-1)!),
      finish: () => this.fillAt(this.toDoc(m)),
      cancel: () => {},
    }
  }

  private fillAt(p: Point): void {
    const { width, height, composite } = this.doc
    const x = Math.floor(p.x)
    const y = Math.floor(p.y)
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const target = this.layerFor('drawing')
    if (!target) return
    // Reads the flattened drawing, so you can color on a layer below the line art.
    const reader = ctx2d(newCanvas(width, height), { willReadFrequently: true })
    reader.drawImage(composite, 0, 0)
    const { mask, area } = floodFill(reader.getImageData(0, 0, width, height).data, width, height, x, y, this.settings.tolerance)
    reader.canvas.width = 0
    const blot = new ImageData(area.w, area.h)
    const color = this.settings.color
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
    for (let j = 0; j < area.h; j++) {
      for (let i = 0; i < area.w; i++) {
        if (mask[(area.y + j) * width + area.x + i]) blot.data.set([r, g, b, 255], (j * area.w + i) * 4)
      }
    }
    const painter = new Painter(this.doc, target.layer, brushById('fineliner'), {
      color,
      size: 1,
      opacity: this.settings.fillOpacity,
      symmetry: false,
    })
    painter.pour(blot, area.x, area.y)
    painter.finish(target.created)
    this.useColor(color)
  }

  private eyedropperAction(m0: Sample): Action {
    const look = (m: Sample) => {
      this.eyedropper = { at: m, color: this.readColor(this.toDoc(m)) ?? this.eyedropper?.color ?? this.settings.color }
    }
    look(m0)
    return {
      move: (ms) => look(ms.at(-1)!),
      finish: () => {
        this.color = this.eyedropper!.color
        this.eyedropper = null
      },
      cancel: () => (this.eyedropper = null),
    }
  }

  private readColor(p: Point): string | null {
    const { width, height, composite } = this.doc
    if (p.x < 0 || p.y < 0 || p.x >= width || p.y >= height) return null
    this.probe.globalCompositeOperation = 'copy'
    this.probe.drawImage(composite, -Math.floor(p.x), -Math.floor(p.y))
    const [r, g, b, a] = this.probe.getImageData(0, 0, 1, 1).data
    if (!a) return null
    // Compositing rounds ±1 per channel: if the color was used before, return the exact one.
    const used = this.settings.recents.find((c) => [r, g, b].every((n, i) => Math.abs(parseInt(c.slice(1 + i * 2, 3 + i * 2), 16) - n) <= 2))
    return used ?? `#${toHex(r)}${toHex(g)}${toHex(b)}`
  }

  private panAction(m0: Sample): Action {
    const v = this.v
    return {
      move: (ms) => {
        const m = ms.at(-1)!
        this.setView({ ...v, x: v.x + m.x - m0.x, y: v.y + m.y - m0.y })
      },
      finish: () => {},
      cancel: () => {},
    }
  }

  // -------------------------------------------------------------- tiles

  /** The tile to paint with; null when erasing squares. */
  get tile(): Tile | null {
    const { tile } = this.settings
    return tile === ERASE ? null : (this.tiles.find((t) => t.id === tile) ?? this.tiles[0])
  }

  selectTile(id: string): void {
    this.picking = false
    this.settings.tile = id
    this.settingsChanged()
  }

  pickSquare(on: boolean): void {
    this.picking = on
    this.ui.refresh()
  }

  async loadTiles(): Promise<void> {
    try {
      const loaded = await ownTiles()
      for (const r of loaded) if (r.status === 'fulfilled') this.tiles.push(r.value)
      if (loaded.some((r) => r.status === 'rejected')) this.ui.notify('Couldn’t load some of your tiles')
      this.ui.refresh()
    } catch {
      this.ui.notify('Couldn’t load your tiles')
    }
  }

  private async keepTile(name: string, canvas: HTMLCanvasElement): Promise<Tile | null> {
    try {
      const tile = await addTile(name, canvas)
      this.tiles.push(tile)
      this.ui.refresh()
      return tile
    } catch {
      this.ui.notify('Couldn’t save the tile')
      return null
    }
  }

  async importTiles(files: File[]): Promise<void> {
    const before = this.settings.tile
    let last: Tile | null = null
    for (const file of files) {
      try {
        last = (await this.keepTile(file.name.replace(/\.[^.]*$/, '') || 'Tile', await square(file))) ?? last
      } catch {
        this.ui.notify(`Couldn’t open “${file.name}”`)
      }
    }
    // Unless another one was chosen in the meantime.
    if (last && this.settings.tile === before) this.selectTile(last.id)
  }

  async deleteTile(tile: Tile): Promise<void> {
    try {
      await removeTile(tile.id)
      this.tiles.splice(this.tiles.indexOf(tile), 1)
      this.ui.refresh()
    } catch {
      this.ui.notify('Couldn’t delete the tile')
    }
  }

  private tileAction(m0: Sample): Action | null {
    const { doc, tile } = this
    if (!tile && doc.activeLayer.kind === 'shapes') {
      this.ui.notify('This is a shapes layer: choose a drawing layer to erase its squares')
      return null
    }
    const target = this.layerFor('drawing')
    if (!target) return null
    const { layer, created } = target
    const { cell } = doc
    const ctx = doc.beginBlend(layer)
    if (layer.alphaLocked) ctx.globalCompositeOperation = 'source-atop'
    const painted = new Set<string>()
    let bounds: Rect | null = null
    let dirty: Rect | null = null
    const paint = (c: Point, flipped: boolean) => {
      const z = cellRect(c, cell)
      const visible = clampRect(z, doc.width, doc.height)
      if (!visible || painted.has(`${c.x},${c.y}`)) return
      painted.add(`${c.x},${c.y}`)
      if (tile) stampTile(ctx, tile.canvas, z, flipped)
      else ctx.clearRect(z.x, z.y, z.w, z.h)
      dirty = union(dirty, visible)
    }
    // Once per batch of samples: a fast finger crosses many squares and composing every layer for each one lags behind.
    const show = () => {
      if (!dirty) return
      bounds = union(bounds, dirty)
      doc.compose(dirty)
      dirty = null
    }
    let last = cellAt(this.toDoc(m0), cell)
    const goTo = (to: Point) => {
      for (const c of cellsBetween(last, to)) {
        paint(c, false)
        if (this.symmetry) paint(mirrorCell(c, cell, doc.width), true)
      }
      last = to
    }
    goTo(last)
    show()
    const cancel = () => {
      doc.discardBlend()
      if (created) doc.revert()
    }
    return {
      move: (ms) => {
        for (const m of ms) goTo(cellAt(this.toDoc(m), cell))
        show()
      },
      finish: () => (bounds ? doc.commitBlend(layer, bounds, created) : cancel()),
      cancel,
    }
  }

  /** Outlines the square under the finger and, on lifting it, turns what is drawn there into a tile. */
  private pickSquareAction(m0: Sample): Action {
    let z: Rect
    const aim = (m: Sample) => {
      z = cellRect(cellAt(this.toDoc(m), this.doc.cell), this.doc.cell)
      const [x, y] = [z.x + z.w, z.y + z.h]
      this.lasso = [{ x: z.x, y: z.y }, { x, y: z.y }, { x, y }, { x: z.x, y }]
    }
    aim(m0)
    return {
      move: (ms) => aim(ms.at(-1)!),
      finish: () => {
        this.lasso = null
        void this.captureTile(z)
      },
      cancel: () => (this.lasso = null),
    }
  }

  private async captureTile(z: Rect): Promise<void> {
    const canvas = this.doc.cutOut(z)
    if (!paintedArea(ctx2d(canvas).getImageData(0, 0, z.w, z.h))) return this.ui.notify('There is nothing drawn in that square')
    this.pickSquare(false)
    const suggested = `Tile ${this.tiles.filter((t) => t.own).length + 1}`
    const name = await this.ui.askTileName(suggested)
    if (name === null) return
    const tile = await this.keepTile(name || suggested, canvas)
    if (tile) this.selectTile(tile.id)
  }

  // -------------------------------------------------------------- shapes

  private findShape(id: string | null): { layer: Layer; o: Shape } | null {
    for (const layer of this.doc.layers) {
      const o = id && layer.shapes.find((k) => k.id === id)
      if (o) return { layer, o }
    }
    return null
  }

  get selected(): Shape | null {
    return this.tool === 'shapes' ? (this.findShape(this.selection)?.o ?? null) : null
  }

  private replaceShape(o: Shape): void {
    const { layer } = this.findShape(o.id)!
    this.doc.setShapes(
      layer,
      layer.shapes.map((k) => (k.id === o.id ? o : k)),
    )
    this.doc.compose()
  }

  /** Changes the selected shape; consecutive changes count as one until `endTweak`. */
  private tweak(f: (o: Shape) => Shape): void {
    const o = this.selected
    if (!o) return
    if (!this.tweaking) this.doc.remember()
    this.tweaking = true
    this.replaceShape(f(o))
    this.doc.onModified()
  }

  /** Changes the shape list of the selected shape's layer, as one undoable step. */
  private reorder(f: (list: Shape[], o: Shape) => Shape[]): void {
    const found = this.findShape(this.selection)
    if (!found) return
    this.doc.remember()
    this.doc.setShapes(found.layer, f(found.layer.shapes, found.o))
    this.doc.modified()
    this.ui.refresh()
    this.requestFrame()
  }

  private addShape(o: Shape, layer: Layer): void {
    this.doc.setShapes(layer, [...layer.shapes, o])
    this.selection = o.id
    this.shapeTool = 'move'
    this.doc.modified()
  }

  private newShape(kind: ShapeKind, box: Pick<Shape, 'x' | 'y' | 'w' | 'h'>): Shape {
    const { color, fill, thickness, shapeOpacity, sketchy } = this.settings
    return {
      id: newId(),
      kind,
      ...box,
      rotation: 0,
      stroke: color,
      fill: kind === 'rect' || kind === 'ellipse' || kind === 'diamond' ? fill : null,
      thickness,
      opacity: shapeOpacity,
      sketchy,
      seed: Math.floor(Math.random() * 2 ** 31),
    }
  }

  private shapeAction(m0: Sample, kind: ShapeKind): Action | null {
    const p0 = this.toDoc(m0)
    const target = this.layerFor('shapes')
    if (!target) return null
    const { layer, created } = target
    const previous = layer.shapes
    let o: Shape | null = null
    const undoAdd = () => {
      this.doc.setShapes(layer, previous)
      this.doc.compose()
      if (created) this.doc.revert()
    }
    return {
      move: (ms) => {
        const p = snap(kind, p0, this.toDoc(ms.at(-1)!))
        const box = isLine({ kind }) ? { ...p0, w: p.x - p0.x, h: p.y - p0.y } : boxBetween(p0, p)
        o = o ? { ...o, ...box } : this.newShape(kind, box)
        this.doc.setShapes(layer, [...previous, o])
        this.doc.compose()
      },
      finish: () => {
        if (!o || Math.hypot(o.w, o.h) * this.v.scale < 8) {
          undoAdd()
          this.ui.notify('Drag to draw the shape')
          return
        }
        this.doc.setShapes(layer, previous)
        if (!created) this.doc.remember()
        this.addShape(o, layer)
        this.useColor(o.stroke)
      },
      cancel: undoAdd,
    }
  }

  private textAction(m0: Sample): Action {
    return { move: () => {}, finish: () => void this.write(this.toDoc(m0)), cancel: () => {} }
  }

  private async write(p: Point): Promise<void> {
    const text = await this.ui.askText('')
    const target = text && this.layerFor('shapes')
    if (!target) return
    if (!target.created) this.doc.remember()
    const o = measureText({ ...this.newShape('text', { ...p, w: 0, h: 0 }), text }, Math.round(this.doc.width / 14))
    this.addShape({ ...o, y: p.y - o.h / 2 }, target.layer)
    this.ui.refresh()
    this.requestFrame()
  }

  async editText(): Promise<void> {
    const o = this.selected
    if (o?.kind !== 'text') return
    const text = await this.ui.askText(o.text ?? '')
    if (text === null || text === o.text) return
    if (!text) return this.deleteSelection()
    this.tweak((k) => measureText({ ...k, text }, textSize(o)))
    this.endTweak()
    this.ui.refresh()
    this.requestFrame()
  }

  async importImage(file: Blob): Promise<void> {
    let bitmap: ImageBitmap
    try {
      bitmap = await createImageBitmap(file)
    } catch {
      this.ui.notify('Couldn’t open that image')
      return
    }
    // Camera photos are huge: store them at a reasonable size.
    const f = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height))
    const c = newCanvas(Math.round(bitmap.width * f), Math.round(bitmap.height * f))
    ctx2d(c).drawImage(bitmap, 0, 0, c.width, c.height)
    bitmap.close()
    const image = await new Promise<Blob | null>((ok) => c.toBlob(ok, file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.92))
    if (!image) {
      this.ui.notify('Couldn’t prepare that image')
      return
    }
    await loadImage(image)
    this.selectTool('shapes')
    this.selection = null
    const target = this.layerFor('shapes')
    if (!target) return
    if (!target.created) this.doc.remember()
    const fitScale = Math.min(1, (this.doc.width * 0.8) / c.width, (this.doc.height * 0.8) / c.height)
    const [w, h] = [c.width * fitScale, c.height * fitScale]
    const box = { x: (this.doc.width - w) / 2, y: (this.doc.height - h) / 2, w, h }
    this.addShape({ ...this.newShape('image', box), opacity: 1, image }, target.layer)
    this.ui.refresh()
    this.requestFrame()
  }

  private handleAt(o: Shape, p: Point): Handle | null {
    let best: Handle | null = null
    let nearest = HANDLE_RADIUS
    for (const [handle, q] of handles(o, ROTATE_HANDLE_GAP / this.v.scale)) {
      const d = distance(toScreen(this.v, q), p)
      if (d < nearest) [nearest, best] = [d, handle]
    }
    return best
  }

  private moveAction(m0: Sample): Action {
    const p0 = this.toDoc(m0)
    let from = this.selected
    const handle = from && this.handleAt(from, m0)
    if (!handle) {
      from = null
      for (const layer of this.doc.layers.toReversed()) {
        if (layer.visible) from ??= hitTest(layer.shapes, p0, 14 / this.v.scale)
        if (from) {
          this.doc.active = layer.id
          break
        }
      }
      this.selection = from?.id ?? null
      if (!from) return this.panAction(m0)
    }
    const o = from!
    let moved = false
    return {
      move: (ms) => {
        const p = this.toDoc(ms.at(-1)!)
        if (!moved) this.doc.remember()
        moved = true
        this.replaceShape(handle ? moveHandle(o, handle, p) : { ...o, x: o.x + p.x - p0.x, y: o.y + p.y - p0.y })
      },
      finish: () => {
        if (moved) this.doc.onModified()
      },
      cancel: () => {
        if (moved) this.doc.revert()
      },
    }
  }

  private eraseShapesAction(m0: Sample): Action {
    const { doc } = this
    const layer = doc.activeLayer
    let erased = false
    const erase = (ms: Sample[]) => {
      for (const m of ms) {
        const o = hitTest(layer.shapes, this.toDoc(m), 10 / this.v.scale)
        if (!o) continue
        if (!erased) doc.remember()
        erased = true
        doc.setShapes(
          layer,
          layer.shapes.filter((k) => k !== o),
        )
        doc.compose()
      }
    }
    erase([m0])
    return {
      move: erase,
      finish: () => {
        if (erased) doc.onModified()
        else this.ui.notify('This is a shapes layer: tap a shape to erase it')
      },
      cancel: () => {
        if (erased) doc.revert()
      },
    }
  }

  // -------------------------------------------------------------- selection actions

  get hasSelection(): boolean {
    return !!(this.floating || this.selected)
  }

  dropSelection(): void {
    this.stampDown()
    this.selection = null
    this.endTweak()
    this.requestFrame()
  }

  deleteSelection(): void {
    const f = this.floating
    if (!f) return this.reorder((list, o) => list.filter((k) => k !== o))
    this.floating = null
    const ctx = ctx2d(this.doc.blend)
    ctx.clearRect(0, 0, this.doc.width, this.doc.height)
    ctx.drawImage(f.base, 0, 0)
    this.doc.commitBlend(f.layer, f.origin)
    this.ui.refresh()
    this.requestFrame()
  }

  duplicateSelection(): void {
    const d = 24 / this.v.scale
    const f = this.floating
    if (f) {
      f.changed = true
      this.stampDown()
      const box = { ...f.box, x: f.box.x + d, y: f.box.y + d }
      const base = newCanvas(this.doc.width, this.doc.height)
      ctx2d(base).drawImage(f.layer.canvas, 0, 0)
      this.floating = { ...f, base, box, origin: this.boundsOf(box), changed: true }
      this.paintFloating()
      this.ui.refresh()
      return
    }
    this.reorder((list, o) => {
      const copy = { ...o, id: newId(), x: o.x + d, y: o.y + d }
      this.selection = copy.id
      return [...list, copy]
    })
  }

  bringToFront(): void {
    this.reorder((list, o) => [...list.filter((k) => k !== o), o])
  }

  sendToBack(): void {
    this.reorder((list, o) => [o, ...list.filter((k) => k !== o)])
  }

  // -------------------------------------------------------------- lasso

  private lassoAction(m0: Sample): Action | null {
    const f = this.floating
    const p0 = this.toDoc(m0)
    if (f) {
      const from = f.box
      const handle = this.handleAt(from, m0)
      if (handle || hitTest([from], p0, 14 / this.v.scale)) {
        return {
          move: (ms) => {
            const p = this.toDoc(ms.at(-1)!)
            f.box = handle ? moveHandle(from, handle, p) : { ...from, x: from.x + p.x - p0.x, y: from.y + p.y - p0.y }
            f.changed = true
            this.paintFloating()
          },
          finish: () => {},
          cancel: () => {
            f.box = from
            this.paintFloating()
          },
        }
      }
      this.stampDown()
    }
    this.lasso = [p0]
    return {
      move: (ms) => this.lasso!.push(...ms.map((m) => this.toDoc(m))),
      finish: () => {
        const polygon = this.lasso!
        this.lasso = null
        if (polygon.length > 2) this.lift(polygon)
      },
      cancel: () => (this.lasso = null),
    }
  }

  liftAll(): void {
    this.stampDown()
    const { width: w, height: h } = this.doc
    this.lift([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }])
  }

  /** Lifts what the polygon encloses off the layer so it can be moved. */
  private lift(polygon: Point[]): void {
    const { doc } = this
    const layer = doc.activeLayer
    if (layer.kind !== 'drawing') return this.ui.notify('The lasso works on drawing layers. To move shapes, use “Select and move” in Shapes.')
    if (!layer.visible) return this.ui.notify(`Layer “${layer.name}” is hidden`)
    const xs = polygon.map((p) => p.x)
    const ys = polygon.map((p) => p.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const z = clampRect({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }, doc.width, doc.height)
    if (!z) return
    const outline = new Path2D()
    polygon.forEach((p) => outline.lineTo(p.x, p.y))
    outline.closePath()

    const loose = ctx2d(newCanvas(z.w, z.h), { willReadFrequently: true })
    loose.translate(-z.x, -z.y)
    loose.fill(outline)
    loose.globalCompositeOperation = 'source-in'
    loose.drawImage(layer.canvas, 0, 0)
    const painted = paintedArea(loose.getImageData(0, 0, z.w, z.h))
    if (!painted) return this.ui.notify('Nothing is drawn there on this layer')

    const pixels = newCanvas(painted.w, painted.h)
    ctx2d(pixels).drawImage(loose.canvas, -painted.x, -painted.y)
    const base = newCanvas(doc.width, doc.height)
    const b = ctx2d(base)
    b.drawImage(layer.canvas, 0, 0)
    b.globalCompositeOperation = 'destination-out'
    b.fill(outline)
    const origin = { x: z.x + painted.x, y: z.y + painted.y, w: painted.w, h: painted.h }
    this.floating = { layer, base, pixels, box: this.newShape('image', origin), origin: z, changed: false }
    this.paintFloating()
    this.ui.refresh()
  }

  private paintFloating(): void {
    const { base, pixels, box, layer } = this.floating!
    const ctx = this.doc.beginBlend(layer)
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(base, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    ctx.save()
    ctx.imageSmoothingQuality = 'high'
    ctx.translate(box.x + box.w / 2, box.y + box.h / 2)
    ctx.rotate(box.rotation)
    ctx.drawImage(pixels, -box.w / 2, -box.h / 2, box.w, box.h)
    ctx.restore()
    this.doc.compose()
    this.requestFrame()
  }

  private boundsOf(o: Shape): Rect {
    return handles(o, 0).reduce<Rect | null>((r, [, p]) => union(r, { x: p.x - 2, y: p.y - 2, w: 4, h: 4 }), null)!
  }

  /** Drops the lifted pixels where they are. */
  private stampDown(): void {
    const f = this.floating
    if (!f) return
    if (!f.changed) return this.cancelFloating()
    this.floating = null
    this.doc.commitBlend(f.layer, union(f.origin, this.boundsOf(f.box)))
  }

  private cancelFloating(): void {
    this.floating = null
    this.doc.discardBlend()
  }

  flip(): void {
    const f = this.floating
    if (!f) return
    const c = newCanvas(f.pixels.width, f.pixels.height)
    const ctx = ctx2d(c)
    ctx.scale(-1, 1)
    ctx.drawImage(f.pixels, -c.width, 0)
    f.pixels = c
    f.changed = true
    this.paintFloating()
  }

  // -------------------------------------------------------------- screen

  requestFrame(): void {
    this.requested ||= requestAnimationFrame((t) => {
      this.requested = 0
      this.live?.frame?.(t)
      this.draw()
      if (this.live?.frame) this.requestFrame()
    })
  }

  private draw(): void {
    const { ctx, dpr, doc, theme } = this
    const { x, y, scale, rotation } = this.v
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = theme.desk
    ctx.fillRect(0, 0, this.screen.width, this.screen.height)

    const e = scale * dpr
    ctx.setTransform(e * Math.cos(rotation), e * Math.sin(rotation), -e * Math.sin(rotation), e * Math.cos(rotation), x * dpr, y * dpr)
    if (!doc.background.visible) {
      ctx.fillStyle = this.checkerboard()
      ctx.fillRect(0, 0, doc.width, doc.height)
    }
    ctx.imageSmoothingEnabled = e < 3
    ctx.imageSmoothingQuality = 'medium'
    ctx.drawImage(doc.composite, 0, 0)
    if (this.tool === 'tiles' || this.settings.grid) this.drawGrid()

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.lineCap = ctx.lineJoin = 'round'
    if (this.symmetry) {
      ctx.setLineDash([2, 6])
      this.line([{ x: doc.width / 2, y: 0 }, { x: doc.width / 2, y: doc.height }], false)
      ctx.setLineDash([])
    }
    if (this.lasso) {
      ctx.setLineDash([6, 5])
      this.line(this.lasso, true)
      ctx.setLineDash([])
    }
    const box = this.floating?.box ?? this.selected
    if (box) this.drawHandles(box)
    if (this.previewSize !== null) this.drawSizePreview(this.previewSize)
    if (this.eyedropper) this.drawEyedropper(this.eyedropper)
  }

  /** With the drawing's own transform. Thin rectangles: a path with this many lines is slow to stroke once rotated. */
  private drawGrid(): void {
    const { ctx } = this
    const { cell, width, height } = this.doc
    const { scale } = this.v
    if (cell * scale < 4) return // from this far it would only be a stain
    // Fixed colors with a white halo: the paper does not change with the theme.
    for (const [color, alpha, thickness] of [['#ffffff', 0.35, 2], ['#0a7ba8', 0.6, 0.75]] as const) {
      const w = thickness / scale
      ctx.fillStyle = color
      ctx.globalAlpha = alpha
      for (let x = 0; x <= width; x += cell) ctx.fillRect(x - w / 2, 0, w, height)
      for (let y = 0; y <= height; y += cell) ctx.fillRect(0, y - w / 2, width, w)
    }
    ctx.globalAlpha = 1
  }

  private checkerboard(): CanvasPattern {
    const c = newCanvas(32, 32)
    const k = ctx2d(c)
    k.fillStyle = '#ffffff'
    k.fillRect(0, 0, 32, 32)
    k.fillStyle = '#d9d9d9'
    k.fillRect(0, 0, 16, 16)
    k.fillRect(16, 16, 16, 16)
    return this.ctx.createPattern(c, 'repeat')!
  }

  /** Guide line with a halo, so it shows up over any color. */
  private line(points: Point[], closed: boolean): void {
    const { ctx, theme } = this
    ctx.beginPath()
    for (const p of points) {
      const q = toScreen(this.v, p)
      ctx.lineTo(q.x, q.y)
    }
    if (closed) ctx.closePath()
    ctx.strokeStyle = theme.paper
    ctx.lineWidth = 3.5
    ctx.stroke()
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 1.75
    ctx.stroke()
  }

  private drawHandles(o: Shape): void {
    const { ctx, theme } = this
    const points = handles(o, ROTATE_HANDLE_GAP / this.v.scale)
    const corners = points.filter(([a]) => a !== 'rotate').map(([, p]) => p)
    if (!isLine(o)) this.line(corners, true)
    for (const [handle, p] of points) {
      const q = toScreen(this.v, p)
      ctx.beginPath()
      ctx.arc(q.x, q.y, 7, 0, Math.PI * 2)
      ctx.fillStyle = handle === 'rotate' ? theme.accent : theme.paper
      ctx.fill()
      ctx.strokeStyle = handle === 'rotate' ? theme.paper : theme.accent
      ctx.lineWidth = 2
      ctx.stroke()
    }
  }

  private drawSizePreview(size: number): void {
    const { ctx, theme } = this
    const z = this.ui.freeArea()
    ctx.beginPath()
    ctx.arc(z.x + z.w / 2, z.y + z.h / 2, Math.max(0.5, (size * this.v.scale) / 2), 0, Math.PI * 2)
    ctx.globalAlpha = this.opacity
    ctx.fillStyle = this.tool === 'eraser' ? theme.paper : this.color
    ctx.fill()
    ctx.globalAlpha = 1
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 1.5
    ctx.stroke()
  }

  private drawEyedropper({ at, color }: { at: Point; color: string }): void {
    const { ctx, theme } = this
    const R = 46
    // Above the finger, unless it doesn't fit.
    const cy = at.y - 84 < R ? at.y + 84 : at.y - 84
    ctx.beginPath()
    ctx.arc(at.x, cy, R, 0, Math.PI * 2)
    ctx.strokeStyle = theme.paper
    ctx.lineWidth = 24
    ctx.stroke()
    ctx.lineCap = 'butt'
    ctx.lineWidth = 18
    for (const [c, from] of [[color, Math.PI], [this.settings.color, 0]] as const) {
      ctx.beginPath()
      ctx.arc(at.x, cy, R, from, from + Math.PI)
      ctx.strokeStyle = c
      ctx.stroke()
    }
    ctx.beginPath()
    ctx.arc(at.x, at.y, 5, 0, Math.PI * 2)
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 2
    ctx.stroke()
  }
}

/** Smallest box with anything painted; null if empty. */
function paintedArea({ data, width, height }: ImageData): Rect | null {
  let [x0, y0, x1, y1] = [width, height, -1, -1]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] === 0) continue
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = y
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}
