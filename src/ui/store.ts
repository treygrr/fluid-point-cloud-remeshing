// The state of the app: the model, the settings, the fluid as it streams in, and the mesh that is rebuilt from it.
import { defineStore } from 'pinia'
import { computed, markRaw, reactive, ref, shallowRef, watch } from 'vue'
import { DEFAULT_BAKE } from '../engine/bake/types'
import type { Baked, BakeSettings, MapKind } from '../engine/bake/types'
import { makeParams } from '../engine/defaults'
import { TEST_MESHES } from '../engine/testmeshes'
import type { SampleName } from '../engine/testmeshes'
import type { BrushEvent, Brushed, Loop, Mirror, Params, Snapshot, SourceInfo, SourceInput, Stats } from '../engine/types'
import { EngineClient } from '../worker/client'
import { findFace } from './face/findFace'
import { curve, evenOut } from './face/outlines'
import type { FaceLoop, FacePart } from './face/outlines'
import { loadModelFiles } from './io/loadFile'
import type { LoadedModel } from './io/loadFile'
import { addPictures as placePictures, isPicture } from './io/paint'
import type { PaintPlan } from './io/paint'
import { at, infoOf } from './steps'
import type { Step, ViewName } from './steps'
import { showsPaint } from './viewport/painted'
import type { Coat } from './viewport/painted'
import { mergeParams, parseParams } from './params'

/** What the app is doing. An error is no state of its own: it is a message, and what was there before it is still there. */
export type Status = 'empty' | 'loading' | 'running' | 'rebuilding' | 'baking' | 'done'
/** How the rebuilt mesh is shown once it is baked: as it is, with all its maps, or one of them. */
export type Look = 'plain' | 'all' | MapKind

export const RUN_DELAY = 250   // ms of quiet after a change of the settings before the engine runs again
const PARAMS_KEY = 'fpcr.params', VIEW_KEY = 'fpcr.spheres.view', AUTO_KEY = 'fpcr.autoRun', BRUSH_KEY = 'fpcr.brush', BAKE_KEY = 'fpcr.bake'

function storedBake(): BakeSettings {
  const settings: BakeSettings = { ...DEFAULT_BAKE }
  try {
    for (const [key, value] of Object.entries((JSON.parse(readStorage(BAKE_KEY) ?? '{}') ?? {}) as object)) {
      if (key in settings && typeof value === typeof settings[key as keyof BakeSettings]) Object.assign(settings, { [key]: value })
    }
  } catch { /* damaged storage: the defaults */ }
  return settings
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function writeStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value) } catch { /* private mode: the settings last as long as the page */ }
}

