import type { Rect } from './view'

/**
 * Connected area of similar color to the point (x, y). The mask grows by one
 * pixel to reach under the antialiased edge of the lines.
 */
export function floodFill(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  tolerance: number,
): { mask: Uint8Array; area: Rect } {
  const s = (y * width + x) * 4
  const [r, g, b, a] = [data[s], data[s + 1], data[s + 2], data[s + 3]]
  const mask = new Uint8Array(width * height)
  const same = (p: number) => {
    const i = p * 4
    return (
      mask[p] === 0 &&
      Math.abs(data[i] - r) <= tolerance &&
      Math.abs(data[i + 1] - g) <= tolerance &&
      Math.abs(data[i + 2] - b) <= tolerance &&
      Math.abs(data[i + 3] - a) <= tolerance
    )
  }
  let x0 = x
  let x1 = x
  let y0 = y
  let y1 = y
  const stack = [y * width + x]
  while (stack.length) {
    const p = stack.pop()!
    if (!same(p)) continue
    const row = Math.floor(p / width) * width
    let left = p
    let right = p
    while (left > row && same(left - 1)) left--
    while (right < row + width - 1 && same(right + 1)) right++
    mask.fill(1, left, right + 1)
    x0 = Math.min(x0, left - row)
    x1 = Math.max(x1, right - row)
    y0 = Math.min(y0, row / width)
    y1 = Math.max(y1, row / width)
    for (const step of [-width, width]) {
      const base = left + step
      if (base < 0 || base >= mask.length) continue
      let inside = false
      for (let q = base; q <= right + step; q++) {
        const on = same(q)
        if (on && !inside) stack.push(q)
        inside = on
      }
    }
  }
  x0 = Math.max(0, x0 - 1)
  y0 = Math.max(0, y0 - 1)
  x1 = Math.min(width - 1, x1 + 1)
  y1 = Math.min(height - 1, y1 + 1)
  for (let j = y0; j <= y1; j++) {
    for (let i = x0; i <= x1; i++) {
      const p = j * width + i
      if (mask[p]) continue
      if (
        (i > 0 && mask[p - 1] === 1) ||
        (i < width - 1 && mask[p + 1] === 1) ||
        (j > 0 && mask[p - width] === 1) ||
        (j < height - 1 && mask[p + width] === 1)
      ) {
        mask[p] = 2
      }
    }
  }
  return { mask, area: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } }
}
