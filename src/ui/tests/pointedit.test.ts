// Symmetry and the point edit without a browser (docs/DESIGN.md, section 1, items 11 and 12): the mirrors and their
// images, the point of the cloud that is selected by its square, and the values that are set on it through the
// store. The engine is a session in the test's own thread: see fakeEngine.ts. Its vertices are (0,0,0), (1,0,0),
// (0,1,0) and, with long gaps filled, (0.25,0.25,0) and (-0.25,0.25,0); its model reaches from -1 to 1, so its
// mirrors are the planes through 0. Its cubes start on vertices 1 to 4 and come to rest at SQUARES: those of
// vertices 1 and 4 as mirror images of each other, that of vertex 2 on the mirror plane.
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { watch } from 'vue'
import { PARAM_META } from '../../engine/defaults'
import type { SourceInfo, Stroke, Vec3, VertexSet } from '../../engine/types'
import { RUN_DELAY, useAppStore } from '../store'
import type { AppStore } from '../store'
import '../tools'
import {
  PARTNER_REACH, POINT_TOOL, SET_REACH, SQUARE_REACH, angleOf, directionAt, frameAt, groupOf, pointTool, signsOf,
} from '../tools/point'
import { activateTool, toolForShortcut } from '../tools/registry'
import type { ToolContext, ToolPointer } from '../tools/registry'
import { AXES, imagesOf, mirrorOf, mirrorPoint, mirrorVector, parseSymmetry } from '../tools/symmetry'
import { VertexFinder } from '../tools/vertexFinder'
import type { Viewport } from '../viewport/Viewport'
import { MARK_SIZES, VertexMarks } from '../viewport/vertexMarks'
import { ADDED_AT, SQUARES, SQUARE_SIDE, installFakeWorker, scriptedSession, until, wait } from './fakeEngine'
import type { Scripted } from './fakeEngine'

let scripted: Scripted
const workers = installFakeWorker(() => scripted.session)

async function loaded(slow = 0): Promise<AppStore> {
  scripted = scriptedSession(3, slow, true)
  const store = useAppStore()
  await store.loadSample('cube')
  await until(() => store.status === 'done', 'the first run')
  return store
}
/** A store with the point edit in the hand and its vertices read. */
async function editing(): Promise<AppStore> {
  const store = await loaded()
  activateTool(POINT_TOOL)
  await store.pointSettled()
  return store
}
const singles = (store: AppStore): Stroke[] => store.strokes.filter(stroke => stroke.single)
/** Waits for the run that a change has started, and for it to be done. */
async function rerun(store: AppStore, runs: number): Promise<void> {
  await until(() => scripted.began.length === runs && store.status === 'done', `run ${runs}`)
}
const restOf = (vertex: number): Vec3 => SQUARES.find(cube => cube.vertex === vertex)!.rest
const close = (a: readonly number[], b: readonly number[]): void => {
  expect(a.length).toBe(b.length)
  a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 6))
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  activateTool('orbit')
  scripted = scriptedSession(3, 0, true)                  // for a store that is made without a model
})
afterEach(() => useAppStore().$dispose())

describe('the mirrors', () => {
  const info = { bboxMin: [-1, 2, -4], bboxMax: [3, 4, 0] } as SourceInfo

  it('are planes through the middle of the box of the model, for the axes that are on', () => {
    expect(mirrorOf({ x: false, y: false, z: false }, info)).toBeUndefined()
    expect(mirrorOf({ x: true, y: true, z: true }, null)).toBeUndefined()
    expect(mirrorOf({ x: true, y: false, z: false }, info)).toEqual([1, null, null])
    expect(mirrorOf({ x: false, y: true, z: true }, info)).toEqual([null, 3, -2])
  })

  it('give two, four and eight images, the first of them the thing itself', () => {
    expect(imagesOf(undefined)).toEqual([[1, 1, 1]])
    expect(imagesOf([null, null, null])).toEqual([[1, 1, 1]])
    expect(imagesOf([NaN, null, null])).toEqual([[1, 1, 1]])
    expect(imagesOf([1, null, null])).toEqual([[1, 1, 1], [-1, 1, 1]])
    expect(imagesOf([null, 0, 5])).toEqual([[1, 1, 1], [1, -1, 1], [1, 1, -1], [1, -1, -1]])
    const eight = imagesOf([0, 0, 0])
    expect(eight).toHaveLength(8)
    expect(new Set(eight.map(signs => signs.join())).size).toBe(8)
    expect(eight[0]).toEqual([1, 1, 1])
  })

  it('mirror a place across their planes and a direction across their axes', () => {
    const mirror = mirrorOf({ x: true, y: false, z: true }, info)!
    expect(mirrorPoint([2.5, 7, -1], [-1, 1, 1], mirror)).toEqual([-0.5, 7, -1])
    expect(mirrorPoint([2.5, 7, -1], [-1, 1, -1], mirror)).toEqual([-0.5, 7, -3])
    expect(mirrorPoint([2.5, 7, -1], [1, 1, 1], mirror)).toEqual([2.5, 7, -1])
    expect(mirrorVector([1, 2, 3], [-1, 1, -1])).toEqual([-1, 2, -3])
    // Twice is back.
    expect(mirrorPoint(mirrorPoint([2.5, 7, -1], [-1, 1, -1], mirror), [-1, 1, -1], mirror)).toEqual([2.5, 7, -1])
  })

  it('are read from what was stored, and are off when that makes no sense', () => {
    expect(parseSymmetry(null)).toEqual({ x: false, y: false, z: false })
    expect(parseSymmetry('{"x":true,"z":true}')).toEqual({ x: true, y: false, z: true })
    expect(parseSymmetry('{"x":1,"y":"yes"}')).toEqual({ x: false, y: false, z: false })
    expect(parseSymmetry('not json')).toEqual({ x: false, y: false, z: false })
    expect(AXES).toEqual(['x', 'y', 'z'])
  })

  it('are kept by the store, and lie in the middle of the model that is loaded', async () => {
    const store = await loaded()
    expect(store.symmetry).toEqual({ x: false, y: false, z: false })
    expect(store.mirror).toBeUndefined()
    store.setSymmetry({ x: true })
    expect(store.mirror).toEqual([0, null, null])
    store.setSymmetry({ z: true })
    expect(store.mirror).toEqual([0, null, 0])
    expect(parseSymmetry(localStorage.getItem('fpcr.symmetry'))).toEqual({ x: true, y: false, z: true })
    store.setSymmetry({ x: false, z: false })
    expect(store.mirror).toBeUndefined()
    // The next store starts with what was kept.
    store.setSymmetry({ y: true })
    store.$dispose()
    setActivePinia(createPinia())
    expect(useAppStore().symmetry).toEqual({ x: false, y: true, z: false })
  })
})