export const useAppStore = defineStore('app', () => {
  const client = new EngineClient()

  const source = shallowRef<SourceInfo | null>(null)
  /** The model as shown in the viewport: the page's own copy, never handed to the worker. */
  const sourceMesh = shallowRef<SourceInput | null>(null)

  const status = ref<Status>('empty')
  const error = ref<string | null>(null)
  /** Something did not work: says why, and leaves the app ready to go on with what it has. */
  function failed(reason: unknown): void {
    status.value = source.value ? 'done' : 'empty'
    error.value = messageOf(reason)
    onProgress('', 0)
  }
  const progress = reactive({ stage: '', fraction: 0, pass: 0 })

  /** The spheres: replaced by every streamed snapshot. */
  const fluid = shallowRef<Snapshot | null>(null)
  const stats = shallowRef<Stats | null>(null)
  /** The fluid is at rest: there is something to rebuild from. */
  const settled = ref(false)
  /** The mesh that was rebuilt from the fluid shown; null until it is rebuilt, and again when a new run starts. */
  const mesh = shallowRef<Snapshot | null>(null)

  /** The maps that were baked onto the mesh shown; null until they are, and again when the mesh is another. */
  const baked = shallowRef<Baked | null>(null)
  const look = ref<Look>('all')
  const bakeSettings = ref<BakeSettings>(storedBake())
  watch(bakeSettings, value => writeStorage(BAKE_KEY, JSON.stringify(value)), { deep: true })
  /** What the model is painted with; null when its file has no texture places and no colours. */
  const paint = shallowRef<PaintPlan | null>(null)
  const hasTexturePlaces = ref(false)
  /** The same for the viewport; null when there is nothing of it to see. */
  const coat = shallowRef<Coat | null>(null)
  let wholeCoat: Coat | null = null
  function putOn(next: Coat | null): void {
    wholeCoat = next && markRaw(next)
    coat.value = wholeCoat && showsPaint(wholeCoat) ? wholeCoat : null
  }
  /** What the user should know about the model, though it is no error. */
  const notice = ref<string | null>(null)
  function noteMissing(name: string, plan: PaintPlan): void {
    const missing = plan.slots.filter(slot => !slot.ready).length, them = missing === 1 ? 'it' : 'them'
    const phone = matchMedia('(pointer: coarse)').matches            // nothing can be dropped there
    const how = !phone && /\.fbx$/i.test(name) ? ` In Blender, export with Path Mode on Copy and the box button next to it (Embed Textures) on.` : ''
    notice.value = missing > 0 ? `"${name}" only names its ${missing === 1 ? 'texture' : `${missing} textures`}: the ${missing === 1 ? 'picture is' : 'pictures are'} not in the file.${how} ${phone ? `Add ${them} in the settings of Open.` : `Or drop ${them} here.`}` : null
  }
  watch(mesh, () => { baked.value = null })

  const params = ref<Params>(parseParams(readStorage(PARAMS_KEY)))
  const autoRun = ref(readStorage(AUTO_KEY) !== 'false')

  function setParams(partial: Partial<Params>): void {
    params.value = mergeParams(params.value, partial)
  }
  function resetParams(): void {
    params.value = makeParams()
  }

  function onProgress(stage: string, fraction: number): void {
    progress.stage = stage
    progress.fraction = fraction
  }

  /** The step that is worked on. What the later ones make is not there yet. */
  const step = ref<Step>('open')

  /** How many brush strokes can be taken back, and done again. */
  const undoCount = ref(0), redoCount = ref(0)
  /** The fluid can be brushed: it is at rest, and nothing has been made from it. */
  const canBrush = computed(() => settled.value && status.value === 'done' && (step.value === 'fluid' || step.value === 'face'))
  let stroking = false
  /** The strokes that the fluid has had, and those that were taken back, to make them again on another fluid. */
  type Strokes = { done: BrushEvent[][]; undone: BrushEvent[][] }
  let strokes: Strokes = { done: [], undone: [] }, making: BrushEvent[] | null = null
  const strokeCount = ref(0)

  function forgetStrokes(): void {
    stroking = false
    strokes = { done: [], undone: [] }
    making = null
    undoCount.value = redoCount.value = strokeCount.value = 0
  }

  function forgetModel(): void {
    fluid.value = null
    stats.value = null
    mesh.value = null
    settled.value = false
    ranWith.value = null
    applied.value = null
    forgetStrokes()
  }

  // ---- Symmetry, and the loops of a face ------------------------------------------------------------------------

  /** A model was opened, and the user is asked whether it should be symmetrical. Nothing is made before that. */
  const asking = ref(false)
  /** The plane that the model is made the same on both sides of; null while symmetry is off. */
  const mirror = shallowRef<Mirror | null>(null)
  /** The plane that is chosen, whether it is in use or not. */
  const plane = ref<Mirror>({ axis: 0, at: 0, side: 1 })
  /** Chooses the plane across an axis, where the model is most alike on both sides, or the side that is kept. */
  function choosePlane({ axis = plane.value.axis, side = plane.value.side }: { axis?: 0 | 1 | 2; side?: 1 | -1 }): void {
    const guess = source.value?.symmetry?.find(g => g.axis === axis)
    if (guess) plane.value = { axis, at: guess.at, side }
  }

  const face = ref<'unasked' | 'looking' | 'found' | 'none'>('unasked')
  const loops = shallowRef<FaceLoop[]>([])
  const loopParts = reactive<Record<FacePart, boolean>>({ eyes: true, mouth: true, nose: true, ears: true })
  /** The part that a loop is laid around next, where the user presses on the model; null while none is. */
  const placing = ref<FacePart | null>(null)
  /** The points of the loops can be dragged in the viewport. */
  const adjusting = computed(() => step.value === 'face' && status.value === 'done' && loops.value.length > 0)
  const loopsUsed = computed(() => (['eyes', 'mouth', 'nose', 'ears'] as const).flatMap(part => (loopParts[part] ? loops.value.filter(l => l.part === part) : [])))
  /** The loops that the fluid shown goes along; null while it is the one from before the first of them. */
  const applied = shallowRef<FaceLoop[] | null>(null)
  /** The loops as they were before each change by the user, and those that were taken back. Of each: how many strokes the
   *  fluid had then, so that both kinds are taken back in the order in which they were made. */
  type LoopsBefore = { loops: FaceLoop[]; strokes: number }
  const loopsPast = shallowRef<LoopsBefore[]>([]), loopsNext = shallowRef<LoopsBefore[]>([])
  /** The user has moved or laid a loop: it would not be found again as it is. */
  const loopsTouched = computed(() => loopsPast.value.length > 0 && (loops.value.length > 0 || face.value === 'found'))
  /** Called before the user changes the loops, once for all of a drag. */
  function noteLoops(): void {
    loopsPast.value = [...loopsPast.value, { loops: loops.value, strokes: strokeCount.value }]
    loopsNext.value = []
  }
  /** The drag that is going on was none: the loops are as before it. */
  function forgetDrag(): void {
    const before = loopsPast.value.at(-1)
    if (!before) return
    loopsPast.value = loopsPast.value.slice(0, -1)
    loops.value = before.loops
  }
  function stepLoops(step: -1 | 1): void {
    const [from, to] = step < 0 ? [loopsPast, loopsNext] : [loopsNext, loopsPast], last = from.value.at(-1)
    if (!last) return
    from.value = from.value.slice(0, -1)
    to.value = [...to.value, { loops: loops.value, strokes: last.strokes }]
    loops.value = last.loops
  }
  /** Loops are being laid by hand: the next part is offered after each. */
  const laying = ref(false)
  /** The loops are others than those that the fluid goes along. */
  const loopsWaiting = computed(() => {
    const now = loopsUsed.value, then = applied.value ?? []
    return now.length !== then.length || now.some((loop, i) => loop !== then[i])
  })
  const sendLoops = (used: readonly FaceLoop[]): void => {
    const lines: Loop[] = used.map(({ name, points }) => ({ name, closed: true, points: Float32Array.from(curve(points).flat()) }))
    client.setLoops(lines).catch(() => undefined)
  }

  /** Moves a point of a loop. With symmetry its image goes along. */
  function moveLoopPoint(name: string, at: number, to: [number, number, number]): void {
    const loop = loops.value.find(l => l.name === name), n = loop?.points.length ?? 0, m = mirror.value
    if (!loop) return
    // With symmetry a point stays on its side of the middle: beyond it the loops of both sides would be tangled.
    if (m) {
      const from = loop.points[at][m.axis] - m.at, middle = loop.twin === name && at === (n - at) % n
      if (!middle && from !== 0 && from * (to[m.axis] - m.at) <= 0) return
    }
    const image = [...to] as [number, number, number], moved = new Map<string, Map<number, [number, number, number]>>([[name, new Map([[at, to]])]])
    if (m) {
      image[m.axis] = 2 * m.at - image[m.axis]
      const own = loop.twin === name, i = own ? (n - at) % n : at
      if (own && i === at) to[m.axis] = m.at
      else if (own) moved.get(name)!.set(i, image)
      else moved.set(loop.twin, new Map([[i, image]]))
    }
    loops.value = loops.value.map(l => (moved.has(l.name) ? { ...l, points: l.points.map((p, i) => moved.get(l.name)!.get(i) ?? p) } : l))
  }

  /** Lays loops where the user pressed on the model: each takes the place of the one with its name. */
  function layLoops(laid: readonly FaceLoop[]): void {
    placing.value = null
    if (laid.length === 0) return
    noteLoops()
    for (const { part } of laid) loopParts[part] = true
    loops.value = [...loops.value.filter(l => !laid.some(n => n.name === l.name)), ...laid]
  }
  function removeLoops(part: FacePart): void {
    noteLoops()
    loops.value = loops.value.filter(l => l.part !== part)
  }

  function forgetFace(): void {
    face.value = 'unasked'
    loops.value = []
    loopsPast.value = loopsNext.value = []
    placing.value = null
    laying.value = false
    for (const part of Object.keys(loopParts) as FacePart[]) loopParts[part] = true
  }

  /** Looks for a face on the model, and lays the loops around its eyes, nose and mouth. */
  async function lookForFace(): Promise<void> {
    if (!source.value || !sourceMesh.value) return
    const model = sourceMesh.value
    status.value = 'loading'
    face.value = 'looking'
    onProgress('Looking for a face', 0.5)
    let found: FaceLoop[] | null = null
    try {
      found = await findFace(model, coat.value, source.value, mirror.value, () => sourceMesh.value !== model)
    } catch (reason) {
      if (sourceMesh.value === model) notice.value = `The model could not be searched for a face: ${messageOf(reason)}`
    }
    if (sourceMesh.value !== model) return
    loops.value = found ? (mirror.value ? evenOut(found, mirror.value.axis, mirror.value.at) : found) : []
    face.value = found ? 'found' : 'none'
    status.value = 'done'
    onProgress('', 0)
  }

  /** Makes the model symmetrical at the chosen plane, or as it was. It belongs to the first step. */
  async function setSymmetry(on: boolean): Promise<void> {
    if (!source.value || status.value === 'loading' || step.value !== 'open') return
    clearTimeout(timer)
    asking.value = false
    const token = modelToken, next = on ? { ...plane.value } : null, before = mirror.value
    if (next || before) {
      status.value = 'loading'
      error.value = null
      runToken++
      latestRun = null
      onProgress(next ? 'Making it symmetrical' : 'Taking the symmetry off', 0.3)
      try {
        const { info, shape } = await client.setSymmetry(next, (_, fraction) => { if (token === modelToken) onProgress('Making it symmetrical', fraction) })
        if (token !== modelToken) return
        forgetModel()
        forgetFace()
        mirror.value = next
        const { name, positions, indices, skin } = shape
        if (wholeCoat && skin) putOn({ ...wholeCoat, skin })
        source.value = markRaw(info)
        sourceMesh.value = markRaw({ name, positions, indices })
        status.value = 'done'
        onProgress('', 0)
      } catch (reason) {
        if (token === modelToken) failed(reason)
        return
      }
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let runToken = 0
  let latestRun: Promise<Stats> | null = null
  /** The settings that the fluid was simulated with, as text. */
  const ranWith = shallowRef<string | null>(null)
  /** The settings are others than those of the fluid shown. */
  const stale = computed(() => ranWith.value !== null && ranWith.value !== JSON.stringify(params.value))

  /** Simulates the fluid. Resolves with the final stats; rejects when the run fails or is cancelled. */
  function run(): Promise<Stats> {
    clearTimeout(timer)
    if (!source.value) return Promise.reject(new Error('Load a model first.'))
    if (status.value === 'loading') return Promise.reject(new Error('A model is being loaded.'))
    if (asking.value) return Promise.reject(new Error('Choose first whether symmetry is on.'))
    latestRun = startRun(++runToken)
    return latestRun
  }

  async function startRun(token: number): Promise<Stats> {
    status.value = 'running'
    error.value = null
    progress.pass = 0
    settled.value = false
    mesh.value = null
    forgetStrokes()
    onProgress('Starting', 0)
    // In the step of the face only the loops are new.
    const facing = step.value === 'face', using = facing && ranWith.value ? JSON.parse(ranWith.value) as Params : { ...params.value }
    ranWith.value = JSON.stringify(using)
    if (!facing) applied.value = null
    sendLoops(facing ? applied.value ?? [] : [])
    try {
      const final = await client.run(using, {
        onProgress,
        onSnapshot(pass, last, spheres, passStats) {
          if (token !== runToken) return
          progress.pass = pass
          fluid.value = markRaw(spheres)
          stats.value = passStats
          if (last) settled.value = passStats.stopped === 'settled'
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
        if (status.value === 'running') failed(reason)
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

  function brushed(out: Brushed): void {
    fluid.value = markRaw(out.mesh)
    undoCount.value = out.undo
    redoCount.value = out.redo
    if (out.connected !== undefined && stats.value) stats.value = { ...stats.value, connected: out.connected }
  }

  /** A fluid that the worker has set aside: the strokes that it had, and the loops that it went along. */
  interface Kept { strokes: Strokes; applied: FaceLoop[] | null }
  /** The one from before the first loops. */
  let plain: Kept = { strokes, applied: null }
  /** The strokes that were made since the first loops were applied. */
  const strokesSince = (): number => (applied.value ? strokes.done.filter(stroke => !plain.strokes.done.includes(stroke)).length : 0)

  /** Simulates the fluid again, along the loops of the face. The strokes that it had are made again. */
  async function applyLoops(): Promise<void> {
    if (step.value !== 'face' || !settled.value || status.value !== 'done' || stroking || !loopsWaiting.value) return
    const token = modelToken, before: Kept = { strokes: { done: [...strokes.done], undone: [...strokes.undone] }, applied: applied.value }
    laying.value = false
    if (loopsUsed.value.length === 0) {
      await bringBack(plain)
      if (token === modelToken) await makeStrokes(before.strokes.done)
      return
    }
    status.value = 'running'
    let whole = false
    try {
      await client.setAside()
      if (token !== modelToken) return
      if (!before.applied) plain = before
      applied.value = loopsUsed.value
      whole = (await run()).stopped === 'settled'
    } catch { /* `error` says why, unless it was cancelled */ }
    if (token !== modelToken) return
    if (whole) return makeStrokes(before.strokes.done)
    const why = error.value
    await bringBack(before)
    if (token === modelToken) error.value = why
  }

  /** Goes on to the mesh without loops, also where the fluid goes along some that were removed since. */
  async function withoutLoops(): Promise<void> {
    if (applied.value) await applyLoops()
    goTo('mesh')
  }

  /** A fluid that was set aside, with the strokes that it had: the last one, or the one from before the first loops. */
  async function bringBack(kept: Kept): Promise<void> {
    if (!applied.value) return
    const token = modelToken
    status.value = 'loading'
    error.value = null
    try {
      const out = await client.bringBack(kept.applied === null)
      if (token !== modelToken) return
      runToken++
      stats.value = out.stats
      brushed(out)
      settled.value = true
      applied.value = kept.applied
      strokes = { done: [...kept.strokes.done], undone: [...kept.strokes.undone] }
      strokeCount.value = strokes.done.length
    } finally {
      if (token === modelToken) { status.value = 'done'; onProgress('', 0) }
    }
  }

  /** Gives the fluid shown the strokes that another one had: those that both have first are left as they are. */
  async function makeStrokes(wanted: readonly BrushEvent[][]): Promise<void> {
    const token = modelToken
    let same = 0
    while (same < wanted.length && strokes.done[same] === wanted[same]) same++
    if (same === wanted.length && same === strokes.done.length) return
    status.value = 'loading'
    onProgress('Making your strokes again', 0.9)
    try {
      while (strokes.done.length > same && undoCount.value > 0) {
        const out = await client.history(-1)
        if (token !== modelToken) return
        brushed(out)
        strokes.undone.push(strokes.done.pop()!)
      }
      if (strokes.done.length === same && same < wanted.length) {
        const out = await client.replay(wanted.slice(same).flat())
        if (token !== modelToken) return
        brushed(out)
        strokes = { done: [...wanted], undone: [] }
      }
    } finally {
      if (token === modelToken) { strokeCount.value = strokes.done.length; status.value = 'done'; onProgress('', 0) }
    }
  }

  /** Rebuilds the model from the fluid at rest: a mesh of quads only. */
  async function rebuild(): Promise<Stats> {
    if (!settled.value || status.value !== 'done') throw new Error('Simulate the fluid first: there is nothing at rest to rebuild from.')
    const token = runToken
    status.value = 'rebuilding'
    error.value = null
    onProgress('Building the Mesh', 0.5)
    try {
      const built = await client.rebuild()
      if (token !== runToken || status.value !== 'rebuilding') throw new Error('The fluid changed while the mesh was built.')
      status.value = 'done'
      onProgress('', 1)
      mesh.value = markRaw(built.mesh)
      stats.value = built.stats
      return built.stats
    } catch (reason) {
      if (token === runToken && status.value === 'rebuilding') failed(reason)
      throw reason
    }
  }
  function rebuildQuietly(): void {
    rebuild().catch(() => undefined)
  }

  /** Bakes what the original has onto the rebuilt mesh. */
  async function bake(): Promise<Baked> {
    if (!mesh.value || status.value !== 'done') throw new Error('Rebuild the mesh first: there is nothing to bake onto.')
    const onto = mesh.value
    status.value = 'baking'
    error.value = null
    onProgress('Unwrapping the Mesh', 0)
    try {
      const out = await client.bake(bakeSettings.value, onProgress)
      if (mesh.value !== onto) throw new Error('The mesh changed while it was baked.')
      if (status.value === 'baking') { status.value = 'done'; onProgress('', 1) }
      baked.value = markRaw(out)
      if (look.value !== 'all' && look.value !== 'plain' && !out.maps[look.value]) look.value = 'all'
      return out
    } catch (reason) {
      if (status.value === 'baking') failed(reason)
      throw reason
    }
  }
  const bakeQuietly = (): void => { bake().catch(() => undefined) }
  const bakeFiles = (): Promise<Uint8Array<ArrayBuffer>> => client.bakeFiles()

  /** Adds pictures to the model: to the materials that miss them. */
  async function addPictures(files: readonly File[]): Promise<void> {
    if (!paint.value || !source.value) throw new Error('Load a model first.')
    if (!hasTexturePlaces.value) throw new Error('This model has no texture coordinates (UVs), so a picture has no place on it.')
    const model = source.value, { plan, left } = await placePictures(paint.value, files, true)
    if (source.value !== model) return
    if (wholeCoat) {
      const pictures = [...wholeCoat.pictures]
      for (const { at, picture } of plan.fresh) pictures[at] = { ...picture, pixels: picture.pixels.slice() }
      putOn({ skin: wholeCoat.skin, materials: plan.materials, pictures })
    }
    await client.setPaint(plan.materials, plan.fresh)
    paint.value = markRaw({ ...plan, fresh: [] })
    noteMissing(model.name, plan)
    if (left.length > 0) error.value = `No material had a place for ${left.map(name => `"${name}"`).join(', ')}.`
  }

  /** One event of a brush stroke on the fluid at rest. Rejects when there is no fluid to brush. */
  async function brush(event: BrushEvent): Promise<void> {
    if (!canBrush.value) throw new Error('There is no fluid at rest to brush.')
    const token = runToken
    if (event.phase === 'begin') {
      stroking = true
      making = []
    }
    making?.push({ ...event, point: [...event.point], normal: [...event.normal], delta: [...event.delta] })
    try {
      const out = await client.brush(event)
      if (token !== runToken) throw new Error('The fluid was simulated anew.')
      brushed(out)
    } catch (reason) {
      stroking = false
      making = null
      throw reason
    }
    if (event.phase === 'end') {
      stroking = false
      if (making) strokes = { done: [...strokes.done, making], undone: [] }
      making = null
      strokeCount.value = strokes.done.length
    }
  }

  /** Takes the last brush stroke back (-1), or does it again (1). */
  async function stepStrokes(step: -1 | 1): Promise<void> {
    if (!canBrush.value || stroking || (step < 0 ? undoCount.value : redoCount.value) === 0) return
    const token = runToken
    const out = await client.history(step)
    if (token !== runToken) return
    brushed(out)
    const { done, undone } = strokes, from = step < 0 ? done : undone, to = step < 0 ? undone : done, stroke = from.pop()
    if (stroke) to.push(stroke)
    strokeCount.value = done.length
  }
  /** What is taken back next, or done again: a stroke, or in the step of the face what was done to the loops. */
  const next = (from: LoopsBefore[], count: number, last: (strokes: number) => boolean): 'loops' | 'stroke' | null => {
    const change = step.value === 'face' && status.value === 'done' ? from.at(-1) : undefined
    return change && (count === 0 || last(change.strokes)) ? 'loops' : count > 0 && canBrush.value ? 'stroke' : null
  }
  const canUndo = computed(() => next(loopsPast.value, undoCount.value, then => then >= strokeCount.value))
  /** There is something to take back or to do again, if not at this moment. */
  const changed = computed(() => undoCount.value > 0 || redoCount.value > 0 || (step.value === 'face' && loopsPast.value.length + loopsNext.value.length > 0))
  const canRedo = computed(() => next(loopsNext.value, redoCount.value, then => then <= strokeCount.value))
  /** Both say what it was. */
  function undo(): 'loops' | 'stroke' | null {
    const what = canUndo.value
    if (what === 'loops') stepLoops(-1)
    else stepStrokes(-1).catch(() => undefined)
    return what
  }
  function redo(): 'loops' | 'stroke' | null {
    const what = canRedo.value
    if (what === 'loops') stepLoops(1)
    else stepStrokes(1).catch(() => undefined)
    return what
  }

  /** The run that follows a change of the settings by itself, after `delay` ms without another one. */
  function scheduleRun(delay: number = RUN_DELAY): void {
    clearTimeout(timer)
    // Strokes are not thrown away by a slider: there the button is waited for, which warns.
    if (!autoRun.value || !source.value || status.value === 'loading' || step.value !== 'fluid' || strokeCount.value > 0) return
    // The stroke that was begun in the meantime is not thrown away either.
    timer = setTimeout(() => { if (!stroking && strokeCount.value === 0 && !warning.value) runQuietly() }, delay)
  }

  watch(params, () => scheduleRun(), { deep: 1, flush: 'sync' })
  watch(autoRun, on => {
    writeStorage(AUTO_KEY, String(on))
    if (on) scheduleRun()
    else clearTimeout(timer)
  }, { flush: 'sync' })
  watch(params, value => writeStorage(PARAMS_KEY, JSON.stringify(value)), { deep: true })

  /** Counts what was asked to be opened, and what of it could be read: only that takes the place of the model. */
  let loadToken = 0, modelToken = 0

  /** Shows the model `read` returns. When reading fails, `error` says why, and the model before it stays with all that was
   *  made of it, and with what is being made. */
  async function load(read: () => LoadedModel | Promise<LoadedModel>, ask = false): Promise<SourceInfo> {
    clearTimeout(timer)
    const token = ++loadToken, idle = free.value
    const superseded = (): Error => new Error('Another model was loaded instead.')
    if (idle) {
      status.value = 'loading'
      onProgress('Reading the file', 0)
    }
    error.value = null
    let mine = 0
    try {
      await new Promise(resolve => setTimeout(resolve))        // lets the page show that it is busy
      const input = await read()
      if (token !== loadToken) throw superseded()
      const { name, positions, indices, skin, paint: plan } = input
      const visible: SourceInput = { name, positions: positions.slice(), indices: indices.slice() }
      // The engine takes what it is given: the viewport has copies.
      const pictures: Coat['pictures'] = []
      for (const { at, picture } of plan?.fresh ?? []) pictures[at] = { ...picture, pixels: picture.pixels.slice() }
      const own: Coat | null = plan && skin && (skin.uvs || skin.colors || plan.materials.length > 1) ? {
        materials: plan.materials, pictures,
        skin: { uvs: skin.uvs?.slice() ?? null, normals: skin.normals?.slice() ?? null, colors: skin.colors?.slice() ?? null, material: skin.material?.slice() ?? null },
      } : null
      mine = ++modelToken
      status.value = 'loading'
      notice.value = null
      asking.value = false
      progress.pass = 0
      onProgress('Reading the file', 0)
      runToken++
      latestRun = null
      const info = await client.loadSource({ name, positions, indices, skin }, (stage, fraction) => {
        if (mine === modelToken) onProgress(stage, fraction)
      })
      if (mine !== modelToken) throw superseded()
      forgetModel()
      if (plan) await client.setPaint(plan.materials, plan.fresh)
      paint.value = plan && own ? markRaw({ ...plan, fresh: [] }) : null
      hasTexturePlaces.value = own?.skin.uvs != null
      putOn(own)
      if (plan) noteMissing(name, plan)
      forgetFace()
      mirror.value = null
      step.value = 'open'
      sourceMesh.value = markRaw(visible)
      source.value = markRaw(info)
      if (info.symmetry?.length) plane.value = { axis: info.symmetry[0].axis, at: info.symmetry[0].at, side: 1 }
      status.value = 'done'
      onProgress('', 0)
      // Before anything is made of a model that was opened: should it be symmetrical?
      asking.value = ask
      return info
    } catch (reason) {
      if (mine > 0 && mine === modelToken) {   // the worker has let go of the old model
        source.value = null
        sourceMesh.value = null
        forgetModel()
        forgetFace()
        step.value = 'open'
        mirror.value = null
        paint.value = null
        putOn(null)
        failed(reason)
      } else if (mine === 0 && token === loadToken) {
        if (idle) failed(reason)
        else error.value = messageOf(reason)
      }
      throw reason
    }
  }

  /** Opens a model with what belongs to it. Pictures alone are added to the model that is loaded. */
  async function loadFiles(files: readonly File[]): Promise<SourceInfo> {
    if (source.value && files.length > 0 && files.every(isPicture)) {
      try { await addPictures(files) } catch (reason) { error.value = messageOf(reason); throw reason }
      return source.value
    }
    return load(() => loadModelFiles(files), true)
  }

  function loadSample(name: string): Promise<SourceInfo> {
    return load(() => {
      if (!Object.hasOwn(TEST_MESHES, name)) throw new Error(`There is no sample called "${name}".`)
      return TEST_MESHES[name as SampleName]()
    })
  }

  const exportObj = (): Promise<string> => client.exportObj()

  // ---- The steps ------------------------------------------------------------------------------------------------

  /** What the user is asked before something of theirs is taken away; null when nothing is asked. */
  const warning = shallowRef<{ title: string; losses: string[]; yes: string; go: () => void } | null>(null)
  function warn(title: string, losses: string[], yes: string, go: () => void): void {
    clearTimeout(timer)
    if (losses.length === 0) go()
    else warning.value = { title, losses, yes, go }
  }
  /** The answer to the warning. */
  function answer(yes: boolean): void {
    const asked = warning.value
    warning.value = null
    if (yes) asked?.go()
    else if (stale.value) scheduleRun()
  }

  const strokesSaid = (count = strokeCount.value): string => `your ${count === 1 ? 'brush stroke' : `${count} brush strokes`}`
  /** What is taken away when a step is gone back to: what the steps after it made. */
  function lossesOf(to: Step): string[] {
    const out: string[] = [], n = at(to)
    if (n < at('fluid') && fluid.value) out.push('the bubbles')
    if (n < at('fluid') && strokeCount.value > 0) out.push(strokesSaid())
    if (n < at('face') && (applied.value || loopsTouched.value)) out.push('the face loops')
    if (n === at('fluid') && strokesSince() > 0) out.push(`${strokesSaid(strokesSince())} made after them`)
    if (n < at('mesh') && mesh.value) out.push('the new mesh')
    if (n < at('bake') && baked.value) out.push('the baked maps')
    return out
  }

  const free = computed(() => status.value === 'done' || status.value === 'empty')
  /** Whether a step can be gone to now: every one before this one, and the next one once this one is done. */
  function canGo(to: Step): boolean {
    const n = at(to) - at(step.value)
    if (n <= 0) return free.value
    if (n > 1 || status.value !== 'done' || asking.value) return false
    return to === 'fluid' ? source.value !== null : to === 'bake' ? mesh.value !== null : settled.value
  }

  /** Goes to a step, and does what it begins with. Going back takes away what the later steps made, without asking. */
  async function enter(to: Step): Promise<void> {
    if (to === step.value) return
    clearTimeout(timer)
    placing.value = null
    laying.value = false
    error.value = null
    if (at(to) < at(step.value)) {
      if (at(to) < at('bake')) baked.value = null
      if (at(to) < at('mesh')) mesh.value = null
      if (to === 'open') { forgetModel(); forgetFace() }
      if (to === 'fluid') { await bringBack(plain); forgetFace() }
      step.value = to
      return
    }
    // A setting that was changed just now, and would have been used in a moment.
    if (to === 'face' && autoRun.value && stale.value && strokeCount.value === 0 && (await run()).stopped !== 'settled') return
    step.value = to
    if (to === 'fluid' && autoRun.value && !fluid.value) await run()
    if (to === 'face' && face.value === 'unasked') await lookForFace()
    if (to === 'mesh') await rebuild()
  }
  /** What a press on a step does: it warns before something is taken away. */
  function goTo(to: Step): void {
    if (to === step.value || !canGo(to)) return
    const go = (): void => { enter(to).catch(() => undefined) }
    if (at(to) > at(step.value)) go()
    else warn(`Go back to ${infoOf(to).label}?`, lossesOf(to), 'Go Back', go)
  }
  /** What the button of the fluid does. */
  function simulate(): void {
    warn('Simulate again?', strokeCount.value > 0 ? [strokesSaid()] : [], 'Simulate', runQuietly)
  }
  /** Opens files that the user chose or dropped: another model takes the place of all that was made. */
  function openFiles(files: readonly File[]): void {
    if (status.value === 'baking' && source.value && files.every(isPicture)) {
      notice.value = 'Wait until the maps are baked, then add the pictures again.'
      return
    }
    const go = (): void => { loadFiles(files).catch(() => undefined) }
    if (source.value && files.every(isPicture)) go()
    else warn('Open another model?', lossesOf('open'), 'Open It', go)
  }
  function openSample(name: string): void {
    warn('Open another model?', lossesOf('open'), 'Open It', () => { loadSample(name).catch(() => undefined) })
  }

  function dismissError(): void {
    error.value = null
  }

  return {
    source, sourceMesh, status, error, progress, fluid, stats, settled, mesh, params, autoRun,
    canBrush, undoCount, redoCount, canUndo, canRedo, changed, baked, look, bakeSettings, paint, hasTexturePlaces, coat, notice,
    asking, mirror, plane, choosePlane, setSymmetry, face, loops, loopParts, loopsUsed, adjusting, placing, laying, noteLoops, forgetDrag, moveLoopPoint, layLoops, removeLoops, lookForFace,
    applied, loopsWaiting, applyLoops, withoutLoops, stale, strokeCount,
    step, free, warning, answer, canGo, enter, goTo, simulate, openFiles, openSample,
    setParams, resetParams, run, runQuietly, cancel, rebuild, rebuildQuietly, loadFiles, loadSample, exportObj,
    bake, bakeQuietly, bakeFiles, addPictures, brush, undo, redo, dismissError,
  }
})

export type AppStore = ReturnType<typeof useAppStore>

/** How things are shown. None of it reaches the engine. */
export interface ViewSettings {
  // Base
  source: boolean            // the faces of the model
  sourcePaint: boolean       // the faces with their textures and colours, if there are any
  sourceEdges: boolean       // the edges of its triangles
  sourceSmooth: boolean      // shaded smooth, except across hard edges; else flat
  loops: boolean             // the loops of a face, also under the fluid
  // Fluid
  spheres: boolean           // the spheres
  squares: boolean           // the square that each sphere holds
  anchors: boolean           // the four anchors of each sphere: the corners of its square
  links: boolean             // what each sphere is connected to, and which spheres have a side with nothing on it
  fluidBase: boolean         // the model under the fluid
  // Retopologized
  quads: boolean             // the faces of its quads
  edges: boolean             // their edges
  smooth: boolean            // shaded smooth, except across hard edges; else flat
  meshBase: boolean          // the model behind the mesh
  // Baked
  bakedEdges: boolean        // the edges of the quads also over the baked maps
}

export const DEFAULT_VIEW: Readonly<ViewSettings> = {
  source: true, sourcePaint: true, sourceEdges: false, sourceSmooth: false, loops: true,
  spheres: true, squares: true, anchors: true, links: true, fluidBase: true,
  quads: true, edges: true, smooth: false, meshBase: false, bakedEdges: false,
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

  /** The view that is shown. */
  const shown = ref<ViewName>('base')
  return { settings, shown }
})

/** What the pointer does in the viewport: moves the camera, or is one of the brushes. */
export type Tool = 'orbit' | 'move' | 'relax'
/** The radius of the brush, in pixels of the window. */
export const BRUSH_SIZE = { least: 8, most: 400, start: 60 } as const
export const BRUSH_STRENGTH = { least: 0.1, most: 1, start: 1 } as const

export const useBrushStore = defineStore('brush', () => {
  const tool = ref<Tool>('orbit')
  const size = ref<number>(BRUSH_SIZE.start), strength = ref<number>(BRUSH_STRENGTH.start)
  try {
    const stored = JSON.parse(readStorage(BRUSH_KEY) ?? '{}') as { size?: unknown; strength?: unknown } | null
    if (typeof stored?.size === 'number' && Number.isFinite(stored.size)) size.value = stored.size
    if (typeof stored?.strength === 'number' && Number.isFinite(stored.strength)) strength.value = stored.strength
  } catch { /* damaged storage: the defaults */ }
  const within = (value: number, range: { least: number; most: number }): number => Math.min(range.most, Math.max(range.least, value))
  watch([size, strength], () => {
    size.value = within(size.value, BRUSH_SIZE)
    strength.value = within(strength.value, BRUSH_STRENGTH)
    writeStorage(BRUSH_KEY, JSON.stringify({ size: size.value, strength: strength.value }))
  }, { immediate: true })
  /** Makes the brush larger (1) or smaller (-1) by a step. */
  function resize(step: 1 | -1): void {
    size.value = within(Math.round(size.value * (step > 0 ? 1.15 : 1 / 1.15)), BRUSH_SIZE)
  }
  return { tool, size, strength, resize }
})

export type BrushStore = ReturnType<typeof useBrushStore>
