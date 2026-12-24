// The state of the app: the model, the parameters, the strokes and the brush that lays them, what is painted, the
// point of the cloud that is selected for the point edit, and the result as it streams in.
import { defineStore } from 'pinia'
import { computed, markRaw, nextTick, reactive, ref, shallowRef, watch } from 'vue'
import { makeParams } from '../engine/defaults'
import { TEST_MESHES } from '../engine/testmeshes'
import type { SampleName } from '../engine/testmeshes'
import type {
  Mirror, PaintAt, PaintKind, PaintSurface, PaintValues, Params, Snapshot, SourceInfo, SourceInput, Stats, Stroke,
  Vec3, VertexSet,
} from '../engine/types'
import { EngineClient } from '../worker/client'
import { loadModelFiles } from './io/loadFile'
import { mergeParams, parseParams } from './params'
import { BRUSH_LIMITS, brushFor, brushInfo, isPaint } from './tools/brush'
import type { BrushId } from './tools/brush'
import { PARTNER_REACH, POINT_TOOL, SET_REACH, SQUARE_REACH, START_REACH, angleOf, directionAt, groupOf, signsOf } from './tools/point'
import { activateTool, activeTool } from './tools/registry'
import { AXES, mirrorOf, mirrorPoint, mirrorVector, parseSymmetry } from './tools/symmetry'
import type { Symmetry } from './tools/symmetry'
import { VertexFinder } from './tools/vertexFinder'

export type Status = 'empty' | 'loading' | 'running' | 'done' | 'error'

export const RUN_DELAY = 250   // ms of quiet after a change of the settings before the engine runs again
/** ms of quiet after a change of the strokes. Such a run simulates only what changed (an incremental run), so it need
 *  not wait until the hand has come to rest: it is over before the next stroke is drawn. */
export const STROKE_DELAY = 60
const PARAMS_KEY = 'fpcr.params', VIEW_KEY = 'fpcr.view', AUTO_KEY = 'fpcr.autoRun', BRUSH_KEY = 'fpcr.brush'
const SYMMETRY_KEY = 'fpcr.symmetry', CLOUD_KEY = 'fpcr.mirrorCloud'

/** The point of the cloud that is selected for the point edit, or the one under the pointer. A point is known by the
 *  vertex that it starts on: that is the same in every run, and its values are kept there. */
export interface PointSelection {
  vertex: number             // of store.vertices: the vertex that the point starts on
  position: Vec3             // of that vertex
  normal: Vec3
  spacing: number            // how far apart the vertices are there, model units
  filled: boolean            // put into a long gap; else a vertex of the model
}

/** A point as it is drawn: its square in the snapshot that is shown. A vertex that no point starts on in this run
 *  has no square, and is drawn where the vertex is. */
export interface PointSquare {
  vertex: number
  row: number                // of the snapshot; -1 without a square
  position: Vec3             // where the square lies now, or the vertex
  normal: Vec3
  axis: Vec3 | null          // one side of the square runs along it; null without a square
  size: number               // the side of the square, or how far apart the vertices are
}

/** A mirror image of the selected point: the point whose square lies at the image of its square. */
export interface PointPartner {
  at: PointSelection
  flip: number               // the axes it is mirrored across, a bit each: 1 x, 2 y, 4 z
}

/** A value that is set on a point, as the viewport marks it. */
export interface PointMark extends PointSquare {
  amount: number             // density, magnetism: -1 to 1. Direction: how firmly it holds, 0 to 1
  direction: Vec3 | null     // of a direction that is set: a unit tangent
}

/** What the point edit rings on the model. */
export interface PointShown { hover: PointSquare | null; selected: PointSquare | null; mirrored: PointSquare[] }
const NOTHING_SHOWN: PointShown = { hover: null, selected: null, mirrored: [] }

/** The brush in the hand: how wide it is, in percent of the model's diagonal, and how much one stroke lays on. */
export interface Brush { radius: number; strength: number }

export { BRUSH_LIMITS }

export const PAINT_KINDS: readonly PaintKind[] = ['density', 'merge', 'magnetism', 'direction']
/** What can be set on a single point: merging takes more than one. */
export type PointKind = Exclude<PaintKind, 'merge'>
const paintKindOf = (id: string): PaintKind | null => brushInfo(id)?.kind ?? null

/** `value` within the limits of a brush setting; `fallback` for what is no number. */
function brushValue(key: keyof Brush, value: unknown, fallback: number = BRUSH_LIMITS[key].default): number {
  const { min, max } = BRUSH_LIMITS[key]
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

/** Reads a stored brush; anything that is missing or makes no sense gets its default. */
export function parseBrush(text: string | null): Brush {
  let stored: Partial<Record<keyof Brush, unknown>> = {}
  try {
    const value: unknown = JSON.parse(text ?? '{}')
    if (value && typeof value === 'object') stored = value
  } catch { /* damaged storage: the defaults */ }
  return { radius: brushValue('radius', stored.radius), strength: brushValue('strength', stored.strength) }
}

/** A cube counts as lying on the same side of the model as a normal when the two agree at least this much. */
const SAME_SIDE = 0.2

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function writeStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value) } catch { /* private mode or full: the setting lasts until the reload */ }
}

