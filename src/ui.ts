import { hexToHsv, hsvToHex, parseHex, type Hsv } from './color'
import type { BlendMode } from './drawing'
import { $, button, confirm, dialog, el, icon, askText } from './dom'
import type { Editor, ShapeTool, Tool, EditorUi } from './editor'
import { applyGrain, createStamp, BRUSHES, paintDab, type Brush } from './brushes'
import { Tracer } from './stroke'
import { CELL_STEP, MAX_CELL } from './grid'
import { ERASE, isPixelArt } from './tiles'
import { clamp } from './view'

type Panel = 'brushes' | 'color' | 'layers' | 'menu'
type ColorTarget = 'stroke' | 'fill' | 'background'

export interface Actions {
  gallery(): void
  newDrawing(): void
  rename(): void
  share(): void
}

const PALETTE = [
  '#1c1d1f', '#55585e', '#9a9da3', '#d9dadb', '#ffffff', '#4a2f27', '#8a5a3c', '#c68b5c',
  '#e8bf98', '#f7e0cb', '#7d1f2b', '#d1393f', '#ef6a4a', '#f6a04d', '#f9d15c', '#a9c14a',
  '#4d8f4f', '#1f5c4d', '#2f9c95', '#a4dded', '#3f7fc4', '#2b3f86', '#6c4aa0', '#c667a4',
]

const BLEND_MODES: [BlendMode, string][] = [
  ['source-over', 'Normal'],
  ['multiply', 'Multiply'],
  ['darken', 'Darken'],
  ['screen', 'Screen'],
  ['lighten', 'Lighten'],
  ['lighter', 'Add'],
  ['overlay', 'Overlay'],
]

const SHAPE_TOOLS: [ShapeTool, string][] = [
  ['move', 'Select and move'],
  ['rect', 'Rectangle'],
  ['ellipse', 'Ellipse'],
  ['diamond', 'Diamond'],
  ['line', 'Line'],
  ['arrow', 'Arrow'],
  ['text', 'Text'],
]

const MAX_SIZE = 400
const MAX_TOLERANCE = 150

export class Ui implements EditorUi {
  editor!: Editor
  private openPanel: Panel | null = null
  private target: ColorTarget = 'stroke'
  private hsv: Hsv = { h: 0, s: 0, v: 0 }
  private pendingFrame = 0
  private timer = 0
  /** Selected tile the last time the tiles were painted; null if they were not visible. */
  private shownTile: string | null = null
  private readonly sizeSlider = $<HTMLInputElement>('#slider-size')
  private readonly opacitySlider = $<HTMLInputElement>('#slider-opacity')

  constructor(private readonly actions: Actions) {}

