import { anchor, distance, pinch, type Point, type View } from './view'
import type { Sample } from './stroke'

/** What a finger (or the stylus) does from touchdown to lift-off. Receives canvas CSS pixels. */
export interface Action {
  move(m: Sample[]): void
  finish(): void
  cancel(): void
  /** Called on every frame while it lasts. */
  frame?(t: number): void
}

export interface GestureHost {
  start(m: Sample): Action | null
  /** Long press without moving; null if not applicable. */
  hold(m: Sample): Action | null
  /** Short tap with two or more fingers. */
  tap(fingers: number): void
  view(): View
  setView(v: View): void
  stylusOnly(): boolean
  stylusSeen(): void
}

const MOVE_THRESHOLD = 3
const GESTURE_THRESHOLD = 10
const HOLD_MS = 450
/** After this time, a second finger is an accidental touch and doesn't interrupt the stroke. */
const FIRM_MS = 250

interface ActiveStroke {
  id: number
  kind: string
  action: Action | null
  /** Points held back until we know if it's a stroke or the first finger of a gesture. */
  pending: Sample[] | null
  /** In event time: on a busy phone events are handled late, but their timestamps are right. */
  since: number
  timer: number
}

interface Gesture {
  base: View
  origin: [number, Point][]
  since: number
  max: number
  moved: boolean
}

export function listenToGestures(el: HTMLElement, a: GestureHost): void {
  const fingers = new Map<number, Point>()
  let stroke: ActiveStroke | null = null
  let gesture: Gesture | null = null

  const sample = (e: PointerEvent): Sample => {
    const r = el.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp, pressure: e.pointerType === 'pen' ? e.pressure : null }
  }

  const begin = (t: ActiveStroke) => {
    clearTimeout(t.timer)
    const [first, ...rest] = t.pending!
    t.pending = null
    t.since = (rest.at(-1) ?? first).t
    t.action = a.start(first)
    if (rest.length) t.action?.move(rest)
  }

  const abandon = () => {
    if (!stroke) return
    clearTimeout(stroke.timer)
    stroke.action?.cancel()
    stroke = null
  }

  const settle = () => {
    if (!gesture) return
    gesture.base = a.view()
    gesture.origin = [...fingers].slice(0, 2)
  }

  const startGesture = (t: number) => {
    gesture = { base: a.view(), origin: [], since: t, max: fingers.size, moved: false }
    settle()
  }

  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId)
    const m = sample(e)
    if (e.pointerType === 'touch') {
      if (stroke && stroke.kind !== 'touch') return // the palm, while the stylus is down
      if (stroke && !stroke.pending && m.t - stroke.since > FIRM_MS) return
      if (stroke) {
        abandon()
        fingers.set(e.pointerId, m)
        startGesture(m.t)
        return
      }
      fingers.set(e.pointerId, m)
      if (gesture) {
        gesture.max = Math.max(gesture.max, fingers.size)
        settle()
      } else if (a.stylusOnly()) {
        startGesture(m.t)
      } else {
        const t: ActiveStroke = { id: e.pointerId, kind: 'touch', action: null, pending: [m], since: 0, timer: 0 }
        t.timer = window.setTimeout(() => {
          const action = a.hold(m)
          if (action) Object.assign(t, { action, pending: null, since: performance.now() })
        }, HOLD_MS)
        stroke = t
      }
      return
    }
    if (stroke) return
    // A hand already resting on the screen doesn't block the stylus.
    gesture = null
    fingers.clear()
    if (e.pointerType === 'pen') a.stylusSeen()
    if (e.button === 1 || e.button === 2) {
      fingers.set(e.pointerId, m)
      startGesture(m.t)
      return
    }
    stroke = { id: e.pointerId, kind: e.pointerType, action: a.start(m), pending: null, since: m.t, timer: 0 }
  })

  el.addEventListener('pointermove', (e) => {
    if (stroke?.id === e.pointerId) {
      if (fingers.has(e.pointerId)) fingers.set(e.pointerId, sample(e))
      const coalesced = e.getCoalescedEvents?.() ?? []
      const ms = (coalesced.length ? coalesced : [e]).map(sample)
      if (!stroke.pending) stroke.action?.move(ms)
      else {
        stroke.pending.push(...ms)
        if (distance(stroke.pending[0], ms.at(-1)!) > MOVE_THRESHOLD) begin(stroke)
      }
    } else if (gesture && fingers.has(e.pointerId)) {
      fingers.set(e.pointerId, sample(e))
      const [one, other] = gesture.origin
      const [p, q] = [fingers.get(one[0]), other && fingers.get(other[0])]
      if (!p || (other && !q)) return
      if (!gesture.moved) {
        if (distance(one[1], p) < GESTURE_THRESHOLD && (!q || distance(other[1], q) < GESTURE_THRESHOLD)) return
        gesture.moved = true
        settle()
        return
      }
      const v = gesture.base
      a.setView(q ? pinch(v, one[1], other[1], p, q) : { ...v, x: v.x + p.x - one[1].x, y: v.y + p.y - one[1].y })
    }
  })

  const release = (e: PointerEvent, lost: boolean) => {
    if (stroke?.id === e.pointerId) {
      const t = stroke
      fingers.delete(e.pointerId)
      // If the system cuts off a stroke already well under way, keep it: losing it is worse.
      if (lost && (t.pending || e.timeStamp - t.since < FIRM_MS)) return abandon()
      stroke = null
      if (t.pending) begin(t)
      t.action?.finish()
      return
    }
    if (!fingers.delete(e.pointerId) || !gesture) return
    if (fingers.size) return settle()
    const { max, moved, since } = gesture
    gesture = null
    if (!lost && !moved && max >= 2 && e.timeStamp - since < 350) a.tap(max)
  }
  el.addEventListener('pointerup', (e) => release(e, false))
  el.addEventListener('pointercancel', (e) => release(e, true))

  el.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const v = a.view()
      const p = sample(e as unknown as PointerEvent)
      if (e.ctrlKey || e.metaKey) a.setView(anchor(v, v.scale * Math.exp(-e.deltaY * 0.005), v.rotation, p, p))
      else a.setView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY })
    },
    { passive: false },
  )

  // Safari: no magnifier, context menu, page zoom or swipe-back gesture over the canvas.
  for (const kind of ['touchstart', 'touchmove', 'contextmenu']) el.addEventListener(kind, (e) => e.preventDefault(), { passive: false })
  document.addEventListener('gesturestart', (e) => e.preventDefault())
}
