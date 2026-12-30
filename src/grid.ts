import type { Point, Rect } from './view'

/** The built-in tiles are 16 pixels wide: with multiples of it their pixels stay square. */
export const CELL_STEP = 16
export const MAX_CELL = 256
/** About the width of a fingertip. */
export const DEFAULT_CELL = CELL_STEP * Math.round(2 * Math.min(3, globalThis.devicePixelRatio ?? 1))

/** Column and row of the square that contains a point. */
export const cellAt = (p: Point, cell: number): Point => ({ x: Math.floor(p.x / cell), y: Math.floor(p.y / cell) })

export const cellRect = (c: Point, cell: number): Rect => ({ x: c.x * cell, y: c.y * cell, w: cell, h: cell })

/** Squares from `a` to `b`, both included, without gaps: a fast finger skips many between two samples. */
export function cellsBetween(a: Point, b: Point): Point[] {
  const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))
  return Array.from({ length: n + 1 }, (_, i) => ({
    x: a.x + Math.round(((b.x - a.x) * i) / (n || 1)),
    y: a.y + Math.round(((b.y - a.y) * i) / (n || 1)),
  }))
}

/** The square at the other side of a drawing that wide; the grid starts at the left edge, so it may be off by half a square. */
export const mirrorCell = (c: Point, cell: number, width: number): Point => ({ x: Math.floor(width / cell - c.x - 0.5), y: c.y })
