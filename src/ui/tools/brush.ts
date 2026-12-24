// The brushes: higher density, lower density, merge, magnetism and direction (docs/DESIGN.md, section 1). A drag on the model records the
// places under the pointer and, on release, adds them to the strokes of the store as one stroke. What a stroke does
// to the cloud is the engine's business; a brush only says where it went, how wide it was and how much it lays on.
// With symmetry on, the stroke also says in which planes it is mirrored (section 1, item 11).
import type { PaintKind, Stroke, Vec3 } from '../../engine/types'
import type { Tool, ToolContext, ToolPointer } from './registry'

/** Every kind of paint has a brush of its name; density has two: `density` raises it, `density-lower` lowers it. */
export type BrushId = PaintKind | 'density-lower'

export interface BrushInfo {
  id: BrushId
  kind: PaintKind            // what it paints: both density brushes paint the same density, up and down
  lowers?: boolean           // it takes away where the others add
  widthOnly?: boolean        // only its width counts, not its strength
  label: string
  shortcut: string
  colour: string             // of its paint on the model, and of its button: '#rrggbb'
  icon: string
}

/** The one place that says what the brushes are called, which key selects each and which colour it paints in: the
 *  bar, the brush panel and the paint on the model all read it here. */

export const BRUSHES: Record<BrushId, BrushInfo> = {
  density: {
    id: 'density', kind: 'density', label: 'Higher Density', shortcut: 'd', colour: '#35c46a',
    icon: 'M6 6h.01M12 6h.01M18 6h.01M6 12h.01M12 12h.01M18 12h.01M6 18h.01M12 18h.01M18 18h.01',
  },
  'density-lower': {
    id: 'density-lower', kind: 'density', lowers: true, label: 'Lower Density', shortcut: 's', colour: '#ff5470',
    icon: 'M7 7h.01M17 7h.01M7 17h.01M17 17h.01',
  },
  merge: {
    id: 'merge', kind: 'merge', widthOnly: true, label: 'Merge Points', shortcut: 'g', colour: '#ffd23f',
    icon: 'M4 4l5 5M20 4l-5 5M4 20l5-5M20 20l-5-5M9 5v4H5M15 5v4h4M9 19v-4H5M15 19v-4h4',
  },
  magnetism: {
    id: 'magnetism', kind: 'magnetism', label: 'Magnetism', shortcut: 'm', colour: '#4aa3ff',
    icon: 'M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4zM6 8h4M14 8h4',
  },
  direction: {
    id: 'direction', kind: 'direction', label: 'Direction', shortcut: 'f', colour: '#c77dff',
    icon: 'M4 12h15M14 7l5 5-5 5M4 6h5M4 18h5',
  },
}

/** The brush that a tool of the bar is; null for a tool that is none. */
export const brushInfo = (id: string): BrushInfo | null => Object.values(BRUSHES).find(brush => brush.id === id) ?? null
/** Whether a stroke is one of a brush: seams and flows are lines, with tools of their own (seam.ts). */
export const isPaint = (stroke: Stroke): stroke is Stroke & { kind: PaintKind } => stroke.kind !== 'seam' && stroke.kind !== 'flow'
/** The brush that laid a stroke. A density brush that erases takes from its own paint: so an eraser that brings density
 *  down is a stroke of the brush that raises it. */
export const brushFor = ({ kind, amount, erase }: Pick<Stroke, 'amount' | 'erase'> & { kind: PaintKind }): BrushId =>
  kind === 'density' && (erase ? amount > 0 : amount < 0) ? 'density-lower' : kind

/** The limits of the brush in the hand, and what it starts with: the radius in percent of the model's diagonal, the
 *  strength as the part of full paint that one stroke lays on. */
export const BRUSH_LIMITS = {
  radius: { min: 0.1, max: 25, default: 4 },
  strength: { min: 0.05, max: 1, default: 0.5 },
} as const

/** How far the pointer moves on the surface before a stroke gets its next point, in radii of the brush. */
export const POINT_STEP = 0.25
/** A stroke has a point at least every so many radii: where the pointer went further than that between two moves,
 *  the places under its way in between are taken too, so that a narrow brush leaves no holes in a fast stroke and
 *  its line stays on the model. */
