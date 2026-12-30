import { BRUSHES } from './brushes'

/** Drawing preferences; remembered between sessions in this browser. */
export interface Settings {
  color: string
  fill: string | null
  recents: string[]
  brush: string
  eraser: string
  /** Size and opacity of each brush. */
  sizes: Record<string, { size: number; opacity: number }>
  thickness: number
  shapeOpacity: number
  sketchy: boolean
  tolerance: number
  fillOpacity: number
  smoothing: number
  tile: string
  /** Shows the grid with every tool, not only with the tiles. */
  grid: boolean
  /** Fingers only move the canvas; null = undecided until a stylus is used. */
  stylusOnly: boolean | null
}

const KEY = 'boceto.settings'

// Brush sizes are designed for a screen with 3 pixels per point.
const density = Math.min(3, devicePixelRatio) / 3

const defaults: Settings = {
  color: '#1c1d1f',
  fill: null,
  recents: [],
  brush: 'pencil',
  eraser: 'eraser',
  sizes: Object.fromEntries(BRUSHES.map(({ id, size, opacity }) => [id, { size: Math.max(2, Math.round(size * density)), opacity }])),
  thickness: Math.max(2, Math.round(9 * density)),
  shapeOpacity: 1,
  sketchy: true,
  tolerance: 40,
  fillOpacity: 1,
  smoothing: 0.2,
  tile: 'ground',
  grid: false,
  stylusOnly: null,
}

export function loadSettings(): Settings {
  try {
    const g = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return { ...defaults, ...g, sizes: { ...defaults.sizes, ...g.sizes } }
  } catch {
    return structuredClone(defaults)
  }
}

export function saveSettings(a: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(a))
  } catch {
    // Without localStorage (strict private mode) only the preferences are lost.
  }
}
