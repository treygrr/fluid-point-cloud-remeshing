// Symmetry and the point edit without a browser (docs/DESIGN.md, section 1, items 11 and 12): the mirrors and their
// images, the vertex that is selected, and the values that are set on it through the store. The engine is a session
// in the test's own thread: see fakeEngine.ts. Its vertices are (0,0,0), (1,0,0), (0,1,0) and, with long gaps
// filled, (0.25,0.25,0) and (-0.25,0.25,0); its model reaches from -1 to 1, so its mirrors are the planes through 0.
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PARAM_META } from '../../engine/defaults'
import type { SourceInfo, Stroke, Vec3, VertexSet } from '../../engine/types'
import { RUN_DELAY, useAppStore } from '../store'
import type { AppStore } from '../store'
import '../tools'
import { POINT_TOOL, SET_REACH, angleOf, directionAt, frameAt, pointTool } from '../tools/point'
import { activateTool, toolForShortcut } from '../tools/registry'
import type { ToolContext, ToolPointer } from '../tools/registry'
import { AXES, imagesOf, mirrorOf, mirrorPoint, mirrorVector, parseSymmetry } from '../tools/symmetry'
import { VertexFinder } from '../tools/vertexFinder'
import type { Viewport } from '../viewport/Viewport'
import { MARK_SIZES, VertexMarks } from '../viewport/vertexMarks'
import { installFakeWorker, scriptedSession, until, wait } from './fakeEngine'
import type { Scripted } from './fakeEngine'

let scripted: Scripted
installFakeWorker(() => scripted.session)