export const useAppStore = defineStore('app', () => {
  const client = new EngineClient()

  // ---- Model ---------------------------------------------------------------------------------------------------
  const source = shallowRef<SourceInfo | null>(null)
  /** The model as shown and picked in the viewport: the page's own copy, never handed to the worker. */
  const sourceMesh = shallowRef<SourceInput | null>(null)

  // ---- Progress ------------------------------------------------------------------------------------------------
  const status = ref<Status>('empty')
  const error = ref<string | null>(null)
  const progress = reactive({ stage: '', fraction: 0, pass: 0 })

  // ---- Result --------------------------------------------------------------------------------------------------
  /** Replaced by every streamed snapshot. A patch of an interactive edit changes it in place. */
  const snapshot = shallowRef<Snapshot | null>(null)
  const stats = shallowRef<Stats | null>(null)
  /** Snapshot 0 of the run that is shown: the cloud on its vertices. */
  const start = shallowRef<Snapshot | null>(null)
  /** The last final snapshot that has quads. It stays while a new run streams, until that run has quads of its own. */
  const result = shallowRef<Snapshot | null>(null)
  const resultStats = shallowRef<Stats | null>(null)

  // ---- Settings ------------------------------------------------------------------------------------------------
  const params = ref<Params>(parseParams(readStorage(PARAMS_KEY)))
  const autoRun = ref(readStorage(AUTO_KEY) !== 'false')

  function setParams(partial: Partial<Params>): void {
    params.value = mergeParams(params.value, partial)
  }
  function resetParams(): void {
    params.value = makeParams()
  }

  // ---- Strokes -------------------------------------------------------------------------------------------------
  /** Treat the list and its strokes as read-only: change them through setStrokes, addStroke, clearStrokes, undo and
   *  redo. Every change puts a new list here, so the list that was is what undo goes back to. */
  const strokes = shallowRef<readonly Stroke[]>([])
  const before = shallowRef<readonly (readonly Stroke[])[]>([])        // the lists that undo walks back through
  const after = shallowRef<readonly (readonly Stroke[])[]>([])         // those that redo brings again
  const canUndo = computed(() => before.value.length > 0)
  const canRedo = computed(() => after.value.length > 0)

  /** One undo step. */
  function replaceStrokes(next: readonly Stroke[]): void {
    before.value = [...before.value, strokes.value]
    after.value = []
    strokes.value = next
  }
  function setStrokes(next: readonly Stroke[]): void {
    replaceStrokes([...next])
  }
  function addStroke(stroke: Stroke): void {
    replaceStrokes([...strokes.value, stroke])
  }
  /** Several strokes as one step. */
  function addStrokes(more: readonly Stroke[]): void {
    if (more.length > 0) replaceStrokes([...strokes.value, ...more])
  }
  /** Takes away the strokes of one kind, or all of them. */
  function clearStrokes(kind?: PaintKind): void {
    const next = kind ? strokes.value.filter(stroke => stroke.kind !== kind) : []
    if (next.length < strokes.value.length) replaceStrokes(next)
  }
  /** Takes away what one brush has painted, with the values of its kind that are set on points: of the two density
   *  brushes each clears its own, what raises or what lowers. */
  function clearBrush(id: BrushId): void {
    const next = strokes.value.filter(stroke => !isPaint(stroke) || brushFor(stroke) !== id)
    if (next.length < strokes.value.length) replaceStrokes(next)
  }
  function undo(): void {
    const list = before.value.at(-1)
    if (!list) return
    before.value = before.value.slice(0, -1)
    after.value = [...after.value, strokes.value]
    strokes.value = list
  }
  function redo(): void {
    const list = after.value.at(-1)
    if (!list) return
    after.value = after.value.slice(0, -1)
    before.value = [...before.value, strokes.value]
    strokes.value = list
  }

  // ---- Brush ---------------------------------------------------------------------------------------------------
  /** The kind of paint of the selected brush; null for none: the mouse turns the view. It goes together with the
   *  tool of the bar. */
  const tool = ref<PaintKind | null>(paintKindOf(activeTool.value.id))
  const brush = reactive<Brush>(parseBrush(readStorage(BRUSH_KEY)))
  /** The stroke that is being drawn: it is painted as if it were the last of the list, and belongs to no run. */
  const strokeInHand = shallowRef<Stroke | null>(null)
  /** A value of the selected point that is being set, while its slider is dragged: shown as if it were set, and
   *  part of no run. */
  const pointDraft = shallowRef<readonly Stroke[]>([])

  /** Which brush that is: density has two. */
  const brushTool = computed<BrushId | null>(() => {
    const info = brushInfo(activeTool.value.id)
    return info && info.kind === tool.value ? info.id : tool.value
  })
  /** Takes a brush in the hand; a kind of paint is the name of the brush that adds it. */
  function setTool(next: BrushId | null): void {
    if (next) activateTool(next)
    tool.value = next && paintKindOf(next)
  }
  function setBrush(partial: Partial<Brush>): void {
    if (partial.radius !== undefined) brush.radius = brushValue('radius', partial.radius, brush.radius)
    if (partial.strength !== undefined) brush.strength = brushValue('strength', partial.strength, brush.strength)
  }
  function setStrokeInHand(stroke: Stroke | null): void {
    strokeInHand.value = stroke
  }

  /** The point edit is on: a click selects a point of the cloud. It is a tool of the bar, and no brush. */
  const pointMode = computed(() => activeTool.value.id === POINT_TOOL)
  /** The brush whose value the point edit shows on the model: the one that was last looked at or changed. */
  const pointKind = ref<PointKind>('density')
  /** The kind of paint that is shown on the model: that of the brush in the hand, or of the point edit. */
  const paintKind = computed<PaintKind | null>(() => tool.value ?? (pointMode.value ? pointKind.value : null))

  watch(tool, kind => {
    strokeInHand.value = null
    if (paintKindOf(activeTool.value.id) !== kind) activateTool(kind ?? 'orbit')
  }, { flush: 'sync' })
  watch(activeTool, active => { tool.value = paintKindOf(active.id) }, { flush: 'sync' })
  // The paint of the kind before is not that of this one, which is asked for.
  watch(paintKind, () => { paintValues.value = null }, { flush: 'sync' })
  // Also a value that was written past setBrush ends up within its limits.
  watch(brush, () => {
    brush.radius = brushValue('radius', brush.radius)
    brush.strength = brushValue('strength', brush.strength)
    writeStorage(BRUSH_KEY, JSON.stringify(brush))
  }, { flush: 'sync' })

  // ---- Symmetry ------------------------------------------------------------------------------------------------
  /** Which mirrors are on. Strokes and values set on a point are laid on every image. */
  const symmetry = reactive<Symmetry>(parseSymmetry(readStorage(SYMMETRY_KEY)))
  /** The planes of the mirrors that are on, through the middle of the model's box; undefined when none is. */
  const mirror = computed<Mirror | undefined>(() => mirrorOf(symmetry, source.value))

  function setSymmetry(partial: Partial<Symmetry>): void {
    for (const axis of AXES) if (typeof partial[axis] === 'boolean') symmetry[axis] = partial[axis]
  }
  watch(symmetry, value => writeStorage(SYMMETRY_KEY, JSON.stringify(value)), { flush: 'sync' })

  /** The cloud itself is made symmetric across the mirrors that are on. Unlike the mirrors of the paint, this is a
   *  setting of a run. */
  const mirrorCloud = ref(readStorage(CLOUD_KEY) !== 'false')
  function setMirrorCloud(on: boolean): void {
    mirrorCloud.value = on === true
  }
  /** The planes that a run makes its cloud symmetric across; undefined for none. */
  const cloudMirror = computed<Mirror | undefined>(() => (mirrorCloud.value ? mirror.value : undefined))
  /** The same as one value: a run is due when it changes, and not when a plane is only worked out again. */
  const cloudPlanes = computed(() => JSON.stringify(cloudMirror.value ?? null))
  watch(mirrorCloud, on => writeStorage(CLOUD_KEY, String(on)), { flush: 'sync' })

  // ---- Paint ---------------------------------------------------------------------------------------------------
  /** The surface that paint is shown on. Asked for once per model, when a brush is first selected. */
  const paintSurface = shallowRef<PaintSurface | null>(null)
  /** What is painted of the kind of the selected brush, per vertex of paintSurface; null with no brush. */
  const paintValues = shallowRef<PaintValues | null>(null)
  let model = 0                  // counts the models: an answer about the one before is dropped
  let surfaceAsked = false       // for this model
  let asked = 0, shown = 0       // paint requests are numbered: an answer never replaces a newer one
  let paintJob: Promise<void> = Promise.resolve()

  /** Asks the engine what the strokes paint, the one in hand included, and shows the answer. The client sends one
   *  request at a time and of those that wait only the newest, so this can be called on every move of a brush. */
  function askPaint(): void {
    const kind = paintKind.value
    if (!kind || !source.value) {
      paintValues.value = null
      return
    }
    const forModel = model, number = ++asked
    const jobs: Promise<void>[] = []
    if (!surfaceAsked) {
      surfaceAsked = true
      jobs.push(client.paintSurface().then(surface => {
        if (forModel === model) paintSurface.value = surface && markRaw(surface)
      }))
    }
    // What is in the hand is painted too: the stroke that is being drawn, or the value that is being set.
    const inHand = strokeInHand.value ? [strokeInHand.value] : pointDraft.value
    const list = inHand.length > 0 ? [...strokes.value, ...inHand] : strokes.value
    jobs.push(client.paint(kind, { strokes: [...list] }).then(values => {
      // A request that was overtaken is answered with the paint of the newest one, which may be of another kind.
      if (forModel !== model || number < shown || values?.kind !== paintKind.value) return
      const surface = paintSurface.value
      if (!surface || values.values.length * 3 !== surface.positions.length) return
      shown = number
      paintValues.value = markRaw(values)
    }))
    paintJob = Promise.all(jobs).then(() => undefined, reason => {
      if (forModel === model) error.value = `The paint could not be shown: ${messageOf(reason)}`
    })
  }

  /** Resolves when the paint shown is that of the strokes in the store. */
  async function paintSettled(): Promise<void> {
    let job: Promise<void>
    do {
      await nextTick()             // a change made just now has not asked yet
      job = paintJob
      await job
    } while (job !== paintJob)
  }

  // Not synchronous: a stroke that leaves the hand and joins the list in one go asks once.
  watch([source, paintKind, strokes, strokeInHand, pointDraft], askPaint)

  // ---- Point edit ----------------------------------------------------------------------------------------------
  /** The vertices that the cloud may start on, with the settings of the long gaps. A point of the cloud is known by
   *  the vertex it starts on, and what is set on a point is kept on that vertex. Asked for when the point edit is
   *  first used, and again when those settings change. */
  const vertices = shallowRef<VertexSet | null>(null)
  let finder: VertexFinder | null = null           // over `vertices`
  /** The selected point, and the one under the pointer. */
  const point = shallowRef<PointSelection | null>(null)
  const pointHover = shallowRef<PointSelection | null>(null)
  /** The mirror images of the selected point: what is set on it is set on them too. */
  const pointPartners = shallowRef<readonly PointPartner[]>([])
  /** The values of the selected point, as the engine reads them from the strokes in the store. */
  const pointValues = shallowRef<PaintAt | null>(null)
  let verticesAsked = 0, valuesAsked = 0
  let pointJob: Promise<void> = Promise.resolve()

  function selectionOf(v: number): PointSelection | null {
    const set = vertices.value
    if (!set || !finder || v < 0 || v >= finder.count) return null
    return {
      vertex: v, position: finder.position(v), normal: finder.normal(v), spacing: set.spacing[v],
      filled: v >= set.modelVertices,
    }
  }

  // The squares. Rows 0 to cubes-1 of every snapshot of a run are its cubes, each the same cube in all of them, and
  // in snapshot 0 each lies on the vertex that it starts on.
  let rowsOf: { cloud: Snapshot; set: VertexSet; rows: Int32Array } | null = null
  /** The vertex that the cube of a row starts on; -1 when it is none of the vertices that are known. */
  function vertexOfRow(row: number): number {
    const cloud = start.value
    if (!cloud || !finder || row < 0 || row >= cloud.sizes.length) return -1
    return finder.nearest(cloud.points.subarray(row * 3, row * 3 + 3), null, START_REACH)
  }
  /** The row of the cube that starts on a vertex in the run that is shown; -1 when none does. */
  function rowOf(v: number): number {
    const cloud = start.value, set = vertices.value
    if (!cloud || !set || !finder || v < 0 || v >= finder.count) return -1
    if (rowsOf?.cloud !== cloud || rowsOf.set !== set) {
      const rows = new Int32Array(finder.count).fill(-1)
      for (let row = cloud.sizes.length - 1; row >= 0; row--) {
        const at = vertexOfRow(row)
        if (at >= 0) rows[at] = row
      }
      rowsOf = { cloud, set, rows }
    }
    return rowsOf.rows[v]
  }
  /** The cube of the snapshot that is shown nearest to a place, with how far it is; row -1 when none is within
   *  `reach` of its own sides. With a normal, only cubes on that side of the model count. Rows that joining added
   *  are no cubes. */
  function cubeNear(place: ArrayLike<number>, normal: ArrayLike<number> | null | undefined, reach: number): { row: number; distance: number } {
    const shown = snapshot.value, cloud = start.value
    let row = -1, least = Infinity
    if (shown && cloud) {
      const cubes = Math.min(cloud.sizes.length, shown.sizes.length), p = shown.points, n = shown.normals
      const [x, y, z] = [place[0], place[1], place[2]]
      for (let i = 0, o = 0; i < cubes; i++, o += 3) {
        const d = (p[o] - x) ** 2 + (p[o + 1] - y) ** 2 + (p[o + 2] - z) ** 2
        if (!(d < least) || d > (reach * shown.sizes[i]) ** 2) continue
        if (normal && !(n[o] * normal[0] + n[o + 1] * normal[1] + n[o + 2] * normal[2] > SAME_SIDE)) continue
        least = d
        row = i
      }
    }
    return { row, distance: Math.sqrt(least) }
  }
  /** Where a point is drawn. */
  function squareOf(at: PointSelection): PointSquare {
    const row = rowOf(at.vertex), shown = snapshot.value
    if (row < 0 || !shown || row >= shown.sizes.length) {
      return { vertex: at.vertex, row: -1, position: at.position, normal: at.normal, axis: null, size: at.spacing }
    }
    const o = row * 3, { points: p, normals: n, axes: a } = shown
    return {
      vertex: at.vertex, row, position: [p[o], p[o + 1], p[o + 2]], normal: [n[o], n[o + 1], n[o + 2]],
      axis: [a[o], a[o + 1], a[o + 2]], size: shown.sizes[row],
    }
  }

  /** The values that are set, by the vertex each is set on, in the order of the list. */
  const pinned = computed(() => {
    void vertices.value
    const byVertex = new Map<number, Stroke[]>()
    if (!finder) return byVertex
    for (const stroke of strokes.value) {
      if (!stroke.single) continue
      const v = finder.nearest(stroke.points, null, SET_REACH)
      if (v < 0) continue
      const list = byVertex.get(v)
      if (list) list.push(stroke)
      else byVertex.set(v, [stroke])
    }
    return byVertex
  })

  /** The point at a place on the model: the one whose square is nearest to it there, on that side of the model. A
   *  vertex with a value set that no point starts on is drawn too, and is found when it is nearer than any square:
   *  so what is set on it can be let go. */
  function pointAt(at: { point: Vec3; normal?: Vec3 } | null): PointSelection | null {
    if (!at || !finder) return null
    const near = cubeNear(at.point, at.normal, SQUARE_REACH)
    let found = near.row >= 0 ? selectionOf(vertexOfRow(near.row)) : null
    let least = found ? near.distance : Infinity
    const shown = snapshot.value
    for (const v of pinned.value.keys()) {
      if (rowOf(v) >= 0) continue
      const bare = selectionOf(v)
      if (!bare) continue
      const d = Math.hypot(bare.position[0] - at.point[0], bare.position[1] - at.point[1], bare.position[2] - at.point[2])
      const within = near.row >= 0 && shown ? shown.sizes[near.row] : 4 * bare.spacing
      if (d < least && d <= within) { least = d; found = bare }
    }
    return found
  }
  function hoverPoint(at: { point: Vec3; normal?: Vec3 } | null): void {
    const found = pointAt(at)
    if (found?.vertex !== pointHover.value?.vertex) pointHover.value = found
  }
  /** Selects the point whose square is at a place on the model, or the point that starts on the vertex with a
   *  number; null selects none. */
  function selectPoint(at: { point: Vec3; normal?: Vec3 } | number | null): void {
    pointDraft.value = []
    point.value = typeof at === 'number' ? selectionOf(at) : pointAt(at)
  }

  /** The mirror images of a point, one for every image that the mirrors give of it. An image is the point that was
   *  set together with this one, when there is such a one: what was set on two points as one step stays theirs,
   *  also when their squares have moved since. Else it is the point whose square lies where the image of this square
   *  is. Where no square lies there the image is left out, and a point on a mirror plane is its own image. A vertex
   *  without a square has the vertices at the images of its own. */
  function partnersOf(selected: PointSelection | null): PointPartner[] {
    const planes = mirror.value, search = finder
    if (!selected || !search || !planes) return []
    let active = 0
    for (let k = 0; k < 3; k++) if (typeof planes[k] === 'number' && Number.isFinite(planes[k])) active |= 1 << k
    const together = new Map<number, number>()             // the axes mirrored across -> the vertex
    for (const stroke of pinned.value.get(selected.vertex) ?? []) {
      const own = groupOf(stroke.id)
      if (!own) continue
      for (const other of strokes.value) {
        const theirs = other.single ? groupOf(other.id) : null
        if (!theirs || theirs.group !== own.group || theirs.flip === own.flip) continue
        const v = search.nearest(other.points, null, SET_REACH)
        if (v >= 0 && v !== selected.vertex) together.set(theirs.flip ^ own.flip, v)
      }
    }
    const square = squareOf(selected), list: PointPartner[] = []
    for (let flip = 1; flip < 8; flip++) {
      if ((flip & active) !== flip) continue
      const signs = signsOf(flip)
      let v = together.get(flip) ?? -1
      if (v < 0 && square.row >= 0) {
        v = vertexOfRow(cubeNear(mirrorPoint(square.position, signs, planes), mirrorVector(square.normal, signs), PARTNER_REACH).row)
      } else if (v < 0) {
        v = search.nearest(mirrorPoint(selected.position, signs, planes), mirrorVector(selected.normal, signs), SET_REACH)
      }
      const at = selectionOf(v)
      if (at && v !== selected.vertex && !list.some(partner => partner.at.vertex === v)) list.push({ at, flip })
    }
    return list
  }
  /** The images are found when a point is selected, when the mirrors or what is set change, and when a run is done:
   *  not while the cubes of a run are on their way, when they are no images of each other yet. */
  function findPartners(): void {
    pointPartners.value = pointMode.value ? partnersOf(point.value) : []
  }

  /** The settings that the vertices depend on, as one value: a change of another setting is no change of it. */
  const gaps = computed(() => `${params.value.fillGaps} ${params.value.gapLength}`)
  let verticesOf = ''            // the model and the settings of the vertices that are held or asked for
  /** The point edit needs the vertices, and so does a brush while values are set on points: it marks them too. */
  const needsVertices = computed(() => pointMode.value || (tool.value !== null && strokes.value.some(stroke => stroke.single)))
  function askVertices(): void {
    if (!needsVertices.value || !source.value) return
    const of = `${model} ${gaps.value}`
    if (of === verticesOf) return                  // they are here, or on their way
    verticesOf = of
    const forModel = model, number = ++verticesAsked
    const job = client.vertices(params.value).then(set => {
      if (forModel !== model || number !== verticesAsked) return
      const was = point.value
      vertices.value = set && markRaw(set)
      finder = set ? new VertexFinder(set) : null
      pointHover.value = null
      // The selected point is the one that starts at the same place, when there still is a vertex there.
      if (was) point.value = selectionOf(finder ? finder.nearest(was.position, was.normal, START_REACH) : -1)
    }, reason => {
      if (verticesOf === of) verticesOf = ''       // the next time they are asked for again
      if (forModel === model) error.value = `The vertices could not be read: ${messageOf(reason)}`
    })
    pointJob = Promise.all([pointJob, job]).then(() => undefined)
  }
  // A watch of several sources with a shallow one among them is called whenever one of them is touched, changed or
  // not: askVertices itself tells what it has from what is asked.
  watch([source, needsVertices, gaps], askVertices)
  watch(pointMode, on => {
    if (on) return
    pointDraft.value = []
    pointHover.value = null
  }, { flush: 'sync' })
  // Synchronous: a value that is set right after a point is selected is set on its images too.
  watch([point, mirror, strokes, vertices, pointMode, status], findPartners, { flush: 'sync' })

  function askPointValues(): void {
    const at = point.value
    if (!at || !source.value) {
      valuesAsked++
      pointValues.value = null
      return
    }
    const forModel = model, number = ++valuesAsked
    const job = client.paintAt(params.value, { strokes: [...strokes.value] }, at.position).then(values => {
      if (forModel === model && number === valuesAsked) pointValues.value = values
    }, reason => {
      if (forModel === model) error.value = `The values of the point could not be read: ${messageOf(reason)}`
    })
    pointJob = Promise.all([pointJob, job]).then(() => undefined)
  }
  watch([point, strokes], askPointValues)

  /** Resolves when the vertices and the values of the selected point are those of the store as it is. */
  async function pointSettled(): Promise<void> {
    let job: Promise<void>
    do {
      await nextTick()
      job = pointJob
      await job
    } while (job !== pointJob)
  }

  let setMade = 0
  /** The strokes that set one value of the selected point, and of its images. `amount` is the value: -1 to 1 for
   *  density and magnetism; for a direction how firmly it holds, 0 to 1, and `angle` says which way, in degrees.
   *  Each is a value on the vertex that its point starts on. Their names say that they were set together, and
   *  across which mirrors each is the image of the first. */
  function pointStrokes(kind: PointKind, amount: number, angle = 0): Stroke[] {
    const selected = point.value
    if (!selected || !Number.isFinite(amount) || !Number.isFinite(angle)) return []
    const value = Math.min(1, Math.max(kind === 'direction' ? 0 : -1, amount))
    let group: number
    do group = ++setMade
    while (strokes.value.some(stroke => groupOf(stroke.id)?.group === group))
    const one = (at: PointSelection, flip: number): Stroke => {
      const points: number[] = [...at.position]
      if (kind === 'direction') {
        // The direction as the selected point has it, mirrored with the point: a second place that it runs to.
        const way = mirrorVector(directionAt(selected.normal, angle), signsOf(flip))
        points.push(...at.position.map((x, k) => x + way[k] * at.spacing))
      }
      return { id: flip ? `set-${group}m${flip}` : `set-${group}`, kind, points, radius: 0, amount: value, single: true }
    }
    return [one(selected, 0), ...pointPartners.value.map(partner => one(partner.at, partner.flip))]
  }
  /** Shows a value of the selected point as it would be, without setting it: for a slider that is being dragged. */
  function draftPoint(kind: PointKind, amount: number, angle = 0): void {
    pointKind.value = kind
    pointDraft.value = pointStrokes(kind, amount, angle)
  }
  /** Sets a value of the selected point, and of its mirror images: one step. */
  function setPoint(kind: PointKind, amount: number, angle = 0): void {
    const list = pointStrokes(kind, amount, angle)
    pointKind.value = kind
    pointDraft.value = []
    addStrokes(list)
  }
  /** Lets go of what is set of one kind on the selected point and on its images: they have what is painted there
   *  again. One step. */
  function resetPoint(kind: PointKind): void {
    const selected = point.value, search = finder
    pointKind.value = kind
    pointDraft.value = []
    if (!selected || !search) return
    const images = new Set([selected.vertex, ...pointPartners.value.map(partner => partner.at.vertex)])
    const next = strokes.value.filter(stroke => !(stroke.single && stroke.kind === kind
      && images.has(search.nearest(stroke.points, null, SET_REACH))))
    if (next.length < strokes.value.length) replaceStrokes(next)
  }
  function showPointKind(kind: PointKind): void {
    pointKind.value = kind
  }

  /** The points that have a value of the shown kind set on them, with that value, each where its square is drawn:
   *  the last one set counts, and what is being set counts last. The shown kind is that of the brush in the hand, or
   *  of the point edit; with neither there are none. */
  const pointMarks = computed<PointMark[]>(() => {
    const set = vertices.value, kind = paintKind.value
    if (!kind || !set || !finder) return []
    const marks = new Map<number, PointMark>()
    for (const stroke of [...strokes.value, ...pointDraft.value]) {
      if (!stroke.single || stroke.kind !== kind) continue
      const at = selectionOf(finder.nearest(stroke.points, null, SET_REACH))
      if (!at) continue
      const p = stroke.points
      const way: Vec3 | null = kind === 'direction' && p.length >= 6 && stroke.amount > 0
        ? [p[3] - p[0], p[4] - p[1], p[5] - p[2]] : null
      const length = way ? Math.hypot(way[0], way[1], way[2]) : 0
      marks.delete(at.vertex)
      marks.set(at.vertex, {
        ...squareOf(at), amount: stroke.amount,
        direction: way && length > 0 ? [way[0] / length, way[1] / length, way[2] / length] : null,
      })
    }
    return [...marks.values()]
  })
  /** The mirror images of the selected point, without the point itself. */
  const pointMirrored = computed<PointSelection[]>(() => pointPartners.value.map(partner => partner.at))
  /** What is ringed on the model: the point under the pointer, the selected one and its images, each where its
   *  square is in the snapshot that is shown. */
  const pointShown = computed<PointShown>(() => {
    void vertices.value
    if (!pointMode.value) return NOTHING_SHOWN
    return {
      hover: pointHover.value && squareOf(pointHover.value), selected: point.value && squareOf(point.value),
      mirrored: pointPartners.value.map(partner => squareOf(partner.at)),
    }
  })
  /** Whether a point of the cloud starts on the vertex of the selected one in the run that is shown: it does not
   *  after its density was set to take it away. null when there is no run, or nothing selected. */
  const pointStarts = computed<boolean | null>(() => {
    const at = point.value
    void vertices.value
    return at && start.value ? rowOf(at.vertex) >= 0 : null
  })
  /** The angle of the direction that the selected point has, in degrees from 0 up to 90; 0 when it has none. */
  const pointAngle = computed(() => {
    const at = point.value, values = pointValues.value
    return at && values && values.firmness > 0 ? angleOf(at.normal, values.direction) : 0
  })

  /** What belongs to the model that is leaving: the strokes lie on its surface. */
  function forgetModel(): void {
    model++
    surfaceAsked = false
    paintSurface.value = null
    paintValues.value = null
    snapshot.value = null
    stats.value = null
    start.value = null
    result.value = null
    resultStats.value = null
    strokeInHand.value = null
    before.value = []
    after.value = []
    strokes.value = []
    verticesAsked++
    valuesAsked++
    verticesOf = ''
    vertices.value = null
    finder = null
    rowsOf = null
    point.value = null
    pointHover.value = null
    pointValues.value = null
    pointDraft.value = []
  }

  // ---- Running -------------------------------------------------------------------------------------------------
  let timer: ReturnType<typeof setTimeout> | undefined
  let runToken = 0
  let latestRun: Promise<Stats> | null = null      // null while a load has taken the place of the last run

  function onProgress(stage: string, fraction: number): void {
    progress.stage = stage
    progress.fraction = Math.min(1, Math.max(0, fraction))
  }

  /** Runs now, in place of the run in flight. Resolves with the final stats; when a later run takes the place of this
   *  one, with the stats of that run. It is a whole run: every cube starts on its vertex again. With `incremental`
   *  it builds on the last run that came to its end, and simulates only the cubes where something changed since
   *  (the engine makes it a whole run where it cannot): that is how the run after a change starts by itself. */
  function run(incremental = false): Promise<Stats> {
    clearTimeout(timer)
    if (!source.value) return Promise.reject(new Error('Load a model first.'))
    if (status.value === 'loading') return Promise.reject(new Error('A model is being loaded.'))
    latestRun = startRun(++runToken, incremental)
    return latestRun
  }

  async function startRun(token: number, incremental: boolean): Promise<Stats> {
    status.value = 'running'
    error.value = null
    progress.pass = 0
    onProgress('Starting', 0)
    try {
      const planes = cloudMirror.value
      const guides = planes ? { strokes: [...strokes.value], mirror: planes } : { strokes: [...strokes.value] }
      const final = await client.run(params.value, guides, {
        onProgress,
        onSnapshot(pass, last, mesh, passStats) {
          const cloud = markRaw(mesh)
          progress.pass = pass
          // `start` is the cloud on its vertices. In an incremental run the cubes that are kept lie at rest in
          // snapshot 0, and the snapshot says where each cube started.
          if (pass === 0) start.value = mesh.starts ? markRaw({ ...mesh, points: mesh.starts }) : cloud
          if (last && cloud.quads.length > 0) {
            result.value = cloud
            resultStats.value = passStats
          }
          snapshot.value = cloud
          stats.value = passStats
        },
      }, { incremental })
      if (token === runToken) {
        if (status.value === 'running') {        // not when a new model is being read meanwhile
          status.value = 'done'
          onProgress('', final ? 1 : 0)
        }
        if (final) return final
        throw new Error('The run was cancelled.')
      }
    } catch (reason) {
      if (token === runToken) {
        if (status.value === 'running') {
          status.value = 'error'
          error.value = messageOf(reason)
        }
        throw reason
      }
    }
    if (latestRun) return latestRun
    throw new Error('The run was cancelled: another model was loaded.')
  }

  /** For callers that show the outcome through `status` and `error` only. */
  function runQuietly(incremental = false): void {
    run(incremental).catch(() => undefined)
  }

  function cancel(): void {
    clearTimeout(timer)
    client.cancel()
  }

  /** The run that follows a change by itself, after `delay` ms without another one. It is an incremental run: what
   *  the change did not reach stays as it came to rest. */
  function scheduleRun(delay: number = RUN_DELAY): void {
    clearTimeout(timer)
    if (!autoRun.value || !source.value || status.value === 'loading') return
    timer = setTimeout(() => runQuietly(true), delay)
  }

  // Synchronous, so that a run() right after a change clears the timer that the change has set.
  watch(params, () => scheduleRun(), { deep: 1, flush: 'sync' })
  watch(strokes, () => scheduleRun(STROKE_DELAY), { flush: 'sync' })
  watch(cloudPlanes, () => scheduleRun(), { flush: 'sync' })
  watch(autoRun, on => {
    writeStorage(AUTO_KEY, String(on))
    if (on) scheduleRun()
    else clearTimeout(timer)
  }, { flush: 'sync' })
  watch(params, value => writeStorage(PARAMS_KEY, JSON.stringify(value)), { deep: true })

  // ---- Loading -------------------------------------------------------------------------------------------------
  let loadToken = 0

  /** Shows the model `read` returns. When reading fails, the model before it stays, and `error` says why. */
  async function load(read: () => SourceInput | Promise<SourceInput>): Promise<SourceInfo> {
    clearTimeout(timer)
    const token = ++loadToken
    const superseded = (): Error => new Error('Another model was loaded instead.')
    status.value = 'loading'
    error.value = null
    progress.pass = 0
    onProgress('Reading the file', 0)
    let handedOver = false
    try {
      await new Promise(resolve => setTimeout(resolve))        // lets the page show that it is busy
      const input = await read()
      if (token !== loadToken) throw superseded()
      const { name, positions, indices } = input
      const visible: SourceInput = { name, positions: positions.slice(), indices: indices.slice() }
      handedOver = true
      runToken++
      latestRun = null
      const info = await client.loadSource(input, (stage, fraction) => {
        if (token === loadToken) onProgress(stage, fraction)
      })
      if (token !== loadToken) throw superseded()
      forgetModel()
      sourceMesh.value = markRaw(visible)
      source.value = markRaw(info)
      status.value = 'done'
      onProgress('', 0)
      if (autoRun.value) runQuietly()
      return info
    } catch (reason) {
      if (token === loadToken) {
        status.value = 'error'
        error.value = messageOf(reason)
        if (handedOver) {                      // the worker has let go of the old model
          source.value = null
          sourceMesh.value = null
          forgetModel()
        }
      }
      throw reason
    }
  }

  const loadFiles = (files: readonly File[]): Promise<SourceInfo> => load(() => loadModelFiles(files))

  function loadSample(name: string): Promise<SourceInfo> {
    return load(() => {
      if (!Object.hasOwn(TEST_MESHES, name)) throw new Error(`There is no sample called "${name}".`)
      return TEST_MESHES[name as SampleName]()
    })
  }

  // ---- Export --------------------------------------------------------------------------------------------------
  const exportObj = (): Promise<string> => client.exportObj()

  // An interactive edit goes here as an action of its own: at most one message in flight, and the patch that comes
  // back is applied to `snapshot` in place.

  function dismissError(): void {
    error.value = null
    if (status.value === 'error') status.value = source.value ? 'done' : 'empty'
  }

  return {
    source, sourceMesh, status, error, progress, snapshot, stats, start, result, resultStats, params, autoRun,
    strokes, canUndo, canRedo, tool, brush, strokeInHand, paintSurface, paintValues, paintKind,
    symmetry, mirror, mirrorCloud, cloudMirror, pointMode, pointKind, vertices, point, pointHover, pointValues,
    pointDraft, pointMarks, pointMirrored, pointShown, pointStarts, pointAngle,
    setParams, resetParams, setStrokes, addStroke, addStrokes, clearStrokes, undo, redo,
    brushTool, clearBrush, setTool, setBrush, setStrokeInHand, paintSettled, setSymmetry, setMirrorCloud,
    hoverPoint, selectPoint, draftPoint, setPoint, resetPoint, showPointKind, pointSettled,
    run, runQuietly, cancel, loadFiles, loadSample, exportObj, dismissError,
  }
})

