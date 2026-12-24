// The tools for lines on the model (docs/DESIGN.md, section 1, item 15): Seam, Loop Seam and Flow. What each did is a
// stroke of the store, as with the brushes; what a line does to the cloud is the engine's business. What the tools
// have in the hand is in ../seams.ts, and the viewport draws it.
import type { Ring, Stroke, Vec3 } from '../../engine/types'
import { LINE_TOOLS, lineIdOf, useSeamStore } from '../seams'
import type { LineToolId } from '../seams'
import { BETWEEN_MOST, newId } from './brush'
import { frameAt } from './point'
import type { Tool, ToolContext, ToolPointer } from './registry'
import { offsetAt, ringFrame } from './ring'
import { evened, snapped } from './snap'
import type { Drawn } from './snap'
import { imagesOf, mirrorPoint } from './symmetry'

/** How near the pointer must be to a handle and to a line to have it, in pixels. */
const HANDLE_PIXELS = 11, LINE_PIXELS = 9
/** A drawn line gets a place every so many pixels at most, and this far apart at least, as a part of the model. */
const DRAW_PIXELS = 5, DRAW_STEP = 0.0015
/** A new loop has this many handles. */
const HANDLES = 4

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const placeOf = (points: readonly number[], k: number): Vec3 => [points[k * 3], points[k * 3 + 1], points[k * 3 + 2]]
const mirrorNow = ({ store }: ToolContext): Pick<Stroke, 'mirror'> =>
  store.mirror ? { mirror: [store.mirror[0], store.mirror[1], store.mirror[2]] } : {}

/** Where a line of places passes the pointer: how far in pixels, and where along the line, 0 to 1. Only what is seen
 *  counts: a line behind the model is not under the pointer. */
function passes(points: readonly number[], closed: boolean, x: number, y: number, { viewport }: ToolContext): { pixels: number; along: number } {
  const n = points.length / 3, on = Array.from({ length: n }, (_, k) => viewport.project(placeOf(points, k)))
  const count = closed ? n : n - 1, near: { pixels: number; along: number; at: Vec3 }[] = []
  for (let k = 0; k < count; k++) {
    const a = on[k], b = on[(k + 1) % n], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0
    const pixels = Math.hypot(x - a.x - t * dx, y - a.y - t * dy)
    if (pixels > LINE_PIXELS) continue
    const p = placeOf(points, k), q = placeOf(points, (k + 1) % n)
    near.push({ pixels, along: (k + t) / count, at: [0, 1, 2].map(c => p[c] + t * (q[c] - p[c])) as Vec3 })
  }
  near.sort((a, b) => a.pixels - b.pixels)
  return near.find(place => viewport.seen(place.at)) ?? { pixels: Infinity, along: 0 }
}

/** The line of one of `ids` under the pointer, its mirror images counted. */
function lineUnder(pointer: ToolPointer, context: ToolContext, ids: readonly LineToolId[]): { stroke: Stroke; along: number } | null {
  let best: { stroke: Stroke; along: number } | null = null, least = Infinity
  for (const stroke of useSeamStore().lines) {
    if (!ids.includes(lineIdOf(stroke)!)) continue
    for (const signs of imagesOf(stroke.mirror)) {
      const points: number[] = []
      for (let k = 0; k < stroke.points.length / 3; k++) points.push(...mirrorPoint(placeOf(stroke.points, k), signs, stroke.mirror))
      const { pixels, along } = passes(points, !!stroke.closed, pointer.x, pointer.y, context)
      if (pixels < least) { least = pixels; best = { stroke, along } }
    }
  }
  return least <= LINE_PIXELS ? best : null
}

/** Marks the lines under the pointer as erased; they leave the list on release, in one step. */
function eraseUnder(pointer: ToolPointer, context: ToolContext, ids: readonly LineToolId[]): void {
  const seams = useSeamStore(), found = lineUnder(pointer, context, ids)
  if (found && !seams.erased.has(found.stroke.id)) seams.erased = new Set([...seams.erased, found.stroke.id])
}

// ---- Seam and Flow: lines drawn by hand -----------------------------------------------------------------------

