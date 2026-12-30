// End to end over dist/ on an emulated phone: `npm run e2e` (leaves screenshots in e2e/screenshots).
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium, devices, webkit } from 'playwright'
import { preview } from 'vite'

const server = await preview({ preview: { port: 4795, strictPort: true }, logLevel: 'error' })
const URL = 'http://localhost:4795/'
const screenshots = new globalThis.URL('./screenshots/', import.meta.url).pathname
mkdirSync(screenshots, { recursive: true })

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))

async function openPage(context) {
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.goto(URL)
  await page.waitForFunction(() => window.__boceto?.doc)
  return { page, errors }
}

/** #rrggbbaa color of the flattened drawing at a point on the screen (CSS px). */
const color = (page, x, y) =>
  page.evaluate(
    ([x, y]) => {
      const e = window.__boceto
      const p = e.toDoc({ x, y })
      const d = e.doc.composite.getContext('2d').getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data
      return [...d].map((n) => n.toString(16).padStart(2, '0')).join('')
    },
    [x, y],
  )
const state = (page) =>
  page.evaluate(() => {
    const { doc } = window.__boceto
    return { layers: doc.layers.map((c) => [c.kind, c.shapes.map((o) => o.kind)]), active: doc.activeIndex, view: window.__boceto.view() }
  })
