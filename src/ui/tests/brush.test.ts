// The brushes without a browser: a drag over a model becomes one stroke in the store. The places under the pointer
// are found as the viewport finds them, with a ray into the model; the engine is a session in the test's own thread.
import { createPinia, setActivePinia } from 'pinia'
import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareSource, SurfaceHit as Closest } from '../../engine/source'
import { cube } from '../../engine/testmeshes'
import type { PaintKind, Stroke, Vec3 } from '../../engine/types'
import { STROKE_DELAY, useAppStore } from '../store'
import type { AppStore } from '../store'
import '../tools'
import { BETWEEN_MOST, BRUSHES, POINT_GAP, POINT_STEP, makeBrush } from '../tools/brush'
import { activateTool, modifiersOf, toolForShortcut, visibleTools } from '../tools/registry'
import type { Tool, ToolContext, ToolPointer } from '../tools/registry'
import type { SurfaceHit, Viewport } from '../viewport/Viewport'
import { installFakeWorker, scriptedSession, until, wait } from './fakeEngine'
import type { Scripted } from './fakeEngine'

let scripted: Scripted
const workers = installFakeWorker(() => scripted.session)

// The cube from -1 to 1, seen from straight above: the pointer at x, y is over the place x, y of its top.
const model = cube()
const D = Math.sqrt(12)
const bvh = new MeshBVH(new BufferGeometry()
  .setAttribute('position', new BufferAttribute(model.positions.slice(), 3))
  .setIndex(new BufferAttribute(model.indices.slice(), 1)))
function pick(x: number, y: number): SurfaceHit | null {
  const hit = bvh.raycastFirst(new Ray(new Vector3(x, y, 5), new Vector3(0, 0, -1)), DoubleSide)
  if (!hit?.face) return null
  const { point, face: { normal } } = hit
  return { point: [point.x, point.y, point.z], normal: [normal.x, normal.y, normal.z], distance: hit.distance }
}

type Keys = Partial<Pick<ToolPointer, 'ctrl' | 'shift' | 'alt'>>
const pointer = (x: number, y: number, keys: Keys = {}, pressed = true): ToolPointer => ({
  hit: pick(x, y), x, y, pressed, ctrl: false, shift: false, alt: false, pressure: 0.5, event: {} as PointerEvent, ...keys,
})

let store: AppStore
let context: ToolContext

/** Presses at `from`, moves to `to` in `moves` equal steps, and releases there. */
function drag(tool: Tool, from: [number, number], to: [number, number], moves = 200, keys: Keys = {}): boolean {
  if (tool.onDown?.(pointer(...from, keys), context) === false) return false
  for (let n = 1; n <= moves; n++) {
    const t = n / moves
    tool.onMove?.(pointer(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, keys), context)
  }
  tool.onUp?.(pointer(...to, keys), context)
  return true
}
const pointsOf = (stroke: Stroke): Vec3[] =>
  Array.from({ length: stroke.points.length / 3 }, (_, i) => stroke.points.slice(i * 3, i * 3 + 3) as Vec3)
const between = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

beforeEach(async () => {
  setActivePinia(createPinia())
  localStorage.clear()
  activateTool('orbit')
  scripted = scriptedSession()
  store = useAppStore()
  store.autoRun = false
  await store.loadSample('cube')
  // The brushes do not touch the viewport: where the pointer is on the model comes with the pointer.
  context = { store, viewport: {} as Viewport }
})
afterEach(() => store.$dispose())

