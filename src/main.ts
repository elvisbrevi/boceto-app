import '@fontsource/patrick-hand/400.css'
import './styles.css'
import { deleteDrawing, saveDrawing, saveEntry, readDrawing, readEntry, listEntries } from './storage'
import { Drawing, newId, type Entry } from './drawing'
import { $, button, confirm, dialog, el, icon, askText } from './dom'
import { Editor } from './editor'
import { HAND_FONT } from './shapes'
import { listenToGestures } from './gestures'
import { Ui } from './ui'

const LAST = 'boceto.last'
const MAX_PIXELS = 5e6

let name = ''
let dirty = false
let timer = 0
let queue: Promise<void> = Promise.resolve()

const ui = new Ui({
  gallery: () => void openGallery(),
  newDrawing: () => void newDrawing(),
  rename: () => void renameCurrent(),
  share: () => void share(),
})
const editor = new Editor($<HTMLCanvasElement>('#screen'), ui)
ui.mount(editor)
listenToGestures($('#screen'), editor)

// ---------------------------------------------------------------- saving

function scheduleSave(): void {
  dirty = true
  clearTimeout(timer)
  timer = window.setTimeout(() => void saveNow(), 1200)
}

/** Without localStorage (blocked site data) the app just starts on a blank drawing. */
function rememberLast(id: string): void {
  try {
    localStorage.setItem(LAST, id)
  } catch {}
}

function lastOpened(): string | null {
  try {
    return localStorage.getItem(LAST)
  } catch {
    return null
  }
}

/**
 * Saves pending changes; saves run one at a time.
 * shortcut: the same drawing open in two tabs overwrites itself (last one wins);
 * add navigator.locks per drawing if people start using it that way.
 */
function saveNow(): Promise<void> {
  clearTimeout(timer)
  queue = queue.then(async () => {
    if (!dirty) return
    dirty = false
    try {
      const { drawing, thumbnail } = await editor.doc.serialize()
      await saveDrawing({ id: drawing.id, name, modified: Date.now(), thumbnail }, drawing)
      rememberLast(drawing.id)
    } catch (e) {
      dirty = true
      ui.notify(`Couldn’t save the drawing: ${message(e)}`)
    }
  })
  return queue
}

const message = (e: unknown) =>
  e instanceof DOMException && e.name === 'QuotaExceededError' ? 'no space left on this device' : e instanceof Error ? e.message : String(e)

document.addEventListener('visibilitychange', () => {
  if (document.hidden) void saveNow()
})
addEventListener('pagehide', () => void saveNow())

// ---------------------------------------------------------------- open and create

/** Switches drawings only if the current one is safely saved. */
async function switchTo(doc: Drawing, title: string): Promise<boolean> {
  if (editor.doc) {
    editor.dropSelection()
    await saveNow()
    if (dirty) {
      doc.release()
      return false
    }
  }
  name = title
  doc.onModified = scheduleSave
  editor.setDrawing(doc)
  closeGallery()
  return true
}

async function openDrawing(id: string): Promise<boolean> {
  try {
    const [drawing, entry] = await Promise.all([readDrawing(id), readEntry(id)])
    if (!drawing || !entry) return false
    if (!(await switchTo(await Drawing.open(drawing), entry.name))) return false
    rememberLast(id)
    return true
  } catch (e) {
    ui.notify(`Couldn’t open the drawing: ${message(e)}`)
    return false
  }
}

function screenSize(): [number, number] {
  const { w, h } = ui.freeArea()
  const f = Math.min(devicePixelRatio, Math.sqrt(MAX_PIXELS / (w * h)))
  return [Math.round(w * f), Math.round(h * f)]
}

const newName = () => `Drawing, ${new Date().toLocaleDateString('en', { day: 'numeric', month: 'long' })}`

async function newDrawing(): Promise<void> {
  const presets: [string, [number, number]][] = [
    ['My screen', screenSize()],
    ['Square', [2048, 2048]],
    ['Portrait (A4)', [1754, 2480]],
    ['Landscape', [2560, 1440]],
  ]
  const dimensions = await dialog<[number, number]>((close) => [
    el('h2', {}, 'New drawing'),
    ...presets.map(([title, [w, h]]) => {
      const f = 30 / Math.max(w, h)
      return el(
        'button',
        { type: 'button', className: 'option', onclick: () => close([w, h]) },
        el('i', { className: 'sheet' }, el('b', { style: `width: ${w * f}px; height: ${h * f}px` })),
        title,
        el('small', {}, `${w} × ${h}`),
      )
    }),
  ])
  if (dimensions) await switchTo(Drawing.blank(...dimensions), newName())
}

