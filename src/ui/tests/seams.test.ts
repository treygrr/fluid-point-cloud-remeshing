// The seam tools of the page (docs/DESIGN.md, section 1, item 15): the ring around the model and its handles, the way
// of a drawn line over the edges of the quads, and what the tools leave in the list of strokes.
import { createPinia, setActivePinia } from 'pinia'
import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'
import { beforeEach, describe, expect, it } from 'vitest'
import { cube } from '../../engine/testmeshes'
import type { Ring, Snapshot, Vec3 } from '../../engine/types'
import { useSeamStore } from '../seams'
import { useAppStore } from '../store'
import type { AppStore } from '../store'
import '../tools'
import { activateTool, activeTool } from '../tools/registry'
import type { ToolContext, ToolPointer } from '../tools/registry'
import { offsetAt, ringShape } from '../tools/ring'
import { snapped } from '../tools/snap'
import { installFakeWorker, scriptedSession } from './fakeEngine'
import type { Scripted } from './fakeEngine'

let scripted: Scripted
installFakeWorker(() => scripted.session)

// The cube from -1 to 1, seen from straight above: the pointer at x, y is over the place x / 100, y / 100 of its top.
const model = cube()
const bvh = new MeshBVH(new BufferGeometry()
  .setAttribute('position', new BufferAttribute(model.positions.slice(), 3))
  .setIndex(new BufferAttribute(model.indices.slice(), 1)))
const ring = (more: Partial<Ring> = {}): Ring =>
  ({ at: [0.3, 0.2, 1], normal: [0, 0, 1], axis: [1, 0, 0], turn: 0, handles: [{ along: 0, offset: 0 }], ...more })

/** A flat net of n by n quads over the top of the cube. */
function net(n = 10): Snapshot {
  const points: number[] = [], normals: number[] = [], quads: number[] = [], side = 2 / n, m = n + 1
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { points.push(-1 + i * side, -1 + j * side, 1); normals.push(0, 0, 1) }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) quads.push(j * m + i, j * m + i + 1, (j + 1) * m + i + 1, (j + 1) * m + i)
  return {
    points: Float32Array.from(points), normals: Float32Array.from(normals), sizes: new Float32Array(m * m).fill(side),
    axes: Float32Array.from(points.map((_, k) => (k % 3 === 0 ? 1 : 0))), kinds: new Uint8Array(m * m), quads: Uint32Array.from(quads),
  }
}
const drawn = (points: [number, number][]) => ({ points: points.map(([x, y]) => [x, y, 1] as Vec3), normals: points.map(() => [0, 0, 1] as Vec3) })
const snap = (points: [number, number][]) => snapped(drawn(points), net(), 3.4, p => p)

describe('a ring around the model', () => {
  it('is the cut through the place that was clicked, and turned a quarter the cut across it', () => {
    const x = ringShape(bvh, ring())!, y = ringShape(bvh, ring({ turn: 90 }))!
    expect(x.closed && y.closed).toBe(true)
    expect(x.length).toBeCloseTo(8, 4)
    for (const p of x.points) expect(p[1]).toBeCloseTo(0.2, 5)
    for (const p of y.points) expect(p[0]).toBeCloseTo(0.3, 5)
  })
  it('goes sideways through its handles and stays on the model', () => {
    const { points, handles } = ringShape(bvh, ring({ handles: [{ along: 0, offset: 0.3 }, { along: 0.5, offset: 0 }] }))!
    expect(handles[0][1]).toBeCloseTo(0.5, 4)
    for (const p of points) {
      expect(Math.max(...p.map(Math.abs))).toBeCloseTo(1, 4)
      expect(p[1]).toBeGreaterThan(0.2 - 1e-4)
      expect(p[1]).toBeLessThan(0.5 + 1e-4)
    }
  })
  it('between handles the offset never goes past either of them', () => {
    const handles = [{ along: 0.1, offset: 1 }, { along: 0.3, offset: -1 }, { along: 0.35, offset: 2 }]
    for (const h of handles) expect(offsetAt(handles, h.along)).toBeCloseTo(h.offset, 6)
    for (let a = 0; a < 1; a += 0.01) expect(Math.abs(offsetAt(handles, a) - 0.5)).toBeLessThanOrEqual(1.5 + 1e-9)
  })
})