/** Leaves the app as a phone does: it is told that it is hidden and keeps running for a moment (a generous one, for slow machines). */
const leave = async (page) => {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { get: () => true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await sleep(3000)
}
const WHITE = 'ffffffff'
/** Compares colors, allowing for compositing round-off. */
const sameColor = (a, b, message) => {
  const channels = (c) => c.match(/../g).map((h) => parseInt(h, 16))
  const [x, y] = [channels(a), channels(b)]
  assert.ok(x.every((n, i) => Math.abs(n - y[i]) <= 2), `${message}: ${a} ≠ ${b}`)
}

async function chromiumTouch() {
  const browser = await chromium.launch()
  const context = await browser.newContext({ ...devices['Pixel 7'] })
  const { page, errors } = await openPage(context)
  const cdp = await context.newCDPSession(page)
  const touch = (type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
  const drag = async (...route) => {
    await touch('touchStart', route[0])
    for (let i = 1; i < route.length; i++) {
      const [a, b] = [route[i - 1], route[i]]
      for (let k = 1; k <= 8; k++) {
        await touch('touchMove', [a[0] + ((b[0] - a[0]) * k) / 8, a[1] + ((b[1] - a[1]) * k) / 8])
        await sleep(6)
      }
    }
    await touch('touchEnd')
    await sleep(60)
  }
  const tap = async (x, y) => {
    await touch('touchStart', [x, y])
    await touch('touchEnd')
    await sleep(60)
  }
  const button = (name) => page.getByRole('button', { name: name, exact: true })
  const shot = (name) => page.screenshot({ path: `${screenshots}${name}.png` })

  // One-finger stroke.
  await button('Brush').tap()
  await shot('brushes')
  await button('Ink').tap()
  assert.equal(await color(page, 200, 200), WHITE)
  await drag([100, 200], [200, 200], [300, 200])
  sameColor(await color(page, 200, 200), '1c1d1fff', 'the stroke goes where the finger went')
  assert.equal(await color(page, 200, 215), WHITE, 'and only there')

  // A two-finger tap undoes; three fingers redo.
  await touch('touchStart', [150, 400])
  await touch('touchStart', [150, 400], [250, 400])
  await touch('touchEnd')
  await sleep(80)
  assert.equal(await color(page, 200, 200), WHITE, 'two fingers undo')
  await touch('touchStart', [120, 400], [200, 400], [280, 400])
  await touch('touchEnd')
  await sleep(80)
  sameColor(await color(page, 200, 200), '1c1d1fff', 'three fingers redo')

  // Pinching zooms in without painting.
  const before = await state(page)
  await touch('touchStart', [150, 400])
  await touch('touchStart', [150, 400], [250, 400])
  for (let k = 1; k <= 10; k++) {
    await touch('touchMove', [150 - k * 5, 400], [250 + k * 5, 400])
    await sleep(6)
  }
  await touch('touchEnd')
  await sleep(80)
  const after = await state(page)
  assert.ok(after.view.scale > before.view.scale * 1.4, 'pinching zooms in')
  assert.equal(await color(page, 150, 400), WHITE, 'pinching does not paint')
  await button('Fit to screen').tap()
  await sleep(80)

  // Long press picks the color underneath.
  await button('Color').tap()
  await button('Color #d1393f').tap()
  await shot('color')
  await tap(200, 100) // closes the panel without painting
  assert.equal(await color(page, 200, 100), WHITE)
  await touch('touchStart', [200, 200])
  await sleep(600)
  await shot('eyedropper')
  await touch('touchEnd')
  await sleep(60)
  assert.equal(await page.evaluate(() => window.__boceto.settings.color), '#1c1d1f', 'the eyedropper picks the color')

  // Closed shape and fill: it does not leak.
  await button('Shapes').tap()
  await button('Rectangle').tap()
  await drag([100, 280], [300, 420])
  await shot('shapes')
  assert.deepEqual((await state(page)).layers, [['drawing', []], ['shapes', ['rect']]])
  await shot('shapes')
  await button('Fill').last().tap() // the tool, not the shape’s fill
  await button('Color').tap()
  await button('Color #f9d15c').tap()
  await tap(200, 100)
  await tap(200, 350)
  sameColor(await color(page, 200, 350), 'f9d15cff', 'fills the inside')
  assert.equal(await color(page, 60, 350), WHITE, 'does not leak')
  assert.equal((await state(page)).layers.length, 3, 'paint goes above the shapes')

  // Move a shape with a finger and undo.
  const shapeAt = () => page.evaluate(() => window.__boceto.doc.layers[1].shapes[0].x)
  await button('Shapes').tap()
  await button('Select and move').tap()
  const x0 = await shapeAt()
  await drag([100, 350], [160, 380])
  assert.ok((await shapeAt()) > x0 + 50, 'the shape moves')
  await button('Undo').tap()
  assert.equal(await shapeAt(), x0)

  // Text.
  await button('Text').tap()
  await tap(120, 500)
  await page.getByRole('textbox', { name: 'Enter text' }).fill('Happy New Year!')
  await button('Done').tap()
  await sleep(100)
  assert.deepEqual((await state(page)).layers[1], ['shapes', ['rect', 'text']])
  await shot('text')

  // Lasso: moves only what it encloses.
  await button('Layers').tap()
  await shot('layers')
  await button('Drawing 1').tap()
  await button('Lasso').tap()
  await drag([90, 180], [310, 180], [310, 225], [90, 225], [90, 182])
  await drag([200, 200], [200, 150])
  await shot('lasso')
  await button('Done').tap()
  await sleep(80)
  assert.equal(await color(page, 200, 200), WHITE, 'the lasso lifts the stroke')
  sameColor(await color(page, 200, 150), '1c1d1fff', 'and drops it in its new place')

  // A late second finger (a graze) does not cut the stroke short.
  await button('Brush').tap()
  await touch('touchStart', [60, 560])
  for (let x = 65; x <= 200; x += 5) {
    await touch('touchMove', [x, 560])
    await sleep(14)
  }
  await touch('touchStart', [200, 560], [330, 600])
  await touch('touchMove', [260, 560], [330, 600])
  await touch('touchEnd')
  await sleep(80)
  assert.notEqual(await color(page, 150, 560), WHITE, 'the graze does not erase the stroke')

  // It saves itself and comes back identical on reload, offline too.
  await leave(page)
  const previous = await page.evaluate(() => window.__boceto.doc.composite.toDataURL())
  await page.evaluate(() => navigator.serviceWorker.ready)
  await sleep(500)
  await context.setOffline(true)
  await page.reload()
  await page.waitForFunction(() => window.__boceto?.doc?.layers.length > 1)
  const difference = await page.evaluate(async (previous) => {
    const read = async (url) => {
      const m = await createImageBitmap(await (await fetch(url)).blob())
      const c = new OffscreenCanvas(m.width, m.height).getContext('2d')
      c.drawImage(m, 0, 0)
      return c.getImageData(0, 0, m.width, m.height).data
    }
    const [a, b] = await Promise.all([read(previous), read(window.__boceto.doc.composite.toDataURL())])
    return a.reduce((max, v, i) => Math.max(max, Math.abs(v - b[i])), 0)
  }, previous)
  assert.ok(difference <= 3, `the reopened drawing differs by ${difference}`)
  await context.setOffline(false)

  // Gallery: create another, go back, and delete.
  await button('My drawings').tap()
  await sleep(300)
  await shot('gallery')
  await button('New drawing').tap()
  await shot('new-drawing')
  await page.getByRole('button', { name: /Square/ }).tap()
  await sleep(300)
  assert.equal(await page.evaluate(() => window.__boceto.doc.width), 2048)
  assert.equal((await state(page)).layers.length, 1)
  await button('My drawings').tap()
  await page.getByRole('button', { name: /^Open/ }).first().tap()
  await page.waitForFunction(() => window.__boceto.doc.layers.length > 1)
  await button('My drawings').tap()
  await page.getByRole('button', { name: /^Options for/ }).first().tap()
  await button('Delete').tap()
  await button('Delete').tap()
  await sleep(300)
  assert.equal(await page.getByRole('button', { name: /^Open/ }).count(), 0)

  await button('Back to drawing').tap()

  // Symmetry: the reflection shows up on the other side.
  const width = await page.evaluate(() => innerWidth)
  await button('Symmetry').tap()
  await drag([60, 200], [140, 260])
  await button('Symmetry').tap()
  assert.notEqual(await color(page, 100, 230), WHITE)
  assert.notEqual(await color(page, width - 100, 230), WHITE, 'symmetry mirrors the stroke')

  // Merging layers does not change what you see, and can be undone.
  const view = () => page.evaluate(() => window.__boceto.doc.composite.toDataURL())
  await button('Shapes').tap()
  await button('Ellipse').tap()
  await drag([100, 300], [300, 450])
  const beforeMerge = await view()
  await button('Layers').tap()
  await button('Merge down').tap()
  await sleep(80)
  assert.deepEqual((await state(page)).layers, [['drawing', []]])
  assert.equal(await view(), beforeMerge, 'merging does not change the drawing')
  await button('Undo').tap()
  assert.deepEqual((await state(page)).layers, [['drawing', []], ['shapes', ['ellipse']]])
  await tap(200, 100)

  // Importing an image adds it as a shape, at a manageable size, and it survives a reload.
  await page.locator('#file').setInputFiles(new globalThis.URL('../public/icon-512.png', import.meta.url).pathname)
  await page.waitForFunction(() => window.__boceto.doc.layers[1].shapes.length === 2)
  await leave(page)
  await page.reload()
  await page.waitForFunction(() => window.__boceto?.doc?.layers[1]?.shapes[1]?.image instanceof Blob)
  await shot('image')

  // Share: there is no share sheet here, so it downloads a PNG the size of the drawing.
  const download = page.waitForEvent('download')
  await button('More options').tap()
  await shot('menu')
  await button('Share or save image').tap()
  const png = readFileSync(await (await download).path())
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], await page.evaluate(() => [window.__boceto.doc.width, window.__boceto.doc.height]))

  // Stylus: pressure drives thickness and fingers switch to moving the canvas. The brush is already selected after the reload.
  const stylus = async (y, force) => {
    const mouse = (type, x) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, force, pointerType: 'pen' })
    await mouse('mousePressed', 60)
    for (let x = 65; x <= 200; x += 5) await mouse('mouseMoved', x)
    await mouse('mouseReleased', 200)
    await sleep(80)
  }
  await page.evaluate(() => window.__boceto.selectLayer(window.__boceto.doc.layers[0].id))
  const thicknessAt = (y) =>
    page.evaluate((y) => {
      const e = window.__boceto
      const p = e.toDoc({ x: 130, y })
      const d = e.doc.layers[0].canvas.getContext('2d').getImageData(Math.round(p.x), Math.round(p.y) - 40, 1, 80).data
      return d.filter((v, i) => i % 4 === 3 && v > 100).length
    }, y)
  await stylus(560, 0.15)
  await stylus(600, 1)
  const [light, hard] = [await thicknessAt(560), await thicknessAt(600)]
  assert.ok(light > 0 && hard > light * 2, `pressing harder thickens the stroke: ${light} → ${hard}`)
  const v0 = (await state(page)).view
  await drag([200, 400], [260, 440])
  const v1 = (await state(page)).view
  assert.ok(v1.x - v0.x > 30, 'with a stylus, the finger moves the canvas')

  assert.deepEqual(errors, [])
  await browser.close()
}