function makeDrawn(id: 'seam' | 'flow'): Tool {
  const { label, shortcut, icon } = LINE_TOOLS[id]
  let drawn: Drawn | null = null, erasing = false, name = ''
  let screen: { x: number; y: number } | null = null

  function take(pointer: ToolPointer, { viewport, store }: ToolContext): void {
    if (!drawn) return
    const least = DRAW_STEP * (store.source?.diagonal ?? 0), { clientX: x, clientY: y } = pointer.event
    const add = (hit: ToolPointer['hit']): void => {
      if (!hit || !drawn) return
      const last = drawn.points[drawn.points.length - 1]
      if (last && distance(last, hit.point) < least) return
      drawn.points.push(hit.point)
      drawn.normals.push(hit.normal)
    }
    const from = screen
    screen = { x, y }
    if (from) {
      const between = Math.min(BETWEEN_MOST, Math.ceil(Math.hypot(x - from.x, y - from.y) / DRAW_PIXELS) - 1)
      for (let i = 1; i <= between; i++) {
        const t = i / (between + 1)
        add(viewport.pick(from.x + t * (x - from.x), from.y + t * (y - from.y)))
      }
    }
    add(pointer.hit)
  }

  /** The line as it would be laid now; null while it is too short to be one. */
  function made(context: ToolContext): Stroke | null {
    const { store, viewport } = context, diagonal = store.source?.diagonal ?? 0
    if (!drawn || drawn.points.length < 2) return null
    const onModel = (p: Vec3): Vec3 => viewport.nearest(p)
    const line = id === 'seam' ? snapped(drawn, store.result, diagonal, onModel)
      : { points: evened(drawn, diagonal * 0.005, onModel).points, closed: false }
    if (line.points.length < 2) return null
    return {
      id: name, kind: id, points: line.points.flat(), radius: id === 'flow' ? useSeamStore().reach : 0, amount: 1,
      ...(line.closed ? { closed: true } : {}), ...mirrorNow(context),
    }
  }
  function drop(): void {
    drawn = screen = null
    erasing = false
    useSeamStore().drop()
  }

  // Loops are seams too: the eraser of the seams takes both.
  const erases: LineToolId[] = id === 'seam' ? ['seam', 'loop'] : ['flow']
  return {
    id, label, shortcut, icon, cursor: 'crosshair',
    /** A press off the model is let go: it turns the view. */
    onDown(pointer, context) {
      if (!pointer.hit || !context.store.source) return false
      erasing = pointer.ctrl || pointer.alt
      if (erasing) return eraseUnder(pointer, context, erases)
      drawn = { points: [], normals: [] }
      name = newId(context.store.strokes)
      take(pointer, context)
    },
    onMove(pointer, context) {
      if (!pointer.pressed) return
      if (erasing) return eraseUnder(pointer, context, erases)
      take(pointer, context)
      useSeamStore().hand = made(context)
    },
    onUp(pointer, context) {
      const seams = useSeamStore()
      if (erasing) {
        eraseUnder(pointer, context, erases)
        const gone = seams.erased
        drop()
        seams.remove(gone)
        return
      }
      take(pointer, context)
      const line = made(context)
      drop()
      if (line) context.store.addStroke(line)
    },
    onCancel: drop,
    onDeactivate: drop,
  }
}

// ---- Loop Seam ------------------------------------------------------------------------------------------------

/** The way that the quads run at a place, of the two the one that goes across the view: X. */
function quadsAt(point: Vec3, normal: Vec3, { store, viewport }: ToolContext): Vec3 {
  const mesh = store.result ?? store.snapshot
  let along = frameAt(normal).along
  if (mesh) {
    let least = Infinity, row = -1
    for (let i = 0; i < mesh.sizes.length; i++) {
      const d = (mesh.points[i * 3] - point[0]) ** 2 + (mesh.points[i * 3 + 1] - point[1]) ** 2 + (mesh.points[i * 3 + 2] - point[2]) ** 2
      if (d < least && dot(normal, placeOf(mesh.normals as unknown as number[], i)) > 0.2) { least = d; row = i }
    }
    if (row >= 0) along = placeOf(mesh.axes as unknown as number[], row)
  }
  const one = ringFrame({ normal, axis: along, turn: 0 }), right = viewport.right()
  return Math.abs(dot(one.along, right)) >= Math.abs(dot(one.side, right)) ? one.along : one.side
}

/** Which handle of the selected loop is under the pointer; -1 for none. */
function handleUnder(pointer: ToolPointer, { viewport }: ToolContext): number {
  let best = -1, least: number = HANDLE_PIXELS
  useSeamStore().handles.forEach((at, i) => {
    const p = viewport.project(at), pixels = Math.hypot(p.x - pointer.x, p.y - pointer.y)
    if (pixels <= least && viewport.seen(at)) { least = pixels; best = i }
  })
  return best
}

let held = -1                      // the handle that is dragged
let moved = false                  // the loop is another one than it was at the press
let taking = false                 // the press takes something away