describe('the direction of a vertex as an angle', () => {
  const normals: Vec3[] = [[0, 0, 1], [0, 1, 0], [1, 0, 0], [0.3, -0.5, 0.81], [-0.7, 0.1, -0.7], [0.577, 0.577, 0.577]]

  it('is measured in the surface, from the world axis that the normal leans on least', () => {
    for (const normal of normals) {
      const length = Math.hypot(...normal), n = normal.map(x => x / length), { along, across } = frameAt(normal)
      expect(Math.hypot(...along)).toBeCloseTo(1, 9)
      expect(Math.hypot(...across)).toBeCloseTo(1, 9)
      expect(along[0] * n[0] + along[1] * n[1] + along[2] * n[2]).toBeCloseTo(0, 9)
      expect(across[0] * n[0] + across[1] * n[1] + across[2] * n[2]).toBeCloseTo(0, 9)
      expect(along[0] * across[0] + along[1] * across[1] + along[2] * across[2]).toBeCloseTo(0, 9)
    }
    expect(frameAt([0, 0, 1]).along).toEqual([1, 0, 0])
    close(frameAt([0, 0, 1]).across, [0, 1, 0])
  })

  it('gives the direction back that it was read from, up to quarter turns', () => {
    for (const normal of normals) {
      for (const degrees of [0, 12.5, 30, 45, 60, 89]) {
        expect(angleOf(normal, directionAt(normal, degrees))).toBeCloseTo(degrees, 6)
        // A quarter turn on, or the other way round, it is the same direction.
        expect(angleOf(normal, directionAt(normal, degrees + 90))).toBeCloseTo(degrees, 6)
        expect(angleOf(normal, directionAt(normal, degrees + 180))).toBeCloseTo(degrees, 6)
      }
    }
    expect(angleOf([0, 0, 1], [0, 0, 0])).toBe(0)
    expect(angleOf([0, 0, 1], [0, 1, 0])).toBe(0)       // a quarter turn from 0 is 0
  })
})

describe('finding a vertex', () => {
  // Two sheets one over the other, as the two faces of a thin wall, and a vertex far away.
  const positions: number[] = [], normals: number[] = [], spacing: number[] = []
  for (const [z, nz] of [[0, 1], [-0.05, -1]]) {
    for (let x = 0; x < 20; x++) for (let y = 0; y < 20; y++) { positions.push(x * 0.1, y * 0.1, z); normals.push(0, 0, nz); spacing.push(0.1) }
  }
  positions.push(50, 50, 50); normals.push(0, 1, 0); spacing.push(2)
  const set: VertexSet = {
    positions: new Float32Array(positions), normals: new Float32Array(normals), spacing: new Float32Array(spacing),
    modelVertices: 800,
  }
  const finder = new VertexFinder(set)

  it('finds the nearest one, as a search through all of them does', () => {
    expect(finder.count).toBe(801)
    for (let k = 0; k < 60; k++) {
      const p = [Math.abs(Math.sin(k * 1.3)) * 2.2 - 0.1, Math.abs(Math.cos(k * 0.7)) * 2.2 - 0.1, Math.sin(k) * 0.2]
      let best = -1, least = Infinity
      for (let v = 0; v < finder.count; v++) {
        const d = Math.hypot(positions[v * 3] - p[0], positions[v * 3 + 1] - p[1], positions[v * 3 + 2] - p[2])
        if (d < least) { least = d; best = v }
      }
      expect(finder.nearest(p)).toBe(best)
    }
    expect(finder.nearest([49, 49, 49])).toBe(800)
    expect(finder.nearest([1000, 0, 0])).toBeGreaterThanOrEqual(0)
    expect(finder.nearest([NaN, 0, 0])).toBe(-1)
    close(finder.position(21), [0.1, 0.1, 0])
    expect(finder.normal(400 + 21)).toEqual([0, 0, -1])
  })

  it('finds only vertices on the side of the model that the normal says', () => {
    const p = [0.52, 0.31, -0.04]                         // nearer to the lower sheet
    expect(finder.nearest(p)).toBe(400 + 5 * 20 + 3)
    expect(finder.nearest(p, [0, 0, 1])).toBe(5 * 20 + 3)
    expect(finder.nearest(p, [0, 0, -1])).toBe(400 + 5 * 20 + 3)
    expect(finder.nearest(p, [1, 0, 0])).toBe(-1)
  })

  it('finds none that is further away than asked, in spacings of the vertices there', () => {
    expect(finder.nearest([0.52, 0.31, 0], null, SET_REACH)).toBe(5 * 20 + 3)
    expect(finder.nearest([0.55, 0.35, 0.06], null, SET_REACH)).toBe(-1)
    expect(finder.nearest([50, 50.9, 50], null, SET_REACH)).toBe(800)        // its own spacing is 2
    expect(finder.nearest([50, 51.1, 50], null, SET_REACH)).toBe(-1)
  })
})

