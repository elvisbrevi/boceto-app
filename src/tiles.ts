import { newCanvas, newId, ctx2d, toBlob } from './drawing'
import { MAX_CELL } from './grid'
import { deleteTile, listTiles, saveTile } from './storage'
import { INKS, TILE_ART } from './tile-art'
import type { Rect } from './view'

export interface SavedTile {
  id: string
  name: string
  created: number
  image: Blob
}

export interface Tile {
  id: string
  name: string
  canvas: HTMLCanvasElement
  /** Made by the user, so it can be deleted. */
  own: boolean
}

export const ERASE = 'erase'
/** A small image is taken for pixel art and enlarged without blurring. */
export const isPixelArt = (tile: HTMLCanvasElement) => tile.width <= 48

export function builtInTiles(): Tile[] {
  return TILE_ART.map(([name, art]) => {
    const canvas = newCanvas(16, 16)
    const ctx = ctx2d(canvas)
    art.trim().split(/\s+/).forEach((row, y) =>
      [...row].forEach((ink, x) => {
        if (ink === '.') return
        ctx.fillStyle = INKS[ink]
        ctx.fillRect(x, y, 1, 1)
      }),
    )
    return { id: name.toLowerCase(), name, canvas, own: false }
  })
}

/** One by one, so a damaged tile does not take the others with it. */
export async function ownTiles(): Promise<PromiseSettledResult<Tile>[]> {
  return Promise.allSettled((await listTiles()).map(async ({ id, name, image }) => ({ id, name, canvas: await square(image), own: true })))
}

export async function addTile(name: string, canvas: HTMLCanvasElement): Promise<Tile> {
  const id = newId()
  await saveTile({ id, name, created: Date.now(), image: await toBlob(canvas) })
  return { id, name, canvas, own: true }
}

export const removeTile = deleteTile

/** The whole image centered in a square, scaled down if it is larger than a tile can be. */
export async function square(image: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(image)
  const longest = Math.max(bitmap.width, bitmap.height)
  const side = Math.min(longest, MAX_CELL)
  const [w, h] = [(bitmap.width * side) / longest, (bitmap.height * side) / longest]
  const canvas = newCanvas(side, side)
  const ctx = ctx2d(canvas)
  ctx.imageSmoothingQuality = 'high'
  // Half a pixel off would blur pixel art.
  ctx.drawImage(bitmap, Math.floor((side - w) / 2), Math.floor((side - h) / 2), w, h)
  bitmap.close()
  return canvas
}

export function stampTile(ctx: CanvasRenderingContext2D, tile: HTMLCanvasElement, z: Rect, flipped: boolean): void {
  ctx.save()
  ctx.imageSmoothingEnabled = tile.width > z.w || !isPixelArt(tile)
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(z.x + (flipped ? z.w : 0), z.y)
  if (flipped) ctx.scale(-1, 1)
  ctx.drawImage(tile, 0, 0, z.w, z.h)
  ctx.restore()
}