/** Moves the handle in the hand sideways, to under the pointer. */
function pull(pointer: ToolPointer, { viewport }: ToolContext): void {
  const seams = useSeamStore(), loop = seams.selected
  if (!loop || held < 0) return
  const { ring } = loop, { side } = ringFrame(ring), handle = ring.handles[held]
  // Where the handle is with no offset: a place of the cut.
  const base = viewport.shapeOf({ ...ring, handles: [{ along: handle.along, offset: 0 }] })?.handles[0]
  if (!base) return
  let offset: number
  if (pointer.hit) offset = dot([0, 1, 2].map(k => pointer.hit!.point[k] - base[k]) as Vec3, side)
  else {
    // Beside the model: the place of the line through the handle that is nearest to the line of sight.
    const { origin, direction } = viewport.rayAt(pointer.event.clientX, pointer.event.clientY)
    const w = [0, 1, 2].map(k => base[k] - origin[k]) as Vec3, b = dot(side, direction), below = 1 - b * b
    if (below < 1e-4) return
    offset = (b * dot(direction, w) - dot(side, w)) / below
  }
  if (Math.abs(offset - handle.offset) < 1e-9) return
  seams.change({ handles: ring.handles.map((h, i) => (i === held ? { ...h, offset } : h)) })
  moved = true
}

const loopTool: Tool = {
  id: 'loop', label: LINE_TOOLS.loop.label, shortcut: LINE_TOOLS.loop.shortcut, icon: LINE_TOOLS.loop.icon, cursor: 'crosshair',

  onActivate({ viewport }) {
    useSeamStore().shaper = ring => viewport.shapeOf(ring)
  },
  onDown(pointer, context) {
    const seams = useSeamStore(), { store, viewport } = context
    if (!store.source) return false
    seams.shaper ??= ring => viewport.shapeOf(ring)
    seams.preview = null
    held = -1
    moved = taking = false
    const at = handleUnder(pointer, context), found = at < 0 ? lineUnder(pointer, context, ['loop']) : null
    if (pointer.ctrl || pointer.alt) {
      taking = true
      const loop = seams.selected
      if (at >= 0 && loop && loop.ring.handles.length > 1) {
        seams.change({ handles: loop.ring.handles.filter((_, i) => i !== at) })
        seams.commit()
      } else if (found) seams.remove(new Set([found.stroke.id]))
      return at >= 0 || found || pointer.hit ? undefined : false
    }
    if (at >= 0) { held = at; return }
    if (found) {
      const loop = seams.selected
      if (loop?.id !== found.stroke.id) { seams.selectedId = found.stroke.id; return }
      // On the ring itself: another handle, in the hand at once.
      const { handles } = loop.ring
      seams.change({ handles: [...handles, { along: found.along, offset: offsetAt(handles, found.along) }] })
      held = handles.length
      moved = true
      return
    }
    if (!pointer.hit) return false
    const loop = begun(pointer, context)
    if (!loop) return
    seams.selectedId = loop.id
    store.addStroke(loop)
  },
  onMove(pointer, context) {
    const seams = useSeamStore()
    if (pointer.pressed) { if (!taking) pull(pointer, context); return }
    const over = pointer.hit !== null && pointer.event.buttons === 0 && !pointer.ctrl && !pointer.alt
      && handleUnder(pointer, context) < 0 && !lineUnder(pointer, context, ['loop'])
    seams.preview = over ? begun(pointer, context) : null
  },
  onUp(pointer, context) {
    if (held >= 0 && moved) pull(pointer, context)
    held = -1
    useSeamStore().commit()
  },
  onLeave() { useSeamStore().preview = null },
  onCancel() {
    held = -1
    useSeamStore().drop()
  },
  onDeactivate() {
    held = -1
    const seams = useSeamStore()
    seams.commit()
    seams.drop()
    seams.selectedId = null
  },
  onKey(key, { store }) {
    const seams = useSeamStore()
    if (!store.source) return false
    if (key === 'x' || key === 'y') {
      seams.setTurn(key === 'x' ? 0 : 90)
      seams.preview = null
    } else if ((key === 'delete' || key === 'backspace') && seams.selectedId) seams.remove(new Set([seams.selectedId]))
    else return false
    return true
  },
}

/** The loop that a click here makes. */
function begun(pointer: ToolPointer, context: ToolContext): Stroke | null {
  const seams = useSeamStore(), { hit } = pointer
  if (!hit) return null
  const ring: Ring = {
    at: hit.point, normal: hit.normal, axis: quadsAt(hit.point, hit.normal, context), turn: seams.nextTurn,
    handles: Array.from({ length: HANDLES }, (_, k) => ({ along: k / HANDLES, offset: 0 })),
  }
  return seams.shaped({
    id: newId(context.store.strokes), kind: 'seam', points: [], radius: 0, amount: 1, ...mirrorNow(context),
  }, ring)
}

export const seamTools: Tool[] = [makeDrawn('seam'), loopTool, makeDrawn('flow')]