describe('a brush', () => {
  it('records a drag as one stroke whose points lie on the model', () => {
    const tool = makeBrush('density')
    expect(drag(tool, [-0.5, 0.2], [0.5, 0.2])).toBe(true)
    expect(store.strokes).toHaveLength(1)
    const [stroke] = store.strokes
    expect(stroke).toMatchObject({ kind: 'density', radius: 4, amount: 0.5 })
    const points = pointsOf(stroke)

    // On the surface, by the engine's own search of the model.
    const source = prepareSource(cube()), closest = new Closest()
    for (const [x, y, z] of points) {
      expect(source.closest(x, y, z, closest)).toBe(true)
      expect(closest.distance).toBeLessThan(1e-6 * D)
    }
    // From the press to the release, in the order drawn, a new point for every quarter of the radius.
    const step = (4 / 100) * D * POINT_STEP, move = 1 / 200
    expect(points[0][0]).toBeCloseTo(-0.5, 6)
    expect(points[0][1]).toBeCloseTo(0.2, 6)
    expect(points[0][2]).toBeCloseTo(1, 6)
    for (let i = 1; i < points.length; i++) {
      expect(points[i][0]).toBeGreaterThan(points[i - 1][0])
      expect(between(points[i], points[i - 1])).toBeGreaterThanOrEqual(step)
      expect(between(points[i], points[i - 1])).toBeLessThan(step + move + 1e-6)
    }
    expect(points).toHaveLength(Math.floor(1 / (Math.ceil(step / move - 1e-9) * move) + 1e-9) + 1)
    expect(between(points.at(-1)!, [0.5, 0.2, 1])).toBeLessThan(step)
  })

  it('takes its radius and strength from the brush of the store', () => {
    store.setBrush({ radius: 10, strength: 0.8 })
    drag(makeBrush('magnetism'), [-0.5, 0], [0.5, 0])
    expect(store.strokes[0]).toMatchObject({ kind: 'magnetism', radius: 10, amount: 0.8 })
    // A wider brush takes fewer points for the same way.
    expect(store.strokes[0].points.length / 3).toBe(Math.floor(1 / (Math.ceil(0.025 * D / 0.005) * 0.005)) + 1)
  })

  it('takes away with Ctrl, Cmd or Alt held at the press', () => {
    const tool = makeBrush('density')
    drag(tool, [-0.5, 0], [0.5, 0], 50, { ctrl: true })
    drag(tool, [-0.5, 0], [0.5, 0], 50, { alt: true })
    drag(tool, [-0.5, 0], [0.5, 0], 50, { shift: true })
    drag(tool, [-0.5, 0], [0.5, 0], 50)
    expect(store.strokes.map(stroke => stroke.amount)).toEqual([-0.5, -0.5, 0.5, 0.5])
    // Cmd reaches a tool as Ctrl.
    const none = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }
    expect(modifiersOf({ ...none, metaKey: true })).toEqual({ ctrl: true, shift: false, alt: false })
    expect(modifiersOf({ ...none, ctrlKey: true })).toEqual({ ctrl: true, shift: false, alt: false })
    expect(modifiersOf({ ...none, altKey: true })).toEqual({ ctrl: false, shift: false, alt: true })
    expect(modifiersOf(none)).toEqual({ ctrl: false, shift: false, alt: false })

    // What counts is the press: a key let go or pressed on the way changes nothing.
    tool.onDown?.(pointer(-0.5, 0, { ctrl: true }), context)
    tool.onMove?.(pointer(0, 0), context)
    tool.onUp?.(pointer(0.5, 0), context)
    tool.onDown?.(pointer(-0.5, 0), context)
    tool.onMove?.(pointer(0, 0, { alt: true }), context)
    tool.onUp?.(pointer(0.5, 0, { alt: true }), context)
    expect(store.strokes.slice(4).map(stroke => stroke.amount)).toEqual([-0.5, 0.5])
    expect(store.strokes.slice(4).map(stroke => stroke.points.length)).toEqual([9, 9])
  })

  it('a click is a dab of one point, which the direction brush does not lay', () => {
    for (const kind of ['density', 'magnetism'] as const) {
      const tool = makeBrush(kind)
      tool.onDown?.(pointer(0.25, -0.5), context)
      tool.onUp?.(pointer(0.25, -0.5), context)
    }
    expect(store.strokes.map(stroke => stroke.kind)).toEqual(['density', 'magnetism'])
    for (const stroke of store.strokes) {
      expect(stroke.points).toHaveLength(3)
      expect(between(pointsOf(stroke)[0], [0.25, -0.5, 1])).toBeLessThan(1e-6)
    }

    const direction = makeBrush('direction')
    direction.onDown?.(pointer(0.25, -0.5), context)
    expect(store.strokeInHand).not.toBeNull()
    direction.onUp?.(pointer(0.25, -0.5), context)
    expect(store.strokes).toHaveLength(2)
    expect(store.strokeInHand).toBeNull()
    // A drag lays it, with its points in the order drawn: that is the direction.
    drag(direction, [0.5, 0.5], [-0.5, -0.5])
    expect(store.strokes).toHaveLength(3)
    const drawn = pointsOf(store.strokes[2])
    expect(drawn.length).toBeGreaterThan(10)
    for (let i = 1; i < drawn.length; i++) expect(drawn[i][0]).toBeLessThan(drawn[i - 1][0])
  })

  it('lets a press beside the model go, and takes no point there', () => {
    const tool = makeBrush('density')
    expect(pick(3, 0)).toBeNull()
    expect(drag(tool, [3, 0], [0, 0])).toBe(false)        // the pane then leaves the press to the camera
    tool.onMove?.(pointer(0, 0, {}, false), context)      // and the pointer passing over the model paints nothing
    tool.onUp?.(pointer(0, 0, {}, false), context)
    expect(store.strokes).toHaveLength(0)
    expect(store.strokeInHand).toBeNull()

    // A drag that runs off the model and comes back keeps the places on it.
    tool.onDown?.(pointer(0.9, 0), context)
    for (let x = 0.9; x < 1.5; x += 0.01) tool.onMove?.(pointer(x, 0), context)
    for (let x = 1.5; x > 0.9; x -= 0.01) tool.onMove?.(pointer(x, 0.5), context)
    tool.onUp?.(pointer(0.9, 0.5), context)
    const points = pointsOf(store.strokes[0])
    expect(points.length).toBeGreaterThan(4)
    for (const point of points) {
      expect(point[2]).toBeCloseTo(1, 6)
      expect(Math.abs(point[0])).toBeLessThanOrEqual(1 + 1e-6)
    }
    expect(points.some(point => point[1] > 0.4)).toBe(true)
  })

  it('shows the stroke in hand while dragging, with one paint request on its way at a time', async () => {
    store.setTool('density')
    const tool = makeBrush('density')
    drag(tool, [-0.8, -0.8], [0.8, -0.8])                 // one stroke is there already
    await store.paintSettled()
    expect(store.paintValues?.values[0]).toBe(1)
    const asked = (): number => workers.sent().filter(message => message.type === 'paint').length
    const before = asked()

    tool.onDown?.(pointer(-0.8, 0), context)
    const first = store.strokeInHand
    expect(first?.points).toHaveLength(3)
    expect(first).toMatchObject({ kind: 'density', radius: 4, amount: 0.5 })
    let seen = 0, most = 3
    for (let n = 1; n <= 320; n++) {
      tool.onMove?.(pointer(-0.8 + n * 0.005, 0), context)
      const length = store.strokeInHand!.points.length
      expect(length).toBeGreaterThanOrEqual(most)         // it only grows
      most = length
      if (n % 8 === 0) await wait(1)
      if (store.paintValues?.values[0] === 2) seen++
    }
    expect(seen).toBeGreaterThan(100)                     // painted on the model while the drag goes on
    expect(first?.points).toHaveLength(3)                 // what the store was given is never changed afterwards
    expect(store.strokes).toHaveLength(1)
    await store.paintSettled()
    expect(store.paintValues?.values[0]).toBe(2)
    expect(workers.paintsAtOnce()).toBe(1)
    expect(asked() - before).toBeLessThan(most / 3)       // fewer requests than points: the newest overtakes

    // On release it joins the list. The paint does not go away in between.
    tool.onUp?.(pointer(0.8, 0), context)
    expect(store.strokeInHand).toBeNull()
    expect(store.strokes).toHaveLength(2)
    expect(store.strokes[1].points).toHaveLength(most)
    expect(store.paintValues?.values[0]).toBe(2)
    await store.paintSettled()
    expect([...store.paintValues!.values]).toEqual([2, 2, 0])
    const last = workers.sent().filter(message => message.type === 'paint').at(-1)
    expect(last?.type === 'paint' && last.guides.strokes).toHaveLength(2)
  })

  it('drops the stroke in hand on Escape, and when the brush is put down', () => {
    const tool = makeBrush('magnetism')
    tool.onDown?.(pointer(-0.5, 0), context)
    tool.onMove?.(pointer(0, 0), context)
    expect(store.strokeInHand?.points).toHaveLength(6)
    tool.onCancel?.(context)                              // Escape during a press, or the system took the pointer
    expect(store.strokeInHand).toBeNull()
    tool.onMove?.(pointer(0.3, 0), context)
    tool.onUp?.(pointer(0.5, 0), context)
    expect(store.strokes).toHaveLength(0)

    tool.onDown?.(pointer(-0.5, 0), context)
    tool.onDeactivate?.(context)
    tool.onUp?.(pointer(0.5, 0), context)
    expect(store.strokes).toHaveLength(0)
    expect(store.canUndo).toBe(false)
  })

  it('on release a run starts by itself, with the stroke', async () => {
    store.autoRun = true
    await store.run()
    const runs = scripted.began.length, at = performance.now()
    drag(makeBrush('density'), [-0.5, 0], [0.5, 0])
    expect(store.status).toBe('done')
    await until(() => scripted.began.length === runs + 1, 'the run after the stroke')
    expect(scripted.began.at(-1)! - at).toBeGreaterThanOrEqual(STROKE_DELAY - 5)
    expect(scripted.log.at(-1)).toBe(`run ${runs + 1} with 1 strokes`)
    await until(() => store.status === 'done', 'its end')
    store.undo()                                          // the whole stroke
    expect(store.strokes).toHaveLength(0)
    await until(() => scripted.began.length === runs + 2, 'the run after undo')
    expect(scripted.log.at(-1)).toBe(`run ${runs + 2} with 0 strokes`)
    await until(() => store.status === 'done', 'its end')
  })

  it('gives every stroke a name of its own', () => {
    const tool = makeBrush('density')
    drag(tool, [-0.5, 0], [0.5, 0], 20)
    const taken = store.strokes[0].id.replace(/\d+$/, n => String(Number(n) + 1))
    store.setStrokes([...store.strokes, { id: taken, kind: 'density', points: [0, 0, 1], radius: 4, amount: 1 }])
    drag(tool, [-0.5, 0.3], [0.5, 0.3], 20)
    drag(makeBrush('direction'), [-0.5, 0.6], [0.5, 0.6], 20)
    expect(new Set(store.strokes.map(stroke => stroke.id)).size).toBe(4)
  })
})