describe('a drawn line on the quads', () => {
  it('lies on the row it was drawn near to', () => {
    const { points, closed } = snap([[-0.82, 0.23], [-0.2, 0.17], [0.4, 0.25], [0.81, 0.18]])
    expect(closed).toBe(false)
    expect(points.length).toBe(9)
    for (const p of points) expect(p[1]).toBeCloseTo(0.2, 5)
  })
  it('goes askew over the rows in a smooth line, not in a stair', () => {
    const { points } = snap([[-0.8, -0.8], [0.8, 0.8]])
    for (const p of points) expect(Math.abs(p[0] - p[1])).toBeLessThan(0.11)
  })
  it('that ends where it began is closed', () => {
    const { points, closed } = snap([[-0.6, -0.6], [0.6, -0.6], [0.6, 0.6], [-0.6, 0.6], [-0.6, -0.5]])
    expect(closed).toBe(true)
    expect(points.length).toBeGreaterThan(18)
  })
})

describe('the tools', () => {
  let store: AppStore, context: ToolContext
  const pointer = (x: number, y: number, ctrl = false, pressed = true): ToolPointer => {
    const hit = bvh.raycastFirst(new Ray(new Vector3(x / 100, y / 100, 5), new Vector3(0, 0, -1)), DoubleSide)
    return {
      hit: hit?.face ? { point: hit.point.toArray() as Vec3, normal: hit.face.normal.toArray() as Vec3, distance: hit.distance } : null,
      x, y, pressed, ctrl, shift: false, alt: false, pressure: 0.5, event: { clientX: x, clientY: y, buttons: pressed ? 1 : 0 } as PointerEvent,
    }
  }
  const drag = (places: [number, number][], ctrl = false): void => {
    const tool = activeTool.value
    tool.onDown?.(pointer(...places[0], ctrl), context)
    for (const at of places.slice(1)) tool.onMove?.(pointer(...at, ctrl), context)
    tool.onUp?.(pointer(...places[places.length - 1], ctrl), context)
  }

  beforeEach(async () => {
    setActivePinia(createPinia())
    localStorage.clear()
    scripted = scriptedSession()
    store = useAppStore()
    store.autoRun = false
    await store.loadSample('cube')
    const viewport = {
      pick: (x: number, y: number) => pointer(x, y).hit,
      project: (p: Vec3) => ({ x: p[0] * 100, y: p[1] * 100 }),
      seen: (p: Vec3) => p[2] > 0.99, right: () => [1, 0, 0], nearest: (p: Vec3) => p,
      shapeOf: (r: Ring) => ringShape(bvh, r), rayAt: (x: number, y: number) => ({ origin: [x / 100, y / 100, 5], direction: [0, 0, -1] }),
    }
    context = { store, viewport: viewport as unknown as ToolContext['viewport'] }
  })

  it('a drag with Seam leaves one line, a drag with Ctrl over it takes it away, and undo brings it back', () => {
    activateTool('seam')
    drag([[-60, 0], [-20, 5], [20, -5], [60, 0]])
    expect(store.strokes.map(s => s.kind)).toEqual(['seam'])
    drag([[0, 40], [0, 20], [0, 0], [0, -20]], true)
    expect(store.strokes).toEqual([])
    store.undo()
    expect(store.strokes.length).toBe(1)
  })
  it('a click with Loop Seam wraps a ring; Y turns it; a handle reshapes it; every one a step of undo', () => {
    const seams = useSeamStore()
    activateTool('loop')
    activeTool.value.onActivate?.(context)
    drag([[10, 20]])
    expect(store.strokes[0]).toMatchObject({ kind: 'seam', closed: true, ring: { turn: 0 } })
    expect(seams.handles.length).toBe(4)
    expect(activeTool.value.onKey?.('y', context)).toBe(true)
    expect(store.strokes[0].ring?.turn).toBe(90)
    drag([[10, 20], [25, 20], [40, 20]])
    expect(store.strokes.length).toBe(1)
    expect(Math.abs(store.strokes[0].ring!.handles[0].offset)).toBeCloseTo(0.3, 3)
    store.undo(); store.undo()
    expect(store.strokes[0].ring).toMatchObject({ turn: 0 })
    seams.setTurn(0)
  })
  it('a drag with Flow leaves a curve that reaches as far as is set', () => {
    useSeamStore().setReach(15)
    activateTool('flow')
    drag([[-60, 0], [0, 20], [60, 0]])
    expect(store.strokes[0]).toMatchObject({ kind: 'flow', radius: 15 })
    activateTool('orbit')
  })
})