describe('the cloud made symmetric', () => {
  it('is on from the start, and sends the planes of the mirrors with a run', async () => {
    const store = await loaded()
    expect(store.mirrorCloud).toBe(true)
    expect(store.cloudMirror).toBeUndefined()            // no mirror is on
    expect(workers.sent().filter(message => message.type === 'run').at(-1)).toMatchObject({ guides: { strokes: [] } })
    expect(workers.sent().filter(message => message.type === 'run').at(-1)!.guides).not.toHaveProperty('mirror')
    // A mirror that is turned on is a setting of a run now: the cloud is laid anew.
    store.setSymmetry({ x: true })
    expect(store.cloudMirror).toEqual([0, null, null])
    await rerun(store, 2)
    expect(workers.sent().filter(message => message.type === 'run').at(-1)!.guides.mirror).toEqual([0, null, null])
    store.setSymmetry({ z: true })
    await rerun(store, 3)
    expect(workers.sent().filter(message => message.type === 'run').at(-1)!.guides.mirror).toEqual([0, null, 0])
  })

  it('can be turned off: then the mirrors are those of the paint alone, and no setting of a run', async () => {
    const store = await loaded()
    store.setMirrorCloud(false)
    expect(localStorage.getItem('fpcr.mirrorCloud')).toBe('false')
    store.setSymmetry({ x: true })
    expect(store.mirror).toEqual([0, null, null])
    expect(store.cloudMirror).toBeUndefined()
    await wait(RUN_DELAY + 50)
    expect(scripted.began).toHaveLength(1)               // nothing ran
    // Turned on while a mirror is on, it runs; turned off again, it runs without.
    store.setMirrorCloud(true)
    await rerun(store, 2)
    expect(workers.sent().filter(message => message.type === 'run').at(-1)!.guides.mirror).toEqual([0, null, null])
    store.setMirrorCloud(false)
    await rerun(store, 3)
    expect(workers.sent().filter(message => message.type === 'run').at(-1)!.guides).not.toHaveProperty('mirror')
    // It is kept for the next time.
    store.$dispose()
    setActivePinia(createPinia())
    expect(useAppStore().mirrorCloud).toBe(false)
  })
})

describe('the names of values set together', () => {
  it('say which step set them, and across which mirrors each is an image', () => {
    expect(groupOf('set-7')).toEqual({ group: 7, flip: 0 })
    expect(groupOf('set-12m1')).toEqual({ group: 12, flip: 1 })
    expect(groupOf('set-12m6')).toEqual({ group: 12, flip: 6 })
    for (const other of ['set-', 'set-3m0', 'set-3m8', 'stroke-3', 'set-3x', 'a']) expect(groupOf(other)).toBeNull()
    expect(signsOf(0)).toEqual([1, 1, 1])
    expect(signsOf(1)).toEqual([-1, 1, 1])
    expect(signsOf(6)).toEqual([1, -1, -1])
    expect(SQUARE_REACH).toBeGreaterThan(1)
    expect(PARTNER_REACH).toBeLessThanOrEqual(0.5)
  })
})

