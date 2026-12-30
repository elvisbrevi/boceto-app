# Boceto

A sketchbook for your phone, with real brushes, layers and a few simple editable
shapes. It is a PWA: install it from the browser and it works offline.

**Try it: [boceto.elvisbrevi.cl](https://boceto.elvisbrevi.cl)**

<img src="docs/screenshot.png" width="320" alt="Boceto on a phone: a mountain landscape made with several brushes, labeled with an arrow and handwritten text" />

*Boceto* is Spanish for *sketch*.

## Features

- **Brushes:** pencil, ink, fineliner, marker, paintbrush, airbrush, charcoal and
  smudge, plus a hard and a soft eraser. Each one remembers its size and opacity.
  A stylus uses its pressure; a finger gets it from the speed of the stroke. The
  stabilizer is in the brush panel.
- **Layers:** opacity, blend modes, merge, duplicate, reorder and lock
  transparency. Hide the paper to export with a transparent background.
- **Shapes:** rectangle, ellipse, diamond, line, arrow, text and image, clean or
  hand-drawn. You can move, rotate and restyle them later.
- **Tiles:** a grid to paint squares with 16 built-in pixel art tiles, or with your
  own: turn any square of the drawing into a tile, or bring in image files. You
  choose the size of the grid, and it can stay visible while you use the brushes.
- **Also:** lasso to move, rotate or copy part of a drawing, flood fill with
  tolerance, symmetry, and a gallery.

| Gesture | Action |
| --- | --- |
| One finger | Draw |
| Two fingers | Move, zoom and rotate the canvas |
| Tap with two / three fingers | Undo / redo |
| Touch and hold | Pick a color from the drawing |
| Tap the brush or eraser again | Choose another one |

The first time you use a stylus, fingers switch to only moving the canvas. You
can change this in the ⋮ menu.

## Your drawings stay on your device

Drawings are saved automatically in the browser (IndexedDB) and are never
uploaded. There is no account and no backup, so **clearing the browser's data
deletes them**. Export the ones you care about as PNG.

Opening the same drawing in two tabs is not supported: the last one to save wins.

## Development

```sh
npm install
npm run dev      # served with --host, so you can open it from a phone
npm run check    # types, unit tests and build
npm run e2e      # touch gestures in Chromium, basics in WebKit
npm run deploy   # publish the Worker (static assets only)
```

`npm run e2e` needs the browsers once: `npx playwright install chromium webkit`.
To deploy your own copy, change `name` and `routes` in `wrangler.jsonc`.

## How it works

TypeScript and Canvas 2D, with no framework.

- `gestures.ts` decides whether fingers draw or move the view, and `editor.ts`
  turns that into an action of the current tool.
- `stroke.ts` converts input points into evenly spaced dabs along a smooth curve.
  `painter.ts` collects them separately and blends them into a copy of the layer,
  recomposing only the area they touched.
- `drawing.ts` holds the layers, the flattened image and the history, which stores
  cropped patches instead of whole canvases. Its memory limits exist because of
  Safari on iOS.
- `shapes.ts` has the shapes, `grid.ts` and `tiles.ts` the grid and its tiles,
  `storage.ts` IndexedDB, and `ui.ts` the panels. Tiles are painted as pixels on a
  drawing layer, so every other tool works on them.

## License

[MIT](LICENSE). The handwritten font is
[Patrick Hand](https://fonts.google.com/specimen/Patrick+Hand), under the SIL Open
Font License.