describe('a brush with symmetry', () => {
  it('lays one stroke that says which planes mirror it, as they are at the press', () => {
    drag(makeBrush('density'), [0.2, 0.2], [0.6, 0.2], 50)
    expect(store.strokes[0].mirror).toBeUndefined()
    expect('mirror' in store.strokes[0]).toBe(false)
    store.setSymmetry({ x: true })
    const tool = makeBrush('density')
    tool.onDown!(pointer(0.2, -0.2), context)
    expect(store.strokeInHand?.mirror).toEqual([0, null, null])       // the cube is from -1 to 1: its middle is 0
    store.setSymmetry({ x: false, z: true })                           // changed while the stroke is drawn
    tool.onMove!(pointer(0.6, -0.2), context)
    tool.onUp!(pointer(0.6, -0.2), context)
    expect(store.strokes).toHaveLength(2)
    expect(store.strokes[1].mirror).toEqual([0, null, null])
    // Its points are those under the pointer: the images are the engine's to lay.
    for (const [x] of pointsOf(store.strokes[1])) expect(x).toBeGreaterThan(0)
    drag(makeBrush('magnetism'), [0.2, 0.5], [0.6, 0.5], 50)
    expect(store.strokes[2].mirror).toEqual([null, null, 0])
    // One step each: undo takes the stroke away with all its images.
    store.undo()
    expect(store.strokes).toHaveLength(2)
  })
})