describe('the point edit', () => {
  it('is a tool of the bar with the key P that is no brush, and shows the paint of one', async () => {
    const store = await loaded()
    expect(toolForShortcut('p')).toBe(pointTool)
    expect(store.pointMode).toBe(false)
    expect(store.vertices).toBeNull()
    expect(scripted.log.some(line => line.startsWith('vertices'))).toBe(false)     // not asked for before it is used
    activateTool(POINT_TOOL)
    expect(store.pointMode).toBe(true)
    expect(store.tool).toBeNull()
    expect(store.paintKind).toBe('density')
    await store.pointSettled()
    await store.paintSettled()
    expect(scripted.log.filter(line => line.startsWith('vertices'))).toEqual(['vertices filled'])
    expect(store.vertices!.positions.length / 3).toBe(5)
    expect(store.vertices!.modelVertices).toBe(3)
    expect(store.paintValues?.kind).toBe('density')
    store.showPointKind('magnetism')
    expect(store.paintKind).toBe('magnetism')
    await store.paintSettled()
    expect(store.paintValues?.kind).toBe('magnetism')
    // A brush takes its place, and its own paint is shown.
    store.setTool('direction')
    expect(store.pointMode).toBe(false)
    expect(store.paintKind).toBe('direction')
    store.setTool(null)
    expect(store.paintKind).toBeNull()
    await store.paintSettled()
    expect(store.paintValues).toBeNull()
    // Taken up again, it has its vertices still.
    activateTool(POINT_TOOL)
    await store.pointSettled()
    expect(scripted.log.filter(line => line.startsWith('vertices'))).toEqual(['vertices filled'])
    expect(store.vertices).not.toBeNull()
  })

  it('selects the point whose square is nearest to a place on the model, as the squares are drawn', async () => {
    const store = await editing()
    expect(store.point).toBeNull()
    // The cube that started on vertex 1 at (1, 0, 0) has come to rest at (0.6, 0.6, 0): there it is clicked.
    store.selectPoint({ point: [0.55, 0.66, 0], normal: [0, 0, 1] })
    expect(store.point).toMatchObject({ vertex: 1, position: [1, 0, 0], normal: [0, 0, 1], spacing: 0.5, filled: false })
    expect(store.pointShown.selected).toMatchObject({ vertex: 1, row: 0, normal: [0, 0, 1], axis: [1, 0, 0] })
    close(store.pointShown.selected!.position, restOf(1))
    expect(store.pointShown.selected!.size).toBeCloseTo(SQUARE_SIDE, 6)
    // A click where that vertex is finds no square: no vertex of the model is selected, only squares are.
    store.selectPoint({ point: [1, 0, 0], normal: [0, 0, 1] })
    expect(store.point).toBeNull()
    // The square of a vertex filled into a long gap.
    store.selectPoint({ point: [0.42, 0.18, 0.01] })
    expect(store.point).toMatchObject({ vertex: 3, filled: true })
    close(store.point!.position, [0.25, 0.25, 0])
    // Not from the other side of the model, not further away than a square and a half, and no row that joining added.
    store.selectPoint({ point: [0.42, 0.18, 0], normal: [0, 0, -1] })
    expect(store.point).toBeNull()
    store.selectPoint({ point: [0.4, 0.2 - SQUARE_REACH * SQUARE_SIDE * 1.05, 0] })
    expect(store.point).toBeNull()
    store.selectPoint({ point: [0.4, 0.2 - SQUARE_REACH * SQUARE_SIDE * 0.95, 0] })
    expect(store.point?.vertex).toBe(3)
    expect(store.snapshot!.kinds.at(-1)).toBe(4)
    store.selectPoint({ point: [...ADDED_AT] })
    expect(store.point).toBeNull()
    // By the number of the vertex that it starts on.
    store.selectPoint(2)
    expect(store.point?.vertex).toBe(2)
    store.selectPoint(99)
    expect(store.point).toBeNull()
    store.selectPoint(2)
    store.selectPoint(null)
    expect(store.point).toBeNull()
  })

  it('has nothing to select before there is a cloud', async () => {
    scripted = scriptedSession(3, 0, true)
    const store = useAppStore()
    store.autoRun = false
    await store.loadSample('cube')
    activateTool(POINT_TOOL)
    await store.pointSettled()
    expect(store.vertices).not.toBeNull()
    expect(store.snapshot).toBeNull()
    store.selectPoint({ point: [1, 0, 0] })
    expect(store.point).toBeNull()
    expect(store.pointShown).toEqual({ hover: null, selected: null, mirrored: [] })
  })

  it('follows a point through the rounds of a run: its square is where the cube is in the snapshot shown', async () => {
    const store = await loaded(40)
    activateTool(POINT_TOOL)
    await store.pointSettled()
    store.selectPoint(1)
    const seen: number[][] = []
    // As the viewport pane watches it: after a snapshot is in the store, not in the middle of that.
    const stop = watch(() => store.pointShown.selected, square => { if (square) seen.push([...square.position]) })
    await store.run()
    await wait(0)
    stop()
    // From its vertex to its place of rest, the same cube in every snapshot of the run.
    const from = seen.findIndex(place => place[1] === 0)
    expect(from).toBeGreaterThanOrEqual(0)
    const run = seen.slice(from)
    close(run[0], [1, 0, 0])
    close(run.at(-1)!, restOf(1))
    expect(run.length).toBeGreaterThanOrEqual(4)
    for (let k = 1; k < run.length; k++) expect(run[k][1]).toBeGreaterThanOrEqual(run[k - 1][1])
    expect(new Set(run.map(place => place[1].toFixed(3))).size).toBeGreaterThanOrEqual(4)        // every round was seen
    expect(store.point?.vertex).toBe(1)
  })

  it('follows the pointer with the square under it, and a click of the tool selects that one', async () => {
    const store = await editing()
    const context: ToolContext = { store, viewport: {} as Viewport }
    const pointer = (point: Vec3 | null, pressed = false): ToolPointer => ({
      hit: point && { point, normal: [0, 0, 1], distance: 1 }, x: 0, y: 0, pressed, ctrl: false, shift: false, alt: false,
      pressure: 0.5, event: {} as PointerEvent,
    })
    pointTool.onMove!(pointer([0.05, 0.85, 0]), context)
    expect(store.pointHover?.vertex).toBe(2)
    close(store.pointShown.hover!.position, restOf(2))
    const same = store.pointHover
    pointTool.onMove!(pointer([0.06, 0.82, 0]), context)
    expect(store.pointHover).toBe(same)                   // the same square: nothing is drawn anew
    expect(store.point).toBeNull()
    expect(pointTool.onDown!(pointer([0.05, 0.85, 0], true), context)).not.toBe(false)
    expect(store.point?.vertex).toBe(2)
    pointTool.onMove!(pointer([0.6, 0.6, 0], true), context)                     // pressed: no square follows
    expect(store.pointHover).toBeNull()
    pointTool.onMove!(pointer([0.6, 0.6, 0]), context)
    expect(store.pointHover?.vertex).toBe(1)
    pointTool.onLeave!(context)
    expect(store.pointHover).toBeNull()
    expect(store.pointShown.hover).toBeNull()
    // A press beside the model is let go, and turns the view; the selected point stays.
    expect(pointTool.onDown!(pointer(null, true), context)).toBe(false)
    expect(store.point?.vertex).toBe(2)
    expect(singles(store)).toHaveLength(0)
  })

  it('reads the values of the selected point from the engine, at the vertex that it starts on', async () => {
    const store = await editing()
    expect(store.pointValues).toBeNull()
    store.selectPoint({ point: restOf(1) })
    await store.pointSettled()
    expect(scripted.log.at(-1)).toBe('paintAt 1 0')
    expect(workers.sent().filter(message => message.type === 'paintAt').at(-1)).toMatchObject({ point: [1, 0, 0] })
    expect(store.pointValues).toMatchObject({
      vertex: 1, density: 0, magnetism: 0, firmness: 0, set: { density: false, magnetism: false, direction: false },
    })
    store.addStroke({ id: 'a', kind: 'density', points: [0, 0, 1], radius: 4, amount: 1 })
    await store.pointSettled()
    expect(store.pointValues!.density).toBeCloseTo(0.1, 9)
    store.selectPoint(null)
    await store.pointSettled()
    expect(store.pointValues).toBeNull()
  })

  it('sets a value on the selected point as one step that starts a run, and undo takes it back', async () => {
    const store = await editing()
    store.selectPoint({ point: restOf(1) })
    store.addStroke({ id: 'a', kind: 'density', points: [0, 0, 1], radius: 4, amount: 1 })
    await rerun(store, 2)
    store.setPoint('density', 0.6)
    expect(store.strokes).toHaveLength(2)
    // The value lies on the vertex that the point starts on, not where its square is.
    expect(store.strokes[1]).toMatchObject({ kind: 'density', points: [1, 0, 0], radius: 0, amount: 0.6, single: true })
    expect(store.strokes[1].mirror).toBeUndefined()
    expect(groupOf(store.strokes[1].id)).toMatchObject({ flip: 0 })
    expect(store.pointKind).toBe('density')
    await store.pointSettled()
    expect(store.pointValues).toMatchObject({ density: 0.6, set: { density: true, magnetism: false, direction: false } })
    await rerun(store, 3)
    expect(scripted.log.filter(line => line.startsWith('run')).at(-1)).toBe('run 3 with 2 strokes')
    expect(store.point?.vertex).toBe(1)                   // the same point is selected in the new run
    // Another value for the same point is another step; the last one counts.
    store.setPoint('density', -0.25)
    expect(singles(store).map(stroke => stroke.amount)).toEqual([0.6, -0.25])
    expect(new Set(store.strokes.map(stroke => stroke.id)).size).toBe(3)
    await store.pointSettled()
    expect(store.pointValues!.density).toBe(-0.25)
    store.undo()
    await store.pointSettled()
    expect(store.pointValues!.density).toBe(0.6)
    store.undo()
    await store.pointSettled()
    expect(singles(store)).toHaveLength(0)
    expect(store.pointValues!.density).toBeCloseTo(0.1, 9)
    expect(store.pointValues!.set.density).toBe(false)
    store.redo()
    expect(singles(store)).toHaveLength(1)
  })

  it('keeps a value within what a brush can paint, and sets nothing without a point or a number', async () => {
    const store = await editing()
    store.setPoint('density', 1)                          // no point is selected
    expect(store.strokes).toHaveLength(0)
    expect(store.canUndo).toBe(false)
    store.selectPoint(2)
    store.setPoint('density', NaN)
    store.setPoint('direction', 1, NaN)
    expect(store.strokes).toHaveLength(0)
    store.setPoint('magnetism', 7)
    store.setPoint('density', -3)
    store.setPoint('direction', -0.5, 10)
    store.setPoint('direction', 4, 10)
    expect(store.strokes.map(stroke => [stroke.kind, stroke.amount])).toEqual(
      [['magnetism', 1], ['density', -1], ['direction', 0], ['direction', 1]])
  })

  it('shows a value that is being dragged without setting it: no step, no run, but it is painted and marked', async () => {
    const store = await editing()
    store.selectPoint(2)
    await store.pointSettled()
    await store.paintSettled()
    const painted = scripted.log.filter(line => line.startsWith('paint ')).length
    store.draftPoint('magnetism', 0.4)
    expect(store.pointDraft).toHaveLength(1)
    expect(store.pointDraft[0]).toMatchObject({ kind: 'magnetism', points: [0, 1, 0], amount: 0.4, single: true })
    expect(store.strokes).toHaveLength(0)
    expect(store.canUndo).toBe(false)
    expect(store.pointKind).toBe('magnetism')
    expect(store.pointMarks).toEqual([expect.objectContaining({ vertex: 2, amount: 0.4, direction: null })])
    close(store.pointMarks[0].position, restOf(2))        // the mark is on the square
    await store.paintSettled()
    const lines = scripted.log.filter(line => line.startsWith('paint '))
    expect(lines.length).toBeGreaterThan(painted)
    expect(lines.at(-1)).toBe('paint magnetism 1')        // the strokes and what is in the hand
    store.draftPoint('magnetism', 0.7)
    expect(store.pointMarks.map(mark => mark.amount)).toEqual([0.7])
    await wait(RUN_DELAY + 60)
    expect(scripted.began).toHaveLength(1)
    // Letting go sets it: the draft is gone, and the value is a stroke.
    store.setPoint('magnetism', 0.7)
    expect(store.pointDraft).toHaveLength(0)
    expect(singles(store)).toHaveLength(1)
    expect(store.pointMarks.map(mark => mark.amount)).toEqual([0.7])
    await rerun(store, 2)
    // Another point is selected: what was being dragged is dropped.
    store.draftPoint('magnetism', -1)
    store.selectPoint(1)
    expect(store.pointDraft).toHaveLength(0)
  })

  it('sets a direction as an angle in the surface, and reads its angle back', async () => {
    const store = await editing()
    store.selectPoint(3)
    store.setPoint('direction', 0.8, 30)
    const [stroke] = store.strokes
    expect(stroke).toMatchObject({ kind: 'direction', amount: 0.8, single: true })
    expect(stroke.points).toHaveLength(6)
    const way = directionAt([0, 0, 1], 30)
    // A second place, one spacing from the vertex along the direction.
    close(stroke.points.slice(3).map((x, k) => (x - stroke.points[k]) / 0.5), way)
    await store.pointSettled()
    expect(store.pointValues!.firmness).toBeCloseTo(0.8, 9)
    expect(store.pointAngle).toBeCloseTo(30, 5)
    expect(store.pointMarks).toHaveLength(1)
    close(store.pointMarks[0].direction!, way)
    // Set to hold not at all, the point has no direction, and is marked without one.
    store.setPoint('direction', 0, 30)
    await store.pointSettled()
    expect(store.pointValues!.firmness).toBe(0)
    expect(store.pointAngle).toBe(0)
    expect(store.pointMarks[0].direction).toBeNull()
  })

  it('lets go of what is set on the selected point, of one kind, as one step', async () => {
    const store = await editing()
    store.addStroke({ id: 'a', kind: 'density', points: [1, 0, 0], radius: 4, amount: 1 })
    store.selectPoint(1)
    store.setPoint('density', 0.5)
    store.setPoint('density', 0.9)
    store.setPoint('magnetism', 1)
    store.selectPoint(2)
    store.setPoint('density', 0.25)
    store.selectPoint(1)
    expect(store.strokes).toHaveLength(5)
    store.resetPoint('density')
    expect(store.strokes.map(stroke => [stroke.kind, stroke.points.join(), !!stroke.single])).toEqual([
      ['density', '1,0,0', false], ['magnetism', '1,0,0', true], ['density', '0,1,0', true],
    ])
    await store.pointSettled()
    expect(store.pointValues!.set).toEqual({ density: false, magnetism: true, direction: false })
    expect(store.pointValues!.density).toBeCloseTo(0.1, 9)       // what is painted there
    store.undo()                                                 // one step back: both values are there again
    expect(store.strokes).toHaveLength(5)
    store.redo()
    // Nothing is set of this kind: nothing to let go of, and no step.
    const steps = store.strokes
    store.resetPoint('direction')
    expect(store.strokes).toBe(steps)
    // Clearing a brush takes what is set of its kind along.
    store.clearStrokes('density')
    expect(store.strokes.map(stroke => stroke.kind)).toEqual(['magnetism'])
  })

  it('marks the points that have a value of the shown kind on their squares, with the last value set for each', async () => {
    const store = await editing()
    store.selectPoint(1)
    store.setPoint('density', 0.5)
    store.setPoint('density', -0.75)
    store.selectPoint(2)
    store.setPoint('density', 1)
    store.setPoint('magnetism', 0.3)
    await rerun(store, 2)
    expect(store.pointKind).toBe('magnetism')
    expect(store.pointMarks.map(mark => [mark.vertex, mark.amount])).toEqual([[2, 0.3]])
    store.showPointKind('density')
    expect(store.pointMarks.map(mark => [mark.vertex, mark.amount])).toEqual([[1, -0.75], [2, 1]])
    expect(store.pointMarks[0]).toMatchObject({ row: 0, normal: [0, 0, 1], axis: [1, 0, 0], direction: null })
    close(store.pointMarks[0].position, restOf(1))
    expect(store.pointMarks[0].size).toBeCloseTo(SQUARE_SIDE, 6)
    // A value whose vertex is gone is not marked, and none is outside the point edit.
    store.setStrokes([...store.strokes, { id: 'far', kind: 'density', points: [0.6, 0.6, 0.3], radius: 0, amount: 1, single: true }])
    expect(store.pointMarks).toHaveLength(2)
    activateTool('orbit')
    expect(store.pointMarks).toEqual([])
    expect(store.pointShown).toEqual({ hover: null, selected: null, mirrored: [] })
    expect(store.point?.vertex).toBe(2)                   // the selection is kept for the next time
  })

  it('keeps a point whose density took it away: it is drawn on its vertex, and can be selected and let go there', async () => {
    const store = await editing()
    expect(store.pointStarts).toBeNull()
    store.selectPoint({ point: restOf(1) })
    expect(store.pointStarts).toBe(true)
    store.setPoint('density', -1)
    await rerun(store, 2)
    // No cube starts on vertex 1 in this run: the selection has no square, and is shown where the vertex is.
    expect(store.stats!.points).toBe(3)
    expect(store.pointStarts).toBe(false)
    expect(store.pointShown.selected).toMatchObject({ vertex: 1, row: -1, position: [1, 0, 0], axis: null, size: 0.5 })
    expect(store.pointMarks).toEqual([expect.objectContaining({ vertex: 1, row: -1, position: [1, 0, 0], amount: -1 })])
    // The other points have their rows of this run.
    store.selectPoint({ point: restOf(2) })
    expect(store.pointShown.selected).toMatchObject({ vertex: 2, row: 0 })
    // A click on the mark finds the vertex again, where there is no square; a square that is nearer wins.
    store.selectPoint({ point: [0.97, 0.03, 0], normal: [0, 0, 1] })
    expect(store.point?.vertex).toBe(1)
    store.selectPoint({ point: [0.5, 0.3, 0], normal: [0, 0, 1] })
    expect(store.point?.vertex).toBe(3)
    store.selectPoint({ point: [0.97, 0.03, 0], normal: [0, 0, 1] })
    store.resetPoint('density')
    await rerun(store, 3)
    expect(store.pointStarts).toBe(true)
    expect(store.pointShown.selected).toMatchObject({ vertex: 1, row: 0 })
    // Without a value set, a vertex that no cube starts on is nothing to click.
    store.selectPoint({ point: [-0.1, -0.2, 0], normal: [0, 0, 1] })
    expect(store.point).toBeNull()
    store.selectPoint(0)
    expect(store.pointStarts).toBe(false)
  })

  it('reads the vertices again when the settings of the long gaps change, and keeps a point that is still there', async () => {
    const store = await editing()
    store.selectPoint(2)
    store.setParams({ density: 55 })                      // no setting of the gaps
    await store.pointSettled()
    expect(scripted.log.filter(line => line.startsWith('vertices'))).toEqual(['vertices filled'])
    store.setParams({ fillGaps: false })
    await store.pointSettled()
    expect(scripted.log.filter(line => line.startsWith('vertices'))).toEqual(['vertices filled', 'vertices bare'])
    expect(store.vertices!.positions.length / 3).toBe(3)
    expect(store.point).toMatchObject({ vertex: 2, spacing: 1 })
    store.setParams({ fillGaps: true })
    await store.pointSettled()
    store.selectPoint(4)
    expect(store.point?.filled).toBe(true)
    store.setParams({ fillGaps: false })                  // the filled vertex is gone
    await store.pointSettled()
    expect(store.point).toBeNull()
    expect(store.pointValues).toBeNull()
  })

  it('forgets the vertices and the selection with the model', async () => {
    const store = await editing()
    store.selectPoint(1)
    store.setPoint('density', 1)
    store.draftPoint('density', 0.5)
    await store.loadSample('blob')
    expect(store.point).toBeNull()
    expect(store.pointDraft).toHaveLength(0)
    expect(store.pointMarks).toEqual([])
    expect(store.pointMirrored).toEqual([])
    expect(store.strokes).toHaveLength(0)
    await store.pointSettled()
    expect(store.vertices).not.toBeNull()                 // asked for again: the tool is still in the hand
    expect(scripted.log.filter(line => line.startsWith('vertices'))).toHaveLength(2)
  })
})

