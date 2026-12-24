// The state of the app: the model, the parameters, the strokes and the brush that lays them, what is painted, the
// vertex that is selected for the point edit, and the result as it streams in.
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
import { BRUSHES, BRUSH_LIMITS } from './tools/brush'
import { POINT_TOOL, SET_REACH, angleOf, directionAt } from './tools/point'
import { activateTool, activeTool } from './tools/registry'
import { AXES, imagesOf, mirrorOf, mirrorPoint, mirrorVector, parseSymmetry } from './tools/symmetry'
import type { Symmetry } from './tools/symmetry'
import { VertexFinder } from './tools/vertexFinder'

export type Status = 'empty' | 'loading' | 'running' | 'done' | 'error'

export const RUN_DELAY = 250   // ms of quiet after a change before the engine runs again
const PARAMS_KEY = 'fpcr.params', VIEW_KEY = 'fpcr.view', AUTO_KEY = 'fpcr.autoRun', BRUSH_KEY = 'fpcr.brush'
const SYMMETRY_KEY = 'fpcr.symmetry'

/** The vertex that is selected for the point edit, or the one under the pointer. */
export interface PointSelection {
  vertex: number             // of store.vertices
  position: Vec3
  normal: Vec3
  spacing: number            // how far apart the vertices are there, model units
  filled: boolean            // put into a long gap; else a vertex of the model
}

/** A value that is set on a vertex, as the viewport marks it. */
export interface PointMark {
  vertex: number
  position: Vec3
  normal: Vec3
  spacing: number
  amount: number             // density, magnetism: -1 to 1. Direction: how firmly it holds, 0 to 1
  direction: Vec3 | null     // of a direction that is set: a unit tangent
}

/** The brush in the hand: how wide it is, in percent of the model's diagonal, and how much one stroke lays on. */
export interface Brush { radius: number; strength: number }

export { BRUSH_LIMITS }

