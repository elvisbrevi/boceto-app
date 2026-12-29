import { expect, it } from 'vitest'
import { hexToHsv, hsvToHex, parseHex } from './color'

it('hex → hsv → hex keeps the color', () => {
  for (const c of ['#000000', '#ffffff', '#ff0000', '#00ff7f', '#a4dded', '#6c4aa0', '#123456']) expect(hsvToHex(hexToHsv(c))).toBe(c)
})

it('parses hand-typed colors and rejects anything else', () => {
  expect(parseHex(' F80 ')).toBe('#ff8800')
  expect(parseHex('#A4DDED')).toBe('#a4dded')
  expect(parseHex('#12')).toBeNull()
  expect(parseHex('red')).toBeNull()
})