async function loaded(): Promise<AppStore> {
  scripted = scriptedSession()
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
const close = (a: readonly number[], b: readonly number[]): void => {
  expect(a.length).toBe(b.length)
  a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 6))
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  activateTool('orbit')
  scripted = scriptedSession()                            // for a store that is made without a model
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
    // Symmetry is no setting of a run: it changes what the next stroke is, not what is painted.
    await wait(RUN_DELAY + 50)
    expect(scripted.began).toHaveLength(1)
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

  it('selects the vertex nearest to a place on the model, on the side of the model that was clicked', async () => {
    const store = await editing()
    expect(store.point).toBeNull()
    store.selectPoint({ point: [0.9, 0.1, 0], normal: [0, 0, 1] })
    expect(store.point).toMatchObject({ vertex: 1, position: [1, 0, 0], normal: [0, 0, 1], spacing: 0.5, filled: false })
    store.selectPoint({ point: [0.2, 0.3, 0.01] })
    expect(store.point).toMatchObject({ vertex: 3, filled: true })
    close(store.point!.position, [0.25, 0.25, 0])
    store.selectPoint({ point: [0.2, 0.3, 0], normal: [0, 0, -1] })           // the other side has no vertex
    expect(store.point).toBeNull()
    store.selectPoint(2)
    expect(store.point?.vertex).toBe(2)
    store.selectPoint(99)
    expect(store.point).toBeNull()
    store.selectPoint(2)
    store.selectPoint(null)
    expect(store.point).toBeNull()
  })

  it('follows the pointer with the vertex under it, and a click of the tool selects that one', async () => {
    const store = await editing()
    const context: ToolContext = { store, viewport: {} as Viewport }
    const pointer = (point: Vec3 | null, pressed = false): ToolPointer => ({
      hit: point && { point, normal: [0, 0, 1], distance: 1 }, x: 0, y: 0, pressed, ctrl: false, shift: false, alt: false,
      pressure: 0.5, event: {} as PointerEvent,
    })
    pointTool.onMove!(pointer([0.05, 0.9, 0]), context)
    expect(store.pointHover?.vertex).toBe(2)
    const same = store.pointHover
    pointTool.onMove!(pointer([0.06, 0.92, 0]), context)
    expect(store.pointHover).toBe(same)                   // the same vertex: nothing is drawn anew
    expect(store.point).toBeNull()
    expect(pointTool.onDown!(pointer([0.05, 0.9, 0], true), context)).not.toBe(false)
    expect(store.point?.vertex).toBe(2)
    pointTool.onMove!(pointer([0.9, 0, 0], true), context)                       // pressed: no vertex follows
    expect(store.pointHover).toBeNull()
    pointTool.onMove!(pointer([0.9, 0, 0]), context)
    expect(store.pointHover?.vertex).toBe(1)
    pointTool.onLeave!(context)
    expect(store.pointHover).toBeNull()
    // A press beside the model is let go, and turns the view; the selected vertex stays.
    expect(pointTool.onDown!(pointer(null, true), context)).toBe(false)
    expect(store.point?.vertex).toBe(2)
    expect(singles(store)).toHaveLength(0)
  })

  it('reads the values of the selected vertex from the engine, again after every change of the strokes', async () => {
    const store = await editing()
    expect(store.pointValues).toBeNull()
    store.selectPoint(1)
    await store.pointSettled()
    expect(scripted.log.at(-1)).toBe('paintAt 1 0')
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

  it('sets a value on the selected vertex as one step that starts a run, and undo takes it back', async () => {
    const store = await editing()
    store.selectPoint(1)
    store.addStroke({ id: 'a', kind: 'density', points: [0, 0, 1], radius: 4, amount: 1 })
    await until(() => scripted.began.length === 2 && store.status === 'done', 'the run after the stroke')
    store.setPoint('density', 0.6)
    expect(store.strokes).toHaveLength(2)
    expect(store.strokes[1]).toMatchObject({ kind: 'density', points: [1, 0, 0], radius: 0, amount: 0.6, single: true })
    expect(store.strokes[1].mirror).toBeUndefined()
    expect(store.pointKind).toBe('density')
    await store.pointSettled()
    expect(store.pointValues).toMatchObject({ density: 0.6, set: { density: true, magnetism: false, direction: false } })
    await until(() => scripted.began.length === 3, 'the run after the value')
    expect(scripted.log.filter(line => line.startsWith('run')).at(-1)).toBe('run 3 with 2 strokes')
    // Another value for the same vertex is another step; the last one counts.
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

  it('keeps a value within what a brush can paint, and sets nothing without a vertex or a number', async () => {
    const store = await editing()
    store.setPoint('density', 1)                          // no vertex is selected
    expect(store.strokes).toHaveLength(0)
    expect(store.canUndo).toBe(false)
    store.selectPoint(0)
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
    await until(() => scripted.began.length === 2, 'the run after the value')
    // Another vertex is selected: what was being dragged is dropped.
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
    // Set to hold not at all, the vertex has no direction, and is marked without one.
    store.setPoint('direction', 0, 30)
    await store.pointSettled()
    expect(store.pointValues!.firmness).toBe(0)
    expect(store.pointAngle).toBe(0)
    expect(store.pointMarks[0].direction).toBeNull()
  })

  it('lets go of what is set on the selected vertex, of one kind, as one step', async () => {
    const store = await editing()
    store.addStroke({ id: 'a', kind: 'density', points: [1, 0, 0], radius: 4, amount: 1 })
    store.selectPoint(1)
    store.setPoint('density', 0.5)
    store.setPoint('density', 0.9)
    store.setPoint('magnetism', 1)
    store.selectPoint(2)
    store.setPoint('density', -1)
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

  it('marks the vertices that have a value of the shown kind, with the last value set for each', async () => {
    const store = await editing()
    store.selectPoint(1)
    store.setPoint('density', 0.5)
    store.setPoint('density', -0.75)
    store.selectPoint(2)
    store.setPoint('density', 1)
    store.setPoint('magnetism', 0.3)
    expect(store.pointKind).toBe('magnetism')
    expect(store.pointMarks.map(mark => [mark.vertex, mark.amount])).toEqual([[2, 0.3]])
    store.showPointKind('density')
    expect(store.pointMarks.map(mark => [mark.vertex, mark.amount])).toEqual([[1, -0.75], [2, 1]])
    expect(store.pointMarks[0]).toMatchObject({ position: [1, 0, 0], normal: [0, 0, 1], spacing: 0.5, direction: null })
    // A value whose vertex is gone is not marked, and none is outside the point edit.
    store.setStrokes([...store.strokes, { id: 'far', kind: 'density', points: [0.6, 0.6, 0.3], radius: 0, amount: 1, single: true }])
    expect(store.pointMarks).toHaveLength(2)
    activateTool('orbit')
    expect(store.pointMarks).toEqual([])
    expect(store.point?.vertex).toBe(2)                   // the selection is kept for the next time
  })

  it('says whether a point of the cloud starts on the selected vertex in the run that is shown', async () => {
    const store = await editing()
    expect(store.pointStarts).toBeNull()
    store.selectPoint(1)                                  // the one cube of the first scripted run starts at (1, 0, 0)
    expect(store.pointStarts).toBe(true)
    store.selectPoint(2)
    expect(store.pointStarts).toBe(false)
    store.selectPoint(1)
    await store.run()                                     // the second run starts at (2, 0, 0)
    expect(store.pointStarts).toBe(false)
  })

  it('reads the vertices again when the settings of the long gaps change, and keeps a vertex that is still there', async () => {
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
    expect(store.strokes).toHaveLength(0)
    await store.pointSettled()
    expect(store.vertices).not.toBeNull()                 // asked for again: the tool is still in the hand
    expect(scripted.log.filter(line => line.startsWith('vertices'))).toHaveLength(2)
  })
})

describe('the point edit with symmetry', () => {
  it('sets a value on the vertex and on its mirror image, as one step', async () => {
    const store = await editing()
    store.setSymmetry({ x: true })
    store.selectPoint(3)                                  // (0.25, 0.25, 0); its image (-0.25, 0.25, 0) is vertex 4
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([4])
    store.setPoint('density', 0.5)
    expect(store.strokes.map(stroke => stroke.points)).toEqual([[0.25, 0.25, 0], [-0.25, 0.25, 0]])
    expect(store.strokes.every(stroke => stroke.single && stroke.amount === 0.5 && stroke.mirror === undefined)).toBe(true)
    expect(new Set(store.strokes.map(stroke => stroke.id)).size).toBe(2)
    expect(store.pointMarks.map(mark => mark.vertex)).toEqual([3, 4])
    store.undo()
    expect(store.strokes).toHaveLength(0)
    store.redo()
    // Letting go lets go of both.
    store.resetPoint('density')
    expect(store.strokes).toHaveLength(0)
  })

  it('mirrors the direction with the vertex', async () => {
    const store = await editing()
    store.setSymmetry({ x: true })
    store.selectPoint(3)
    store.setPoint('direction', 1, 30)
    const [own, image] = store.strokes, way = directionAt([0, 0, 1], 30)
    close(own.points.slice(3).map((x, k) => (x - own.points[k]) / 0.5), way)
    close(image.points.slice(3).map((x, k) => (x - image.points[k]) / 0.5), [-way[0], way[1], way[2]])
  })

  it('sets a vertex on the mirror plane once, and leaves out an image that lies on no vertex', async () => {
    const store = await editing()
    store.setSymmetry({ x: true })
    store.selectPoint(2)                                  // (0, 1, 0): on the plane x = 0
    expect(store.pointMirrored).toEqual([])
    store.setPoint('magnetism', 1)
    expect(store.strokes).toHaveLength(1)
    store.selectPoint(1)                                  // (1, 0, 0): its image (-1, 0, 0) is no vertex
    expect(store.pointMirrored).toEqual([])
    store.setPoint('magnetism', 1)
    expect(store.strokes).toHaveLength(2)
    // With a second mirror on, only the images that are vertices are set.
    store.setSymmetry({ y: true })
    store.selectPoint(3)
    expect(store.pointMirrored.map(image => image.vertex)).toEqual([4])
    store.setPoint('density', 1)
    expect(store.strokes).toHaveLength(4)
  })
})

describe('what the point edit draws', () => {
  const vertices: VertexSet = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0.3, 0.3, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    spacing: new Float32Array([0.5, 0.5, 0.5, 0.25]), modelVertices: 3,
  }

  it('is a dot per vertex, a mark per value that is set, rings around the vertices in hand, and a cross per direction', () => {
    const marks = new VertexMarks({ value: 0 })
    expect(marks.counts()).toEqual({ dots: 0, marks: 0, rings: 0, crosses: false })
    marks.setVertices(vertices)
    expect(marks.counts().dots).toBe(4)
    const at = { position: [1, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3, spacing: 0.5 }
    marks.setMarks('density', [{ ...at, amount: 0.5, direction: null }, { ...at, position: [0, 1, 0], amount: -1, direction: null }])
    expect(marks.counts()).toMatchObject({ marks: 2, crosses: false })
    marks.setMarks('direction', [{ ...at, amount: 1, direction: [1, 0, 0] }])
    expect(marks.counts()).toMatchObject({ marks: 1, crosses: true })
    marks.setMarks('direction', [{ ...at, amount: 0, direction: null }])
    expect(marks.counts()).toMatchObject({ marks: 1, crosses: false })
    marks.setRings(at, at, [at, at])
    expect(marks.counts().rings).toBe(4)
    marks.setRings(null, null, [])
    marks.setVertices(null)
    marks.setMarks('density', [])
    expect(marks.counts()).toEqual({ dots: 0, marks: 0, rings: 0, crosses: false })
    marks.dispose()
  })

  it('draws a dot smaller than the vertices are apart, and what is set and selected larger than a dot', () => {
    expect(MARK_SIZES.dot.part).toBeLessThan(0.5)
    expect(MARK_SIZES.set.part).toBeGreaterThan(MARK_SIZES.dot.part)
    expect(MARK_SIZES.ring.part).toBeGreaterThan(MARK_SIZES.set.part)
    expect(MARK_SIZES.set.min).toBeGreaterThan(MARK_SIZES.dot.max * 0.5)
  })
})

describe('the density of the cloud', () => {
  it('goes from 0.1 to 100 percent, on a slider that has room for the small ones', () => {
    expect(PARAM_META.density).toMatchObject({ min: 0.1, max: 100, log: true, integer: false })
    expect(PARAM_META.density.step).toBeLessThanOrEqual(0.1)
  })
})