export type AppStore = ReturnType<typeof useAppStore>

/** How things are shown. None of it reaches the engine. */
export interface ViewSettings {
  // The original mesh: the model that was loaded.
  original: boolean          // off: nothing of it is drawn, whatever the three below say
  source: boolean            // its faces
  sourceEdges: boolean       // the edges of its triangles
  sourceSmooth: boolean      // shaded smooth, except across hard edges; else flat
  // The fluid mesh: the cloud, and the quads that it becomes.
  fluid: boolean             // off: nothing of it is drawn, whatever those below say
  quads: boolean             // the faces of the quads
  edges: boolean             // their edges
  smooth: boolean            // shaded smooth, except across hard edges; else flat
  cloud: boolean             // the cubes
  cubesWhenDone: boolean     // the cubes also once there are quads; else they make way for the mesh
  kept: boolean              // the last result, dimmed, while a new run streams
  // Over both.
  paint: boolean             // what is painted of the selected brush's kind
  mirror: boolean            // the planes of the mirrors
  seams: boolean             // the seams and flows
}

export const DEFAULT_VIEW: Readonly<ViewSettings> = {
  original: true, source: true, sourceEdges: false, sourceSmooth: false,
  fluid: true, quads: true, edges: true, smooth: false, cloud: true, cubesWhenDone: false, kept: true,
  paint: true, mirror: true, seams: true,
}

export const useViewStore = defineStore('view', () => {
  const settings = reactive<ViewSettings>({ ...DEFAULT_VIEW })
  try {
    const stored: unknown = JSON.parse(readStorage(VIEW_KEY) ?? '{}')
    for (const [key, value] of Object.entries(stored ?? {})) {
      if (key in settings && typeof value === typeof settings[key as keyof ViewSettings]) {
        Object.assign(settings, { [key]: value })
      }
    }
  } catch { /* damaged storage: the defaults */ }
  watch(settings, value => writeStorage(VIEW_KEY, JSON.stringify(value)))
  return { settings }
})
