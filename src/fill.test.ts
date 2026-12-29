import { expect, it } from 'vitest'
import { floodFill } from './fill'

/** '#' is an opaque black line; anything else is white. */
function canvas(rows: string[]) {
  const data = new Uint8ClampedArray(rows.join('').length * 4)
  ;[...rows.join('')].forEach((c, i) => data.set(c === '#' ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4))
  return data
}

it('fills up to the line, tucks one pixel under it and does not leak', () => {
  const rows = ['.......', '.#####.', '.#...#.', '.#.#.#.', '.#...#.', '.#####.', '.......']
  const { mask, area } = floodFill(canvas(rows), 7, 7, 2, 2, 10)
  expect(area).toEqual({ x: 1, y: 1, w: 5, h: 5 })
  const drawing = rows.map((_, y) => [...mask.slice(y * 7, y * 7 + 7)].join(''))
  expect(drawing).toEqual(['0000000', '0022200', '0211120', '0212120', '0211120', '0022200', '0000000'])
})

it('tolerance decides whether a similar shade counts as the same', () => {
  const data = new Uint8ClampedArray([200, 200, 200, 255, 180, 200, 200, 255, 100, 200, 200, 255])
  expect([...floodFill(data, 3, 1, 0, 0, 30).mask]).toEqual([1, 1, 2])
  expect([...floodFill(data, 3, 1, 0, 0, 5).mask]).toEqual([1, 2, 0])
})