describe('a narrow brush', () => {
  // The viewport of these tests is asked for the model under a place on the page: the page is the top of the cube,
  // one unit a hundred pixels.
  const SCALE = 100
  const onPage = (x: number, y: number, keys: Keys = {}): ToolPointer =>
    ({ ...pointer(x, y, keys), event: { clientX: x * SCALE, clientY: y * SCALE } as PointerEvent })
  let asked = 0
  beforeEach(() => {
    asked = 0
    context = { store, viewport: { pick: (x: number, y: number) => { asked++; return pick(x / SCALE, y / SCALE) } } as Viewport }
  })

  it('goes down to a thousandth of the size of the model', () => {
    store.setBrush({ radius: 0.1 })
    drag(makeBrush('density'), [0, 0], [0.02, 0], 40)
    expect(store.strokes[0].radius).toBe(0.1)
    const points = pointsOf(store.strokes[0]), step = 0.001 * D * POINT_STEP
    expect(points.length).toBeGreaterThan(10)
    for (let i = 1; i < points.length; i++) expect(between(points[i], points[i - 1])).toBeGreaterThanOrEqual(step)
  })

  it('leaves no gap where the pointer went fast: the places under its way are taken too', () => {
    store.setBrush({ radius: 0.5 })
    const r = 0.005 * D, tool = makeBrush('density')
    tool.onDown!(onPage(-0.3, 0.2), context)
    tool.onMove!(onPage(0.3, 0.2), context)               // one move over a way of 35 radii
    tool.onUp!(onPage(0.3, 0.2), context)
    const points = pointsOf(store.strokes[0])
    expect(asked).toBe(Math.ceil(0.6 / (r * POINT_GAP)) - 1)
    expect(asked).toBeLessThan(BETWEEN_MOST)
    expect(points).toHaveLength(asked + 2)
    expect(points[0][0]).toBeCloseTo(-0.3, 6)
    expect(points.at(-1)![0]).toBeCloseTo(0.3, 6)
    for (let i = 1; i < points.length; i++) {
      expect(points[i][0]).toBeGreaterThan(points[i - 1][0])
      expect(points[i][1]).toBeCloseTo(0.2, 6)
      expect(points[i][2]).toBeCloseTo(1, 6)
      expect(between(points[i], points[i - 1])).toBeLessThanOrEqual(r * POINT_GAP * (1 + 1e-6))
    }
  })

  it('fills in at most a set number of places for one move, and none for a move of less than a radius', () => {
    store.setBrush({ radius: 0.1 })
    const tool = makeBrush('density')
    tool.onDown!(onPage(-0.9, 0), context)
    tool.onMove!(onPage(0.9, 0), context)                 // 520 radii in one move
    expect(asked).toBe(BETWEEN_MOST)
    expect(store.strokeInHand!.points.length / 3).toBe(BETWEEN_MOST + 2)
    tool.onCancel!(context)
    // A slow drag asks the viewport for nothing.
    asked = 0
    store.setBrush({ radius: 4 })
    const slow = makeBrush('density')
    slow.onDown!(onPage(-0.5, 0), context)
    for (let n = 1; n <= 100; n++) slow.onMove!(onPage(-0.5 + n / 100, 0), context)
    slow.onUp!(onPage(0.5, 0), context)
    expect(asked).toBe(0)
    expect(store.strokes.at(-1)!.points.length / 3).toBeGreaterThan(10)
  })

  it('takes nothing where the way between two moves leaves the model', () => {
    store.setBrush({ radius: 0.5 })
    context = { store, viewport: { pick: (x: number, y: number) => (Math.abs(x) < 20 ? null : pick(x / SCALE, y / SCALE)) } as Viewport }
    const tool = makeBrush('density')
    tool.onDown!(onPage(-0.5, 0), context)
    tool.onMove!(onPage(0.5, 0), context)
    tool.onUp!(onPage(0.5, 0), context)
    const xs = pointsOf(store.strokes[0]).map(point => point[0])
    expect(xs.length).toBeGreaterThan(10)
    expect(xs.some(x => Math.abs(x) < 0.2 - 1e-9)).toBe(false)
  })
})

