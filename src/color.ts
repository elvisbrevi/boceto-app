import { clamp } from './view'

/** Hue 0–360; saturation and value 0–1. */
export type Hsv = { h: number; s: number; v: number }

export function hexToHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  let h = 0
  if (d > 0) {
    if (max === r) h = ((g - b) / d + 6) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
  }
  return { h: h * 60, s: max ? d / max : 0, v: max }
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6
    return toHex((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255)
  }
  return `#${channel(5)}${channel(3)}${channel(1)}`
}

export const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0')

/** Accepts “f80”, “#ff8800”…; null if it is not a color. */
export function parseHex(text: string): string | null {
  const t = text.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{6}$/.test(t)) return `#${t}`
  if (/^[0-9a-f]{3}$/.test(t)) return `#${[...t].map((c) => c + c).join('')}`
  return null
}
