import { describe, expect, it } from 'vitest'
import { cellAt, cellsBetween, mirrorCell } from './grid'
import { INKS, TILE_ART } from './tile-art'

describe('grid', () => {
  it('finds the square of a point, also outside the drawing', () => {
    expect(cellAt({ x: 95.9, y: 96 }, 96)).toEqual({ x: 0, y: 1 })
    expect(cellAt({ x: -1, y: 0 }, 96)).toEqual({ x: -1, y: 0 })
  })

  it('joins two squares without gaps or repeats', () => {
    for (const b of [{ x: 7, y: 2 }, { x: -3, y: -9 }, { x: 0, y: 5 }]) {
      const cells = cellsBetween({ x: 0, y: 0 }, b)
      expect(cells[0]).toEqual({ x: 0, y: 0 })
      expect(cells.at(-1)).toEqual(b)
      for (let i = 1; i < cells.length; i++) {
        expect(Math.max(Math.abs(cells[i].x - cells[i - 1].x), Math.abs(cells[i].y - cells[i - 1].y))).toBe(1)
      }
    }
    expect(cellsBetween({ x: 4, y: 4 }, { x: 4, y: 4 })).toEqual([{ x: 4, y: 4 }])
  })

  it('mirrors each square onto one, and back', () => {
    for (const width of [960, 1082]) {
      for (let x = 0; x < 11; x++) expect(mirrorCell(mirrorCell({ x, y: 3 }, 96, width), 96, width)).toEqual({ x, y: 3 })
    }
    expect(mirrorCell({ x: 0, y: 0 }, 96, 960)).toEqual({ x: 9, y: 0 })
  })
})

it('every built-in tile is 16×16 and uses known inks', () => {
  for (const [name, art] of TILE_ART) {
    const rows = art.trim().split(/\s+/)
    expect(rows.map((r) => r.length), name).toEqual(Array(16).fill(16))
    expect([...rows.join('')].filter((ink) => ink !== '.' && !INKS[ink]), name).toEqual([])
  }
  expect(new Set(TILE_ART.map(([name]) => name)).size).toBe(TILE_ART.length)
})