describe('the three brushes', () => {
  it('are tools of the bar with the keys D, M and F, and the left button is theirs', () => {
    const kinds: PaintKind[] = ['density', 'magnetism', 'direction']
    // After the brushes comes the point edit, which is no brush.
    expect(visibleTools.value.map(tool => tool.id)).toEqual(['orbit', 'density', 'density-lower', 'merge', 'magnetism', 'direction', 'point', 'seam', 'loop', 'flow'])
    expect(kinds.map(kind => BRUSHES[kind].shortcut)).toEqual(['d', 'm', 'f'])
    for (const kind of kinds) {
      const tool = toolForShortcut(BRUSHES[kind].shortcut)
      expect(tool?.id).toBe(kind)
      expect(tool?.onDown).toBeTypeOf('function')
      expect(tool?.label).toBe(BRUSHES[kind].label)
    }
    expect(visibleTools.value[0].onDown).toBeUndefined()  // with no brush the mouse turns the view
    expect(kinds.map(kind => BRUSHES[kind].colour)).toEqual(['#35c46a', '#4aa3ff', '#c77dff'])
  })

  it('merge counts only its width: its strength is always full, and with a key held it erases', () => {
    store.setBrush({ strength: 0.3 })
    drag(toolForShortcut('g')!, [-0.5, 0], [0.5, 0], 50)
    drag(toolForShortcut('g')!, [-0.5, 0], [0.5, 0], 50, { ctrl: true })
    expect(store.strokes.map(({ kind, amount }) => [kind, amount])).toEqual([['merge', 1], ['merge', -1]])
  })

  it('higher and lower density are brushes of their own that paint the same density, up and down', () => {
    activateTool(toolForShortcut('s')!.id)
    expect([store.brushTool, store.tool, store.paintKind]).toEqual(['density-lower', 'density', 'density'])
    drag(toolForShortcut('s')!, [-0.5, 0], [0.5, 0], 50)
    expect(store.strokes[0]).toMatchObject({ kind: 'density', amount: -0.5 })
    expect(store.strokes[0].erase).toBeUndefined()
    drag(toolForShortcut('s')!, [-0.5, 0], [0.5, 0], 50, { ctrl: true })         // with a key held it erases its own
    expect(store.strokes[1]).toMatchObject({ kind: 'density', amount: 0.5, erase: true })
    store.setTool('density')
    expect(store.brushTool).toBe('density')
    drag(toolForShortcut('d')!, [-0.5, 0], [0.5, 0], 50)
    // Each clears what is its own, as one step.
    store.clearBrush('density')
    expect(store.strokes.map(stroke => stroke.amount)).toEqual([-0.5, 0.5])      // the eraser goes with its brush
    store.undo()
    store.clearBrush('density-lower')
    expect(store.strokes.map(stroke => stroke.amount)).toEqual([0.5])
    store.setTool(null)
    expect(store.brushTool).toBeNull()
  })

  it('a key selects the brush in the store, and the registered tool paints with it', () => {
    activateTool(toolForShortcut('m')!.id)
    expect(store.tool).toBe('magnetism')
    drag(toolForShortcut('m')!, [-0.5, 0], [0.5, 0], 50, { alt: true })
    expect(store.strokes[0]).toMatchObject({ kind: 'magnetism', amount: -0.5 })
    activateTool('orbit')
    expect(store.tool).toBeNull()
  })
})