async function renameCurrent(): Promise<void> {
  const n = await askText('Drawing name', name)
  if (!n) return
  name = n
  scheduleSave()
}

// ---------------------------------------------------------------- share

async function share(): Promise<void> {
  editor.dropSelection()
  try {
    const file = new File([await editor.doc.exportPng()], `${name.replace(/[\\/:*?"<>|]/g, '-')}.png`, { type: 'image/png' })
    // On mobile the share sheet can save it to Photos; on desktop it downloads.
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try {
        return await navigator.share({ files: [file] })
      } catch (e) {
        if ((e as DOMException).name === 'AbortError') return
      }
    }
    const url = URL.createObjectURL(file)
    el('a', { href: url, download: file.name }).click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) {
    ui.notify(`Couldn’t export: ${message(e)}`)
  }
}

// ---------------------------------------------------------------- gallery

let urls: string[] = []

async function openGallery(): Promise<void> {
  editor.dropSelection()
  ui.closePanel()
  await saveNow()
  await paintGallery()
  $('#gallery').hidden = false
}

function closeGallery(): void {
  $('#gallery').hidden = true
  $('#drawings').replaceChildren()
  urls.forEach((u) => URL.revokeObjectURL(u))
  urls = []
}

async function paintGallery(): Promise<void> {
  let entries: Entry[] = []
  try {
    entries = await listEntries()
  } catch (e) {
    ui.notify(`Couldn’t read the drawings: ${message(e)}`)
  }
  urls.forEach((u) => URL.revokeObjectURL(u))
  urls = entries.map((f) => URL.createObjectURL(f.thumbnail))
  $('#drawings').replaceChildren(
    el('li', {}, el('button', { type: 'button', className: 'new', onclick: () => void newDrawing() }, icon('plus'), 'New drawing')),
    ...entries.map((f, i) =>
      el(
        'li',
        {},
        el(
          'button',
          { type: 'button', className: 'open', 'aria-label': `Open ${f.name}`, onclick: () => (f.id === editor.doc.id ? closeGallery() : void openDrawing(f.id)) },
          el('img', { src: urls[i], alt: '' }),
        ),
        el('div', {}, el('span', {}, f.name), button('menu', `Options for ${f.name}`, () => void optionsFor(f))),
      ),
    ),
  )
}

async function optionsFor(f: Entry): Promise<void> {
  const choice = await dialog<'name' | 'copy' | 'erase'>((close) => [
    el('h2', {}, f.name),
    el('button', { type: 'button', className: 'option', onclick: () => close('name') }, icon('edit'), 'Rename'),
    el('button', { type: 'button', className: 'option', onclick: () => close('copy') }, icon('duplicate'), 'Duplicate'),
    el('button', { type: 'button', className: 'option', onclick: () => close('erase') }, icon('trash'), 'Delete'),
  ])
  try {
    if (choice === 'name') {
      const n = await askText('Drawing name', f.name)
      if (!n) return
      if (f.id === editor.doc.id) name = n
      await saveEntry({ ...f, name: n })
    } else if (choice === 'copy') {
      const drawing = await readDrawing(f.id)
      const id = newId()
      if (drawing) await saveDrawing({ ...f, id, name: `${f.name} (copy)`, modified: Date.now() }, { ...drawing, id })
    } else if (choice === 'erase') {
      if (!(await confirm('Delete this drawing?', `“${f.name}” will be deleted from this device and can’t be recovered.`, 'Delete'))) return
      await deleteDrawing(f.id)
      if (f.id === editor.doc.id) startBlank()
    } else return
  } catch (e) {
    ui.notify(`Couldn’t complete that: ${message(e)}`)
  }
  await paintGallery()
}

function startBlank(): void {
  dirty = false
  name = newName()
  const doc = Drawing.blank(...screenSize())
  doc.onModified = scheduleSave
  editor.setDrawing(doc)
}

$('#btn-close-gallery').onclick = closeGallery

// ---------------------------------------------------------------- startup

// Text shapes need the handwriting font before they are painted.
await document.fonts.load(`20px ${HAND_FONT}`).catch(() => {})
// Nothing can be touched until a drawing is open: opening the last one late would replace a newly started one.
const last = lastOpened()
if (!last || !(await openDrawing(last))) {
  startBlank()
  if (!last) ui.notify('Draw with one finger. Use two to move and zoom the canvas; a two-finger tap undoes.')
}
document.body.inert = false
void editor.loadTiles()
void navigator.storage?.persist?.()

Object.assign(window, { __boceto: editor })