/** WebKit cannot simulate several fingers: this checks that it paints, saves and reopens. */
async function webkitBasics() {
  const browser = await webkit.launch()
  const context = await browser.newContext({ ...devices['iPhone 15'] })
  const { page, errors } = await openPage(context)
  await page.mouse.move(100, 200)
  await page.mouse.down()
  await page.mouse.move(300, 300, { steps: 20 })
  await page.mouse.up()
  await sleep(100)
  assert.notEqual(await color(page, 200, 250), WHITE, 'paints in WebKit')
  await page.screenshot({ path: `${screenshots}iphone.png` })
  await leave(page)
  await page.reload()
  await page.waitForFunction(() => window.__boceto?.doc)
  await sleep(300)
  assert.notEqual(await color(page, 200, 250), WHITE, 'reopens in WebKit')
  assert.deepEqual(errors, [])
  await browser.close()
}

/** The grid: painting, erasing and making tiles, which outlive the page and the drawing. */
async function tiles(engine, device) {
  const browser = await engine.launch()
  const context = await browser.newContext({ ...devices[device] })
  const { page, errors } = await openPage(context)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const strip = page.getByRole('group', { name: 'Tiles' })
  /** Screen position of the middle of a square. */
  const square = (x, y) =>
    page.evaluate(
      ([x, y]) => {
        const e = window.__boceto
        const { cell } = e.doc
        const v = e.view()
        return [v.x + (x + 0.5) * cell * v.scale, v.y + (y + 0.5) * cell * v.scale]
      },
      [x, y],
    )
  const drag = async (from, to, steps) => {
    await page.mouse.move(...(await square(...from)))
    await page.mouse.down()
    await page.mouse.move(...(await square(...to)), { steps })
    await page.mouse.up()
    await sleep(60)
  }
  /** Which squares of a row have something painted on the active layer. */
  const row = (y) =>
    page.evaluate((y) => {
      const { cell, width, activeLayer } = window.__boceto.doc
      const ctx = activeLayer.canvas.getContext('2d')
      return Array.from({ length: Math.ceil(width / cell) }, (_, x) => (ctx.getImageData(x * cell, y * cell, cell, cell).data.some((v) => v) ? '#' : '.')).join('')
    }, y)

  await button('Tiles').click()
  await strip.getByRole('button', { name: 'Brick' }).click()
  await drag([1, 2], [6, 2], 1)
  assert.match(await row(2), /^\.######\.+$/, 'a fast drag leaves no gaps')
  assert.match(await row(1) + (await row(3)), /^\.+$/, 'and stays in its row')
  const brick = await color(page, ...(await square(3, 2)))
  await drag([3, 2], [3, 2], 1)
  assert.equal(await color(page, ...(await square(3, 2))), brick)

  await button('Erase square').click()
  await drag([2, 2], [3, 2], 1)
  assert.match(await row(2), /^\.#\.\.###\.+$/, 'erases whole squares')
  await button('Undo').click()
  assert.match(await row(2), /^\.######\.+$/)

  await button('Symmetry').click()
  await strip.getByRole('button', { name: 'Coin' }).click()
  await drag([0, 5], [0, 5], 1)
  await button('Symmetry').click()
  assert.equal((await row(5)).replaceAll('.', '').length, 2, 'symmetry paints the mirrored square too')

  // A new tile from what is drawn in a square; an empty one is not taken.
  await button('New tile').click()
  await button('From a square of the drawing').click()
  await drag([4, 7], [4, 7], 1)
  assert.equal(await page.locator('#toast').textContent(), 'There is nothing drawn in that square')
  await drag([0, 5], [0, 5], 1)
  await page.getByRole('textbox', { name: 'Tile name' }).fill('My coin')
  await button('Done').click()
  await strip.getByRole('button', { name: 'My coin' }).waitFor()
  await drag([4, 7], [4, 7], 1)
  assert.match(await row(7), /^\.{4}#\.+$/, 'the new tile is ready to paint')
  const same = await page.evaluate(() => {
    const { cell, activeLayer } = window.__boceto.doc
    const read = (x, y) => activeLayer.canvas.getContext('2d').getImageData(x * cell, y * cell, cell, cell).data
    const [a, b] = [read(0, 5), read(4, 7)]
    return a.every((v, i) => Math.abs(v - b[i]) <= 2)
  })
  assert.ok(same, 'and looks like the original')
  // Choosing a tile leaves the picking mode, and an empty name keeps the suggested one.
  await button('New tile').click()
  await button('From a square of the drawing').click()
  await strip.getByRole('button', { name: 'Brick' }).click()
  await drag([4, 9], [4, 9], 1)
  assert.match(await row(9), /^\.{4}#\.+$/, 'paints instead of picking')
  await button('New tile').click()
  await button('From a square of the drawing').click()
  await drag([4, 9], [4, 9], 1)
  await page.getByRole('textbox', { name: 'Tile name' }).fill('')
  await button('Done').click()
  await strip.getByRole('button', { name: 'Tile 2' }).waitFor()
  await button('Delete tile').click()
  await button('Delete').click()

  // Images: pixel art is kept exact, and importing does not override a tile chosen meanwhile.
  const sprite = await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 16
    c.height = 23
    const ctx = c.getContext('2d')
    for (let i = 0; i < 16 * 23; i++) {
      ctx.fillStyle = (i + Math.floor(i / 16)) % 2 ? '#f00' : '#00f'
      ctx.fillRect(i % 16, Math.floor(i / 16), 1, 1)
    }
    const file = new File([await new Promise((ok) => c.toBlob(ok))], 'sprite.png', { type: 'image/png' })
    const e = window.__boceto
    const importing = e.importTiles([file])
    e.selectTile('erase')
    await importing
    const tile = e.tiles.at(-1)
    const { data } = tile.canvas.getContext('2d').getImageData(0, 0, 23, 23)
    const inks = new Set()
    for (let i = 0; i < data.length; i += 4) inks.add(data.slice(i, i + 4).join())
    await e.deleteTile(tile)
    return { inks: [...inks].sort(), selected: e.settings.tile }
  })
  assert.deepEqual(sprite, { inks: ['0,0,0,0', '0,0,255,255', '255,0,0,255'], selected: 'erase' })
  await page.locator('#tile-files').setInputFiles(new globalThis.URL('../public/icon-192.png', import.meta.url).pathname)
  await strip.getByRole('button', { name: 'icon-192' }).waitFor()

  // The grid size belongs to the drawing; changing it leaves what is painted alone.
  const before = await row(2)
  await page.locator('#slider-size').fill('250')
  assert.equal(await page.evaluate(() => window.__boceto.doc.cell), 64)
  await leave(page)
  await page.reload()
  await page.waitForFunction(() => window.__boceto?.tiles.filter((t) => t.own).length === 2)
  assert.deepEqual(await page.evaluate(() => [window.__boceto.doc.cell, window.__boceto.tile.name]), [64, 'icon-192'], 'grid and tiles come back')
  await button('Tiles').click()
  await page.screenshot({ path: `${screenshots}tiles-${engine.name()}.png` })
  assert.ok(before.includes('#') && (await page.evaluate(() => window.__boceto.doc.layers[0].canvas.getContext('2d').getImageData(0, 0, 900, 900).data.some((v) => v))))

  await button('Delete tile').click()
  await button('Delete').click()
  await strip.getByRole('button', { name: 'icon-192' }).waitFor({ state: 'detached' })
  await page.reload()
  await page.waitForFunction(() => window.__boceto?.tiles.some((t) => t.own))
  assert.deepEqual(await page.evaluate(() => window.__boceto.tiles.filter((t) => t.own).map((t) => t.name)), ['My coin'])
  assert.deepEqual(errors, [])
  await browser.close()
}

/** Startup and saving must survive blocked site data and a missing encoder, and nothing may be drawn before the last drawing is open. */
async function startup() {
  const browser = await chromium.launch()
  const blocked = await browser.newContext({ ...devices['Pixel 7'] })
  await blocked.addInitScript(() => Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('blocked', 'SecurityError') } }))
  await blocked.route('**/encoder*', (route) => route.abort())
  const { page, errors } = await openPage(blocked)
  await page.mouse.move(100, 200)
  await page.mouse.down()
  await page.mouse.move(300, 300, { steps: 20 })
  await page.mouse.up()
  await sleep(3000)
  assert.notEqual(await color(page, 200, 250), WHITE, 'draws without localStorage')
  assert.equal(await page.evaluate(() => window.__boceto.doc.canUndo), true)
  await page.getByRole('button', { name: 'My drawings', exact: true }).tap()
  await sleep(300)
  assert.equal(await page.getByRole('button', { name: /^Open/ }).count(), 1, 'and still saves')
  assert.deepEqual(errors.filter((e) => !e.includes('ERR_FAILED')), [])

  const slow = await browser.newContext({ ...devices['Pixel 7'] })
  const { page: first } = await openPage(slow)
  await first.mouse.move(100, 200)
  await first.mouse.down()
  await first.mouse.move(300, 300, { steps: 20 })
  await first.mouse.up()
  await leave(first)
  await first.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window)
    window.createImageBitmap = async (...a) => {
      await new Promise((ok) => setTimeout(ok, 1500))
      return decode(...a)
    }
  })
  await first.reload()
  assert.equal(await first.evaluate(() => document.body.inert), true, 'locked while the last drawing opens')
  await first.waitForFunction(() => window.__boceto?.doc)
  assert.equal(await first.evaluate(() => document.body.inert), false, 'then unlocked')
  assert.notEqual(await color(first, 200, 250), WHITE, 'with the last drawing')
  await browser.close()
}

try {
  await chromiumTouch()
  console.log('chromium: ok')
  await webkitBasics()
  console.log('webkit: ok')
  await tiles(chromium, 'Pixel 7')
  await tiles(webkit, 'iPhone 15')
  console.log('tiles: ok')
  await startup()
  console.log('startup: ok')
} finally {
  await server.close()
}