export const PAINT_KINDS: readonly PaintKind[] = Object.values(BRUSHES).map(brush => brush.kind)
const paintKindOf = (id: string): PaintKind | null => PAINT_KINDS.find(kind => kind === id) ?? null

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
  /** The selected brush; null for none: the mouse turns the view. It goes together with the tool of the bar. */
  const tool = ref<PaintKind | null>(paintKindOf(activeTool.value.id))
  const brush = reactive<Brush>(parseBrush(readStorage(BRUSH_KEY)))
  /** The stroke that is being drawn: it is painted as if it were the last of the list, and belongs to no run. */
  const strokeInHand = shallowRef<Stroke | null>(null)
  /** A value of the selected vertex that is being set, while its slider is dragged: shown as if it were set, and
   *  part of no run. */
  const pointDraft = shallowRef<readonly Stroke[]>([])

  function setTool(next: PaintKind | null): void {
    tool.value = next
  }
  function setBrush(partial: Partial<Brush>): void {
    if (partial.radius !== undefined) brush.radius = brushValue('radius', partial.radius, brush.radius)
    if (partial.strength !== undefined) brush.strength = brushValue('strength', partial.strength, brush.strength)
  }
  function setStrokeInHand(stroke: Stroke | null): void {
    strokeInHand.value = stroke
  }

  /** The point edit is on: a click selects a vertex. It is a tool of the bar, and no brush. */
  const pointMode = computed(() => activeTool.value.id === POINT_TOOL)
  /** The brush whose value the point edit shows on the model: the one that was last looked at or changed. */
  const pointKind = ref<PaintKind>('density')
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
  /** Which mirrors are on. Strokes and values set on a vertex are laid on every image. */
  const symmetry = reactive<Symmetry>(parseSymmetry(readStorage(SYMMETRY_KEY)))
  /** The planes of the mirrors that are on, through the middle of the model's box; undefined when none is. */
  const mirror = computed<Mirror | undefined>(() => mirrorOf(symmetry, source.value))

  function setSymmetry(partial: Partial<Symmetry>): void {
    for (const axis of AXES) if (typeof partial[axis] === 'boolean') symmetry[axis] = partial[axis]
  }
  watch(symmetry, value => writeStorage(SYMMETRY_KEY, JSON.stringify(value)), { flush: 'sync' })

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
  /** The vertices that can be selected: those the cloud may start on with the settings of the long gaps. Asked for
   *  when the point edit is first used, and again when those settings change. */
  const vertices = shallowRef<VertexSet | null>(null)
  let finder: VertexFinder | null = null           // over `vertices`
  /** The selected vertex, and the one under the pointer. */
  const point = shallowRef<PointSelection | null>(null)
  const pointHover = shallowRef<PointSelection | null>(null)
  /** The values of the selected vertex, as the engine reads them from the strokes in the store. */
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
  /** The vertex at a place on the model: the nearest one on that side of it. */
  function vertexAt(at: { point: Vec3; normal?: Vec3 } | null): PointSelection | null {
    return at && finder ? selectionOf(finder.nearest(at.point, at.normal)) : null
  }
  function hoverPoint(at: { point: Vec3; normal?: Vec3 } | null): void {
    const found = vertexAt(at)
    if (found?.vertex !== pointHover.value?.vertex) pointHover.value = found
  }
  /** Selects the vertex at a place on the model, or the vertex with a number; null selects none. */
  function selectPoint(at: { point: Vec3; normal?: Vec3 } | number | null): void {
    pointDraft.value = []
    point.value = typeof at === 'number' ? selectionOf(at) : vertexAt(at)
  }

  /** The settings that the vertices depend on, as one value: a change of another setting is no change of it. */
  const gaps = computed(() => `${params.value.fillGaps} ${params.value.gapLength}`)
  let verticesOf = ''            // the model and the settings of the vertices that are held or asked for
  function askVertices(): void {
    if (!pointMode.value || !source.value) return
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
      // The selected vertex is the one at the same place, when there still is one.
      if (was) point.value = selectionOf(finder ? finder.nearest(was.position, was.normal, 1e-3) : -1)
    }, reason => {
      if (verticesOf === of) verticesOf = ''       // the next time they are asked for again
      if (forModel === model) error.value = `The vertices could not be read: ${messageOf(reason)}`
    })
    pointJob = Promise.all([pointJob, job]).then(() => undefined)
  }
  // A watch of several sources with a shallow one among them is called whenever one of them is touched, changed or
  // not: askVertices itself tells what it has from what is asked.
  watch([source, pointMode, gaps], askVertices)
  watch(pointMode, on => {
    if (on) return
    pointDraft.value = []
    pointHover.value = null
  }, { flush: 'sync' })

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
      if (forModel === model) error.value = `The values of the vertex could not be read: ${messageOf(reason)}`
    })
    pointJob = Promise.all([pointJob, job]).then(() => undefined)
  }
  watch([point, strokes], askPointValues)

  /** Resolves when the vertices and the values of the selected one are those of the store as it is. */
  async function pointSettled(): Promise<void> {
    let job: Promise<void>
    do {
      await nextTick()
      job = pointJob
      await job
    } while (job !== pointJob)
  }

  /** The selected vertex and its mirror images: the vertices that an edit of it changes. An image that lies on no
   *  vertex is left out, and a vertex on a mirror plane is its own image. */
  function pointImages(): { at: PointSelection; signs: Vec3 }[] {
    const selected = point.value
    if (!selected || !finder) return []
    const planes = mirror.value, list: { at: PointSelection; signs: Vec3 }[] = []
    for (const signs of imagesOf(planes)) {
      const own = signs.every(sign => sign > 0)
      const v = own ? selected.vertex
        : finder.nearest(mirrorPoint(selected.position, signs, planes), mirrorVector(selected.normal, signs), SET_REACH)
      const at = selectionOf(v)
      if (at && !list.some(image => image.at.vertex === v)) list.push({ at, signs })
    }
    return list
  }

  let setMade = 0
  /** The strokes that set one value of the selected vertex, and of its images. `amount` is the value: -1 to 1 for
   *  density and magnetism; for a direction how firmly it holds, 0 to 1, and `angle` says which way, in degrees. */
  function pointStrokes(kind: PaintKind, amount: number, angle = 0): Stroke[] {
    const selected = point.value
    if (!selected || !Number.isFinite(amount) || !Number.isFinite(angle)) return []
    const value = Math.min(1, Math.max(kind === 'direction' ? 0 : -1, amount))
    return pointImages().map(({ at, signs }) => {
      const points: number[] = [...at.position]
      if (kind === 'direction') {
        // The direction as the selected vertex has it, mirrored with the vertex: a second place that it runs to.
        const way = mirrorVector(directionAt(selected.normal, angle), signs)
        points.push(...at.position.map((x, k) => x + way[k] * at.spacing))
      }
      let id: string
      do id = `set-${++setMade}`
      while (strokes.value.some(stroke => stroke.id === id))
      return { id, kind, points, radius: 0, amount: value, single: true }
    })
  }
  /** Shows a value of the selected vertex as it would be, without setting it: for a slider that is being dragged. */
  function draftPoint(kind: PaintKind, amount: number, angle = 0): void {
    pointKind.value = kind
    pointDraft.value = pointStrokes(kind, amount, angle)
  }
  /** Sets a value of the selected vertex, and of its mirror images: one step. */
  function setPoint(kind: PaintKind, amount: number, angle = 0): void {
    const list = pointStrokes(kind, amount, angle)
    pointKind.value = kind
    pointDraft.value = []
    addStrokes(list)
  }
  /** Lets go of what is set of one kind on the selected vertex and on its images: they have what is painted there
   *  again. One step. */
  function resetPoint(kind: PaintKind): void {
    const images = new Set(pointImages().map(image => image.at.vertex)), search = finder
    pointKind.value = kind
    pointDraft.value = []
    if (!search || images.size === 0) return
    const next = strokes.value.filter(stroke => !(stroke.single && stroke.kind === kind
      && images.has(search.nearest(stroke.points, null, SET_REACH))))
    if (next.length < strokes.value.length) replaceStrokes(next)
  }
  function showPointKind(kind: PaintKind): void {
    pointKind.value = kind
  }

  /** The vertices that have a value of the shown kind set on them, with that value: the last one set counts, and
   *  what is being set counts last. Empty outside the point edit. */
  const pointMarks = computed<PointMark[]>(() => {
    const set = vertices.value, kind = pointKind.value
    if (!pointMode.value || !set || !finder) return []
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
        vertex: at.vertex, position: at.position, normal: at.normal, spacing: at.spacing, amount: stroke.amount,
        direction: way && length > 0 ? [way[0] / length, way[1] / length, way[2] / length] : null,
      })
    }
    return [...marks.values()]
  })
  /** The mirror images of the selected vertex, without the vertex itself. */
  const pointMirrored = computed<PointSelection[]>(() => {
    void vertices.value
    return pointMode.value && point.value ? pointImages().slice(1).map(image => image.at) : []
  })
  /** Whether a point of the cloud starts on the selected vertex in the run that is shown; null when there is no
   *  run, or no vertex. */
  const pointStarts = computed<boolean | null>(() => {
    const at = point.value, cloud = start.value
    if (!at || !cloud) return null
    const p = cloud.points, [x, y, z] = at.position.map(Math.fround)
    for (let i = 0; i < p.length; i += 3) if (p[i] === x && p[i + 1] === y && p[i + 2] === z) return true
    return false
  })
  /** The angle of the direction that the selected vertex has, in degrees from 0 up to 90; 0 when it has none. */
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
   *  one, with the stats of that run. */
  function run(): Promise<Stats> {
    clearTimeout(timer)
    if (!source.value) return Promise.reject(new Error('Load a model first.'))
    if (status.value === 'loading') return Promise.reject(new Error('A model is being loaded.'))
    latestRun = startRun(++runToken)
    return latestRun
  }

  async function startRun(token: number): Promise<Stats> {
    status.value = 'running'
    error.value = null
    progress.pass = 0
    onProgress('Starting', 0)
    try {
      const final = await client.run(params.value, { strokes: [...strokes.value] }, {
        onProgress,
        onSnapshot(pass, last, mesh, passStats) {
          const cloud = markRaw(mesh)
          progress.pass = pass
          if (pass === 0) start.value = cloud
          if (last && cloud.quads.length > 0) {
            result.value = cloud
            resultStats.value = passStats
          }
          snapshot.value = cloud
          stats.value = passStats
        },
      })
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
  function runQuietly(): void {
    run().catch(() => undefined)
  }

  function cancel(): void {
    clearTimeout(timer)
    client.cancel()
  }

  function scheduleRun(): void {
    clearTimeout(timer)
    if (!autoRun.value || !source.value || status.value === 'loading') return
    timer = setTimeout(runQuietly, RUN_DELAY)
  }

  // Synchronous, so that a run() right after a change clears the timer that the change has set.
  watch([params, strokes], scheduleRun, { deep: 1, flush: 'sync' })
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
    symmetry, mirror, pointMode, pointKind, vertices, point, pointHover, pointValues, pointDraft, pointMarks,
    pointMirrored, pointStarts, pointAngle,
    setParams, resetParams, setStrokes, addStroke, addStrokes, clearStrokes, undo, redo,
    setTool, setBrush, setStrokeInHand, paintSettled, setSymmetry,
    hoverPoint, selectPoint, draftPoint, setPoint, resetPoint, showPointKind, pointSettled,
    run, runQuietly, cancel, loadFiles, loadSample, exportObj, dismissError,
  }
})

export type AppStore = ReturnType<typeof useAppStore>

/** How things are shown. None of it reaches the engine. */
export interface ViewSettings {
  source: boolean
  cloud: boolean             // the cubes
  quads: boolean
  paint: boolean             // what is painted of the selected brush's kind
}

export const useViewStore = defineStore('view', () => {
  const settings = reactive<ViewSettings>({ source: true, cloud: true, quads: true, paint: true })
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