describe('the point edit with symmetry', () => {
  /** With the mirror across x on, and the run that this starts done. */
  async function mirrored(): Promise<AppStore> {
    const store = await editing()
    store.setSymmetry({ x: true })
    await rerun(store, 2)
    return store
  }

  it('sets a value on the point and on the point whose square is its mirror image, as one step', async () => {
    const store = await mirrored()
    // The squares of vertices 1 and 4 rest at (0.6, 0.6, 0) and (-0.6, 0.6, 0): images of each other, though the
    // vertices (1, 0, 0) and (-0.25, 0.25, 0) that they start on are not.
    store.selectPoint({ point: restOf(1), normal: [0, 0, 1] })
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([4])
    expect(store.pointShown.mirrored).toHaveLength(1)
    close(store.pointShown.mirrored[0].position, restOf(4))
    store.setPoint('density', 0.5)
    expect(store.strokes.map(stroke => stroke.points)).toEqual([[1, 0, 0], [-0.25, 0.25, 0]])
    expect(store.strokes.every(stroke => stroke.single && stroke.amount === 0.5 && stroke.mirror === undefined)).toBe(true)
    // Their names say that they belong together, and that the second is the image across x.
    const [own, image] = store.strokes.map(stroke => groupOf(stroke.id)!)
    expect(own.flip).toBe(0)
    expect(image).toEqual({ group: own.group, flip: 1 })
    expect(store.pointMarks.map(mark => mark.vertex)).toEqual([1, 4])
    store.undo()
    expect(store.strokes).toHaveLength(0)
    store.redo()
    // Letting go lets go of both.
    store.resetPoint('density')
    expect(store.strokes).toHaveLength(0)
  })

  it('goes the other way too: the image selected, the point is its image', async () => {
    const store = await mirrored()
    store.selectPoint({ point: restOf(4), normal: [0, 0, 1] })
    expect(store.point?.vertex).toBe(4)
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([1])
  })

  it('mirrors the direction with the point', async () => {
    const store = await mirrored()
    store.selectPoint(1)
    store.setPoint('direction', 1, 30)
    const [own, image] = store.strokes, way = directionAt([0, 0, 1], 30)
    close(own.points.slice(0, 3), [1, 0, 0])
    close(image.points.slice(0, 3), [-0.25, 0.25, 0])
    close(own.points.slice(3).map((x, k) => (x - own.points[k]) / 0.5), way)
    close(image.points.slice(3).map((x, k) => (x - image.points[k]) / 0.5), [-way[0], way[1], way[2]])
  })

  it('sets a point on the mirror plane once, and leaves out an image where no square lies', async () => {
    const store = await mirrored()
    store.selectPoint(2)                                  // its square rests at (0, 0.8, 0): on the plane x = 0
    expect(store.pointMirrored).toEqual([])
    store.setPoint('magnetism', 1)
    expect(store.strokes).toHaveLength(1)
    await rerun(store, 3)
    // The square of vertex 3 rests at (0.4, 0.2, 0), and none at (-0.4, 0.2, 0): though vertex 4 is the image of
    // its vertex, it is no image of its square.
    store.selectPoint(3)
    expect(store.pointMirrored).toEqual([])
    store.setPoint('magnetism', 1)
    expect(store.strokes).toHaveLength(2)
    await rerun(store, 4)
    // With a second mirror on, only the images that are squares are set.
    store.setSymmetry({ y: true })
    await rerun(store, 5)
    store.selectPoint(1)
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([4])
    store.setPoint('density', 1)
    expect(store.strokes).toHaveLength(4)
    expect(store.strokes.slice(2).map(stroke => groupOf(stroke.id)!.flip)).toEqual([0, 1])
  })

  it('keeps the points together that were set together, wherever their squares are afterwards', async () => {
    const store = await mirrored()
    // As if set as one step with the mirror on: vertex 3 and, as its image across x, vertex 2. Their squares are no
    // images of each other.
    store.setStrokes([
      { id: 'set-90', kind: 'magnetism', points: [0.25, 0.25, 0], radius: 0, amount: 1, single: true },
      { id: 'set-90m1', kind: 'magnetism', points: [0, 1, 0], radius: 0, amount: 1, single: true },
    ])
    await rerun(store, 3)
    store.selectPoint(3)
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([2])
    store.selectPoint(2)
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([3])
    // What is set anew is set on both, under a name of its own; letting go lets go of both.
    store.setPoint('density', 0.5)
    expect(singles(store).slice(2).map(stroke => stroke.points.join())).toEqual(['0,1,0', '0.25,0.25,0'])
    expect(groupOf(store.strokes[2].id)!.group).not.toBe(90)
    store.resetPoint('magnetism')
    expect(store.strokes.map(stroke => stroke.kind)).toEqual(['density', 'density'])
    // With the mirror off they are points of their own again.
    store.setSymmetry({ x: false })
    expect(store.pointMirrored).toEqual([])
    store.resetPoint('density')
    expect(store.strokes.map(stroke => stroke.points.join())).toEqual(['0.25,0.25,0'])
  })

  it('finds the images when the run is done: on their way the cubes are no images of each other', async () => {
    const store = await loaded(40)
    activateTool(POINT_TOOL)
    await store.pointSettled()
    store.setMirrorCloud(false)                           // the mirror alone starts no run
    store.setSymmetry({ x: true })
    store.selectPoint(1)
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([4])
    const running = store.run()
    await until(() => store.progress.pass === 0 && store.status === 'running' && store.snapshot !== store.result, 'the first snapshot')
    store.selectPoint(null)
    store.selectPoint(1)                                  // its cube is on its vertex (1, 0, 0): nothing at (-1, 0, 0)
    expect(store.pointMirrored).toEqual([])
    await running
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([4])
  })

  it('gives a vertex without a square the vertex at its image', async () => {
    const store = await mirrored()
    store.selectPoint(3)
    store.setPoint('density', -1)                         // alone: its square has no image
    expect(store.strokes).toHaveLength(1)
    await rerun(store, 3)
    expect(store.pointStarts).toBe(false)
    store.selectPoint(null)
    store.selectPoint(3)
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([4])      // (-0.25, 0.25, 0)
  })
})