  mount(editor: Editor): void {
    this.editor = editor
    const onPress = (id: string, f: () => void) => ($<HTMLButtonElement>(id).onclick = f)
    onPress('#btn-gallery', () => this.actions.gallery())
    onPress('#btn-fit', () => editor.fit())
    onPress('#btn-undo', () => editor.undo())
    onPress('#btn-redo', () => editor.redo())
    onPress('#btn-symmetry', () => {
      editor.symmetry = !editor.symmetry
      editor.settingsChanged()
      this.notify(editor.symmetry ? 'Symmetry on' : 'Symmetry off')
    })
    onPress('#btn-layers', () => {
      editor.dropSelection()
      this.toggle('layers')
    })
    onPress('#btn-menu', () => this.toggle('menu'))
    onPress('#btn-color', () => this.openColor('stroke'))
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
      b.onclick = () => {
        const h = b.dataset.tool as Tool
        const repeated = h === editor.tool
        editor.selectTool(h)
        // Tapping the brush or eraser again opens its variants.
        if (repeated && (h === 'brush' || h === 'eraser')) this.toggle('brushes')
        else this.closePanel()
      }
    }
    this.sizeSlider.oninput = () => {
      editor.size = this.toSize(Number(this.sizeSlider.value))
      if (editor.tool !== 'fill' && editor.tool !== 'tiles') editor.previewSize = editor.size
    }
    this.opacitySlider.oninput = () => {
      editor.opacity = Number(this.opacitySlider.value) / 100
      if (editor.tool !== 'fill' && editor.tool !== 'tiles') editor.previewSize = editor.size
    }
    this.sizeSlider.onchange = this.opacitySlider.onchange = () => {
      editor.previewSize = null
      editor.endTweak()
      editor.settingsChanged()
    }
    $<HTMLInputElement>('#file').onchange = (e) => {
      const field = e.target as HTMLInputElement
      const file = field.files?.[0]
      field.value = ''
      if (file) void editor.importImage(file)
    }
    $<HTMLInputElement>('#tile-files').onchange = (e) => {
      const field = e.target as HTMLInputElement
      const files = [...(field.files ?? [])]
      field.value = ''
      void editor.importTiles(files)
    }
    addEventListener('keydown', (e) => this.onKey(e))
  }

  private onKey(e: KeyboardEvent): void {
    if ($<HTMLDialogElement>('#dialog').open || !$('#gallery').hidden || (e.target as HTMLElement).matches('input[type=text], textarea, select')) return
    const k = e.key.toLowerCase()
    if ((e.ctrlKey || e.metaKey) && k === 'z') {
      e.preventDefault()
      if (e.shiftKey) this.editor.redo()
      else this.editor.undo()
    } else if ((k === 'delete' || k === 'backspace') && this.editor.hasSelection) this.editor.deleteSelection()
    else if (k === 'escape' && !this.closePanel()) this.editor.dropSelection()
  }

  // -------------------------------------------------------------- what the editor asks for

  freeArea() {
    const above = $('#topbar').getBoundingClientRect().bottom
    const below = $('#bottombar').getBoundingClientRect().top
    return { x: 0, y: above, w: innerWidth, h: Math.max(50, below - above) }
  }

  notify(text: string): void {
    const a = $('#toast')
    a.textContent = text
    a.classList.add('visible')
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => a.classList.remove('visible'), 1600 + text.length * 45)
  }

  askText(current: string): Promise<string | null> {
    return askText(current ? 'Edit text' : 'Enter text', current, true)
  }

  askTileName(current: string): Promise<string | null> {
    return askText('Tile name', current)
  }

  closePanel(): boolean {
    if (!this.openPanel) return false
    this.openPanel = null
    this.editor.endTweak()
    this.refresh()
    return true
  }

  refresh(): void {
    this.pendingFrame ||= requestAnimationFrame(() => {
      this.pendingFrame = 0
      this.paint()
    })
  }

  // -------------------------------------------------------------- bars

  private toggle(p: Panel): void {
    this.openPanel = this.openPanel === p ? null : p
    this.editor.endTweak()
    this.refresh()
  }

  private toSize(v: number): number {
    if (this.editor.tool === 'fill') return Math.round((v / 1000) * MAX_TOLERANCE)
    if (this.editor.tool === 'tiles') return Math.max(1, Math.round(((v / 1000) * MAX_CELL) / CELL_STEP)) * CELL_STEP
    const n = MAX_SIZE ** (v / 1000)
    return n < 10 ? Math.round(n * 2) / 2 : Math.round(n)
  }

  private fromSize(n: number): number {
    if (this.editor.tool === 'fill') return (n / MAX_TOLERANCE) * 1000
    if (this.editor.tool === 'tiles') return (n / MAX_CELL) * 1000
    return (Math.log(clamp(n, 1, MAX_SIZE)) / Math.log(MAX_SIZE)) * 1000
  }

  private paint(): void {
    const e = this.editor
    if (!e.doc) return
    $<HTMLButtonElement>('#btn-undo').disabled = !e.canUndo
    $<HTMLButtonElement>('#btn-redo').disabled = !e.doc.canRedo
    $('#btn-symmetry').ariaPressed = String(e.symmetry)
    const fit = $('#btn-fit')
    fit.hidden = e.isFitted
    fit.textContent = `${Math.round(e.zoom * 100)}%`
    for (const b of document.querySelectorAll<HTMLElement>('[data-tool]')) b.ariaPressed = String(b.dataset.tool === e.tool)
    $('#btn-color').style.setProperty('--color', e.color)

    this.sizeSlider.step = String(e.tool === 'tiles' ? (1000 * CELL_STEP) / MAX_CELL : 1)
    if (document.activeElement !== this.sizeSlider || !e.previewSize) this.sizeSlider.value = String(this.fromSize(e.size))
    if (document.activeElement !== this.opacitySlider || !e.previewSize) this.opacitySlider.value = String(e.opacity * 100)
    const [size, opacity] = document.querySelectorAll<HTMLElement>('.slider')
    size.querySelector('span')!.textContent = e.tool === 'fill' ? 'Tolerance' : e.tool === 'shapes' ? 'Thickness' : e.tool === 'tiles' ? 'Grid' : 'Size'
    size.querySelector('output')!.textContent = String(Math.round(e.size * 10) / 10)
    opacity.querySelector('output')!.textContent = `${Math.round(e.opacity * 100)}%`
    // The lasso doesn't paint: its controls would do nothing. Tiles are always opaque.
    this.sizeSlider.disabled = e.tool === 'lasso'
    this.opacitySlider.disabled = e.tool === 'lasso' || e.tool === 'tiles'

    this.paintContext()
    for (const p of ['brushes', 'color', 'layers', 'menu'] as const) {
      const panel = $(`#panel-${p}`)
      const visible = this.openPanel === p
      if (visible) this[`paint_${p}`](panel)
      panel.hidden = !visible
    }
    $('#btn-color').ariaExpanded = String(this.openPanel === 'color')
    $('#btn-layers').ariaExpanded = String(this.openPanel === 'layers')
    $('#btn-menu').ariaExpanded = String(this.openPanel === 'menu')
  }

  /** Floating row with each tool's own controls. */
  private paintContext(): void {
    const e = this.editor
    const area = $('#context')
    area.hidden = this.openPanel !== null
    if (e.tool === 'tiles') return this.paintTiles(area)
    this.shownTile = null
    if (e.tool === 'lasso') {
      area.replaceChildren(
        e.hasSelection
          ? el(
              'div',
              { className: 'row' },
              button('flip', 'Flip', () => e.flip()),
              button('duplicate', 'Duplicate', () => e.duplicateSelection()),
              button('trash', 'Delete', () => e.deleteSelection()),
              button('check', 'Done', () => e.dropSelection()),
            )
          : el(
              'div',
              { className: 'row' },
              el('span', { className: 'hint' }, 'Draw around what you want to move'),
              el('button', { type: 'button', className: 'labeled', onclick: () => e.liftAll() }, icon('all'), 'All'),
            ),
      )
      return
    }
    if (e.tool !== 'shapes') return area.replaceChildren()
    const o = e.selected
    const fillable = !o || o.kind === 'rect' || o.kind === 'ellipse' || o.kind === 'diamond'
    const style = el(
      'div',
      { className: 'row' },
      fillable &&
        el(
          'button',
          { type: 'button', className: 'labeled', onclick: () => this.openColor('fill') },
          el('i', { className: e.fill ? 'swatch' : 'swatch empty', style: `--color: ${e.fill ?? 'transparent'}` }),
          'Fill',
        ),
      o?.kind !== 'image' && button('sketchy', 'Hand-drawn style', () => (e.sketchy = !e.sketchy), { 'aria-pressed': e.sketchy }),
      o?.kind === 'text' && button('edit', 'Edit text', () => void e.editText()),
      !!o && button('duplicate', 'Duplicate', () => e.duplicateSelection()),
      !!o && button('front', 'Bring to front', () => e.bringToFront()),
      !!o && button('back', 'Send to back', () => e.sendToBack()),
      !!o && button('trash', 'Delete', () => e.deleteSelection()),
    )
    const kinds = el(
      'div',
      { className: 'row' },
      ...SHAPE_TOOLS.map(([f, name]) => button(f, name, () => e.selectShapeTool(f), { 'aria-pressed': e.shapeTool === f })),
      button('image', 'Image', () => $('#file').click()),
    )
    area.replaceChildren(style, kinds)
  }

  private paintTiles(area: HTMLElement): void {
    const { editor: e } = this
    const { tile } = e
    const selected = tile?.id ?? ERASE
    const actions = e.picking
      ? el(
          'div',
          { className: 'row' },
          el('span', { className: 'hint' }, 'Tap the square to turn into a tile'),
          button('close', 'Cancel', () => e.pickSquare(false)),
        )
      : el(
          'div',
          { className: 'row' },
          el('span', { className: 'hint' }, tile?.name ?? 'Erase square'),
          tile?.own && button('trash', 'Delete tile', () => void this.deleteTile()),
          button('grid', 'Show grid with every tool', () => {
            e.settings.grid = !e.settings.grid
            e.settingsChanged()
          }, { 'aria-pressed': e.settings.grid }),
          el('button', { type: 'button', className: 'labeled', onclick: () => void this.newTile() }, icon('plus'), 'New tile'),
        )
    const strip = el(
      'div',
      { className: 'row strip', role: 'group', 'aria-label': 'Tiles' },
      button('eraser', 'Erase square', () => e.selectTile(ERASE), { 'aria-pressed': !tile }),
      ...e.tiles.map((t) => {
        t.canvas.className = isPixelArt(t.canvas) ? 'pixel-art' : ''
        return el(
          'button',
          { type: 'button', className: 'icon', 'aria-label': t.name, title: t.name, 'aria-pressed': t === tile, onclick: () => e.selectTile(t.id) },
          t.canvas,
        )
      }),
    )
    // The row is rebuilt on every refresh: it stays where it was, unless there is another tile to show.
    const scroll = area.querySelector('.strip')?.scrollLeft ?? 0
    const focused = area.contains(document.activeElement) && document.activeElement!.ariaLabel
    area.replaceChildren(actions, strip)
    strip.scrollLeft = scroll
    if (focused) area.querySelector<HTMLElement>(`[aria-label="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true })
    if (area.hidden) this.shownTile = null
    else if (this.shownTile !== selected) {
      this.shownTile = selected
      const b = strip.querySelector<HTMLElement>('[aria-pressed=true]')!
      strip.scrollLeft = clamp(strip.scrollLeft, b.offsetLeft + b.offsetWidth - strip.clientWidth, b.offsetLeft)
    }
  }

  private async newTile(): Promise<void> {
    const pick = await dialog<true>((close) => [
      el('h2', {}, 'New tile'),
      el('button', { type: 'button', className: 'option', onclick: () => close(true) }, icon('grid'), 'From a square of the drawing'),
      el(
        'button',
        {
          type: 'button',
          className: 'option',
          onclick: () => {
            $<HTMLDialogElement>('#dialog').close()
            $('#tile-files').click()
          },
        },
        icon('image'),
        'From image files',
      ),
    ])
    if (pick) this.editor.pickSquare(true)
  }

  private async deleteTile(): Promise<void> {
    const { tile } = this.editor
    if (tile?.own && (await confirm('Delete the tile?', `“${tile.name}” will be removed from your tiles. Drawings that use it stay the same.`, 'Delete'))) {
      await this.editor.deleteTile(tile)
    }
  }

  // -------------------------------------------------------------- brushes

  private paint_brushes(panel: HTMLElement): void {
    const { editor: e } = this
    const { settings } = e
    const group = e.tool === 'eraser' ? 'erase' : 'paint'
    const key = group === 'erase' ? 'eraser' : 'brush'
    const list = el('div', { className: 'brushes' })
    for (const p of BRUSHES.filter((k) => k.group === group)) {
      list.append(
        el(
          'button',
          {
            type: 'button',
            'aria-pressed': settings[key] === p.id,
            onclick: () => {
              settings[key] = p.id
              e.settingsChanged()
              this.closePanel()
            },
          },
          brushPreview(p, getComputedStyle(panel).color),
          p.name,
        ),
      )
    }
    const smoothing = el('input', { type: 'range', min: '0', max: '100', value: String(settings.smoothing * 100) })
    smoothing.onchange = () => {
      settings.smoothing = Number(smoothing.value) / 100
      e.settingsChanged()
    }
    panel.replaceChildren(list, el('label', { className: 'inline' }, 'Stabilizer', smoothing))
  }

  // -------------------------------------------------------------- color

  private openColor(target: ColorTarget): void {
    const same = this.openPanel === 'color' && this.target === target
    this.target = target
    this.openPanel = same ? null : 'color'
    this.editor.endTweak()
    this.hsv = hexToHsv(this.targetColor() ?? '#ffffff')
    this.refresh()
  }

  private targetColor(): string | null {
    const e = this.editor
    return this.target === 'stroke' ? e.color : this.target === 'fill' ? e.fill : e.doc.background.color
  }

  private setColor(c: string | null): void {
    const e = this.editor
    if (this.target === 'fill') e.fill = c
    else if (!c) return
    else if (this.target === 'stroke') e.color = c
    else {
      e.slide((d) => (d.background = { color: c, visible: true }))
      this.refresh()
    }
  }

  private paint_color(panel: HTMLElement): void {
    const current = this.targetColor()
    // A gray holds no hue: keep the picker's unless the color has really changed.
    if (current && hsvToHex(this.hsv) !== current) this.hsv = hexToHsv(current)
    if (!panel.firstChild) this.mountColor(panel)
    const { h, s, v } = this.hsv
    panel.style.setProperty('--hue', `hsl(${h} 100% 50%)`)
    const thumb = panel.querySelector<HTMLElement>('.sv i')!
    thumb.style.cssText = `left: ${s * 100}%; top: ${(1 - v) * 100}%; background: ${hsvToHex(this.hsv)}`
    panel.querySelector<HTMLInputElement>('.hue')!.value = String(h)
    const hex = panel.querySelector<HTMLInputElement>('.hex')!
    if (document.activeElement !== hex) hex.value = current ?? ''
    panel.querySelector('h2')!.textContent = { stroke: 'Color', fill: 'Fill', background: 'Paper' }[this.target]
    panel.querySelector<HTMLElement>('.no-fill')!.hidden = this.target !== 'fill'
    const swatch = (c: string) =>
      el('button', {
        type: 'button',
        className: 'swatch',
        style: `--color: ${c}`,
        'aria-label': `Color ${c}`,
        'aria-pressed': c === current,
        onclick: () => {
          this.setColor(c)
          this.editor.endTweak()
        },
      })
    panel.querySelector('.recents')!.replaceChildren(...this.editor.settings.recents.map(swatch))
    panel.querySelector('.palette')!.replaceChildren(...PALETTE.map(swatch))
  }

  private mountColor(panel: HTMLElement): void {
    const patchHsv = (change: Partial<Hsv>) => {
      this.hsv = { ...this.hsv, ...change }
      this.setColor(hsvToHex(this.hsv))
    }
    const end = () => this.editor.endTweak()
    const sv = el('div', { className: 'sv' }, el('i'))
    const look = (e: PointerEvent) => {
      const r = sv.getBoundingClientRect()
      patchHsv({ s: clamp((e.clientX - r.left) / r.width, 0, 1), v: 1 - clamp((e.clientY - r.top) / r.height, 0, 1) })
    }
    sv.onpointerdown = (e) => {
      sv.setPointerCapture(e.pointerId)
      look(e)
    }
    sv.onpointermove = (e) => {
      if (sv.hasPointerCapture(e.pointerId)) look(e)
    }
    sv.onpointerup = sv.onpointercancel = end
    const hue = el('input', { type: 'range', className: 'hue', min: '0', max: '359', 'aria-label': 'Hue' })
    hue.oninput = () => patchHsv({ h: Number(hue.value) })
    hue.onchange = end
    const hex = el('input', { type: 'text', className: 'hex', 'aria-label': 'Color code', maxLength: 7, spellcheck: false, autocapitalize: 'off' })
    hex.oninput = () => {
      const c = parseHex(hex.value)
      if (c) this.setColor(c)
    }
    hex.onchange = end
    const noFill = el('button', { type: 'button', className: 'labeled no-fill', onclick: () => this.setColor(null) }, 'No fill')
    panel.replaceChildren(
      el('div', { className: 'title' }, el('h2'), noFill, hex),
      sv,
      hue,
      el('div', { className: 'recents', role: 'group', 'aria-label': 'Recently used' }),
      el('div', { className: 'palette', role: 'group', 'aria-label': 'Palette' }),
    )
  }

  // -------------------------------------------------------------- layers

  private paint_layers(panel: HTMLElement): void {
    const { editor: e } = this
    const { doc } = e
    const rows = doc.layers.toReversed().map((c) => {
      const isActive = c.id === doc.activeLayer.id
      const mini = el('canvas', { width: 44, height: 44 })
      const f = Math.min(44 / doc.width, 44 / doc.height)
      mini.getContext('2d')!.drawImage(c.canvas, (44 - doc.width * f) / 2, (44 - doc.height * f) / 2, doc.width * f, doc.height * f)
      const row = el(
        'li',
        { className: isActive ? 'active' : '' },
        el(
          'button',
          { type: 'button', className: 'layer', 'aria-pressed': isActive, onclick: () => e.selectLayer(c.id) },
          mini,
          el('span', {}, c.name),
          c.kind === 'shapes' && icon('shapes'),
          c.alphaLocked && icon('lock'),
        ),
        button(c.visible ? 'eye' : 'hidden', c.visible ? `Hide ${c.name}` : `Show ${c.name}`, () =>
          e.edit(() => {
            c.visible = !c.visible
          }),
        ),
      )
      return isActive ? [row, el('li', { className: 'layer-options' }, this.layerOptions())] : [row]
    })
    const { background } = doc
    panel.replaceChildren(
      el(
        'div',
        { className: 'title' },
        el('h2', {}, 'Layers'),
        el(
          'button',
          {
            type: 'button',
            className: 'labeled',
            onclick: () => {
              if (e.hasRoomForLayer()) e.edit((d) => d.addLayer('drawing'))
            },
          },
          icon('plus'),
          'New',
        ),
      ),
      el(
        'ul',
        { className: 'layers' },
        ...rows.flat(),
        el(
          'li',
          {},
          el(
            'button',
            { type: 'button', className: 'layer', onclick: () => this.openColor('background') },
            el('i', { className: 'swatch', style: `--color: ${background.color}` }),
            el('span', {}, 'Paper'),
          ),
          button(background.visible ? 'eye' : 'hidden', background.visible ? 'Hide paper (transparent background)' : 'Show paper', () =>
            e.edit((d) => (d.background = { ...background, visible: !background.visible })),
          ),
        ),
      ),
    )
  }

  private layerOptions(): HTMLElement {
    const { editor: e } = this
    const { doc } = e
    const c = doc.activeLayer
    const i = doc.activeIndex
    const opacity = el('input', { type: 'range', min: '0', max: '100', value: String(c.opacity * 100), 'aria-label': 'Layer opacity' })
    opacity.oninput = () => e.slide((d) => (d.activeLayer.opacity = Number(opacity.value) / 100))
    opacity.onchange = () => {
      e.endTweak()
      this.refresh()
    }
    const blendMode = el('select', { 'aria-label': 'Blend mode' }, ...BLEND_MODES.map(([value, name]) => el('option', { value }, name)))
    blendMode.value = c.blendMode
    blendMode.onchange = () => e.edit((d) => (d.activeLayer.blendMode = blendMode.value as BlendMode))
    return el(
      'div',
      {},
      el('div', { className: 'inline' }, opacity, blendMode),
      el(
        'div',
        { className: 'row' },
        button('up', 'Move layer up', () => e.edit((d) => d.moveLayer(1)), { disabled: i === doc.layers.length - 1 }),
        button('down', 'Move layer down', () => e.edit((d) => d.moveLayer(-1)), { disabled: i === 0 }),
        button('merge', 'Merge down', () => e.edit((d) => d.mergeDown(), 2), { disabled: i === 0 }),
        button('duplicate', 'Duplicate layer', () => {
          if (e.hasRoomForLayer()) e.edit((d) => d.duplicateLayer())
        }),
        c.kind === 'drawing' &&
          button('lock', 'Lock transparency', () => e.edit((d) => (d.activeLayer.alphaLocked = !c.alphaLocked)), {
            'aria-pressed': c.alphaLocked,
          }),
        button('eraser', 'Clear layer', () => e.edit((d) => d.clearLayer(), 1)),
        button('trash', 'Delete layer', () => e.edit((d) => d.deleteLayer(), 1)),
      ),
    )
  }

  // -------------------------------------------------------------- menu

  private paint_menu(panel: HTMLElement): void {
    const { editor: e } = this
    const option = (iconName: string, text: string, f: () => void) =>
      el(
        'button',
        {
          type: 'button',
          className: 'option',
          onclick: () => {
            this.closePanel()
            f()
          },
        },
        icon(iconName),
        text,
      )
    const stylus = el('input', { type: 'checkbox', checked: e.stylusOnly() })
    stylus.onchange = () => {
      e.settings.stylusOnly = stylus.checked
      e.settingsChanged()
    }
    const installed = matchMedia('(display-mode: standalone)').matches
    const gestures = [
      ['Two fingers', 'move, zoom and rotate the canvas'],
      ['Two-finger tap', 'undo'],
      ['Three-finger tap', 'redo'],
      ['Touch and hold', 'pick a color from the drawing'],
    ]
    panel.replaceChildren(
      option('share', 'Share or save image', () => this.actions.share()),
      option('image', 'Import image', () => $('#file').click()),
      option('plus', 'New drawing', () => this.actions.newDrawing()),
      option('edit', 'Rename', () => this.actions.rename()),
      el('label', { className: 'option' }, icon('brush'), 'Draw with stylus only', stylus),
      el('dl', {}, ...gestures.flatMap(([gesture, effect]) => [el('dt', {}, gesture), el('dd', {}, effect)])),
      !installed && el('p', { className: 'note' }, 'To install Boceto as an app and use it offline, choose “Add to Home Screen” in the browser menu.') || '',
    )
  }
}

/** A sample stroke made with the real brush. */
function brushPreview(p: Brush, color: string): HTMLCanvasElement {
  const c = el('canvas', { width: 300, height: 100 })
  const ctx = c.getContext('2d')!
  const size = clamp(p.size, 7, p.tip === 'stamp' && p.hardness === 0 ? 60 : 34)
  const t = new Tracer({ size, minSize: p.minSize, spacing: p.spacing, smoothing: 0, scale: 0.33 })
  const dabs = []
  for (let i = 0; i <= 40; i++) {
    const k = i / 40
    dabs.push(...t.add({ x: 36 + k * 228, y: 50 - Math.sin(k * Math.PI * 2) * 22, t: i * 12, pressure: 0.15 + Math.sin(k * Math.PI) * 0.85 }))
  }
  dabs.push(...t.finish())
  const [r, g, b] = color.match(/\d+/g)!.map(Number)
  const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`
  const stamp = createStamp(p, hex)
  ctx.save()
  for (const dab of dabs) paintDab(ctx, p, stamp, hex, size, dab)
  ctx.restore()
  if (p.grain) applyGrain(ctx, { x: 0, y: 0, w: 300, h: 100 }, p.grain)
  c.style.opacity = String(p.opacity)
  return c
}