export const POINT_GAP = 1
/** At most this many places are taken between two moves of the pointer. */
export const BETWEEN_MOST = 48

let made = 0
/** A name for a new stroke that none of `taken` has. */
export function newId(taken: readonly Stroke[]): string {
  for (;;) {
    const id = `stroke-${++made}`
    if (!taken.some(stroke => stroke.id === id)) return id
  }
}

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** A brush as a tool of the bar. */
export function makeBrush(id: BrushId): Tool {
  const { kind, lowers = false, widthOnly = false, label, shortcut, icon } = BRUSHES[id]
  /** The stroke between press and release. Its points are added to, so the store gets a copy of it every time. */
  let hand: Stroke | null = null
  let last: Vec3 = [0, 0, 0]       // the newest point of it
  let step = 0                     // model units between two points, at the least
  let gap = 0                      // and at the most
  let screen: { x: number; y: number } | null = null     // where the pointer was at its last move, on the page

  function add(point: Vec3): void {
    if (!hand) return
    hand.points.push(...point)
    last = point
  }
  function show({ store }: ToolContext): void {
    if (hand) store.setStrokeInHand({ ...hand, points: [...hand.points] })
  }

  /** Takes the place under the pointer when it is far enough from the last one, and before it the places under the
   *  way the pointer came when that was a long way. Off the model nothing is taken. */
  function follow(pointer: ToolPointer, context: ToolContext): void {
    const { clientX: x, clientY: y } = pointer.event
    const from = screen, to = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
    screen = to
    if (!hand || !pointer.hit) return
    const far = distance(pointer.hit.point, last)
    if (far < step) return
    if (from && to && far > gap && typeof context.viewport.pick === 'function') {
      const between = Math.min(BETWEEN_MOST, Math.ceil(far / gap) - 1)
      for (let i = 1; i <= between; i++) {
        const t = i / (between + 1), hit = context.viewport.pick(from.x + t * (to.x - from.x), from.y + t * (to.y - from.y))
        if (hit && distance(hit.point, last) >= step) add(hit.point)
      }
    }
    if (distance(pointer.hit.point, last) >= step) add(pointer.hit.point)
    show(context)
  }

  function drop({ store }: ToolContext): void {
    hand = null
    screen = null
    store.setStrokeInHand(null)
  }

  return {
    id, label, shortcut, icon, cursor: 'crosshair',

    /** A press off the model is let go: it turns the view. */
    onDown(pointer, context) {
      const { store } = context
      if (!pointer.hit || !store.source) return false
      const { radius } = store.brush, strength = widthOnly ? 1 : store.brush.strength
      // With a key held a brush takes away. The two for density only erase what they painted themselves: neither ever
      // lays the paint of the other.
      const held = pointer.ctrl || pointer.alt, takesAway = held !== lowers
      hand = { id: newId(store.strokes), kind, points: [], radius, amount: takesAway ? -strength : strength }
      if (held && kind === 'density') hand.erase = true
      // The planes are those of the press: a stroke is mirrored as a whole or not at all.
      const mirror = store.mirror
      if (mirror) hand.mirror = [mirror[0], mirror[1], mirror[2]]
      step = (radius / 100) * store.source.diagonal * POINT_STEP
      gap = (radius / 100) * store.source.diagonal * POINT_GAP
      const { clientX: x, clientY: y } = pointer.event
      screen = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
      add(pointer.hit.point)
      show(context)
    },

    onMove(pointer, context) {
      if (pointer.pressed) follow(pointer, context)
    },

    onUp(pointer, context) {
      follow(pointer, context)
      const stroke = hand
      if (!stroke) return
      // A click is a dab of one point. A direction needs two: a click with that brush lays nothing.
      if (kind !== 'direction' || stroke.points.length >= 6) context.store.addStroke(stroke)
      drop(context)
    },

    onCancel: drop,
    onDeactivate: drop,
  }
}