describe('what the point edit draws', () => {
  const square = { position: [1, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3, axis: [1, 0, 0] as Vec3, size: 0.5 }
  const bare = { ...square, axis: null }

  it('is an outline around every square in hand, a mark per value that is set, and a cross per direction', () => {
    const marks = new VertexMarks({ value: 0 })
    expect(marks.counts()).toEqual({ marks: 0, rings: 0, outlines: 0, crosses: false })
    marks.setMarks('density', [{ ...square, amount: 0.5, direction: null }, { ...square, position: [0, 1, 0], amount: -1, direction: null }])
    expect(marks.counts()).toMatchObject({ marks: 2, crosses: false })
    marks.setMarks('direction', [{ ...square, amount: 1, direction: [1, 0, 0] }])
    expect(marks.counts()).toMatchObject({ marks: 1, crosses: true })
    marks.setMarks('direction', [{ ...square, amount: 0, direction: null }])
    expect(marks.counts()).toMatchObject({ marks: 1, crosses: false })
    marks.setRings(square, square, [square, square])
    expect(marks.counts()).toMatchObject({ rings: 4, outlines: 4 })
    // A vertex without a square gets a round ring in place of the outline.
    marks.setRings(null, bare, [square])
    expect(marks.counts()).toMatchObject({ rings: 2, outlines: 1 })
    marks.setRings(null, null, [])
    marks.setMarks('density', [])
    expect(marks.counts()).toEqual({ marks: 0, rings: 0, outlines: 0, crosses: false })
    marks.dispose()
  })

  it('draws the outline of a square around it as the cubes are drawn: small on the corners of quads', () => {
    const marks = new VertexMarks({ value: 0 })
    const outline = (): number[] => {
      const lines = marks.object.children.filter(child => child.visible && 'isLineSegments2' in child)
      expect(lines).toHaveLength(1)
      const starts = (lines[0] as unknown as { geometry: { attributes: { instanceStart: { array: ArrayLike<number> } } } })
        .geometry.attributes.instanceStart.array
      return Array.from(starts)
    }
    const widthOf = (segments: number[]): number => {
      const xs = segments.filter((_, k) => k % 3 === 0)
      return Math.max(...xs) - Math.min(...xs)
    }
    marks.setRings(null, null, [square])
    const full = outline()
    expect(full.length).toBeGreaterThanOrEqual(4 * 6)     // four sides
    expect(widthOf(full)).toBeCloseTo(0.5 * MARK_SIZES.outline, 5)
    expect(full.filter((_, k) => k % 3 === 2).every(z => z === 0)).toBe(true)        // in the plane of the square
    marks.setCubeScale(0.35)
    expect(widthOf(outline())).toBeCloseTo(0.35 * 0.5 * MARK_SIZES.outline, 5)
    marks.dispose()
  })

  it('draws the outline wider than the square, and what is set smaller than it', () => {
    expect(MARK_SIZES.outline).toBeGreaterThan(1)
    expect(MARK_SIZES.outline).toBeLessThan(1.5)          // not into the squares beside it
    expect(MARK_SIZES.set.part).toBeLessThan(1)
    expect(MARK_SIZES.ring.min).toBeGreaterThan(MARK_SIZES.set.min)
  })
})

describe('the density of the cloud', () => {
  it('goes from 0.1 to 100 percent, on a slider that has room for the small ones', () => {
    expect(PARAM_META.density).toMatchObject({ min: 0.1, max: 100, log: true, integer: false })
    expect(PARAM_META.density.step).toBeLessThanOrEqual(0.1)
  })
})
