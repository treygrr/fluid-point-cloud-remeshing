// The run context and what a session keeps of it between runs, the cloud as a table, and a run from the seed to its
// final snapshot on the steps as they stand. What is asserted holds for a step that is a STUB and for one that is
// written out.
import { describe, expect, it, vi } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import { digest } from '../../../src/engine/invariants'
import { createSession, MAX_PASSES } from '../../../src/engine/pipeline'
import { contextOf, fieldOf, newCache, paintOf, prepareContext } from '../../../src/engine/remesh/context'
import { Cloud, K, KIND, pointsFor, toSnapshot } from '../../../src/engine/remesh/contract'
import * as paint from '../../../src/engine/remesh/paint'
import { scramble, seed } from '../../../src/engine/remesh/seed'
import { prepareSource } from '../../../src/engine/source'
import { blobSmall, cube, SAMPLE_NAMES, TEST_MESHES } from '../../../src/engine/testmeshes'
import type { Guides, Params, RunEvent, Snapshot, Stroke } from '../../../src/engine/types'

// paintStrokes as it is, with every call written down.
vi.mock('../../../src/engine/remesh/paint', async actual => {
  const real = await actual<typeof import('../../../src/engine/remesh/paint')>()
  return { ...real, paintStrokes: vi.fn(real.paintStrokes) }
})
const painted = vi.mocked(paint.paintStrokes)

const NONE: Guides = { strokes: [] }
const stroke = (id: string, kind: Stroke['kind'] = 'density', x = 0): Stroke =>
  ({ id, kind, points: [x, 0, 1, x + 0.1, 0, 1], radius: 5, amount: 1 })
/** As a stroke arrives from the page: a copy, equal in everything. */
const copy = (strokes: Stroke[]): Stroke[] => structuredClone(strokes)

/** The stages that preparing the context goes through, and the context. */
function prepare(source: ReturnType<typeof prepareSource>, partial: Partial<Params>, guides: Guides, cache = newCache()) {
  const steps = prepareContext(source, makeParams(partial), guides, cache), stages: string[] = []
  for (;;) {
    const step = steps.next()
    if (step.done) return { stages, ctx: step.value }
    stages.push(step.value)
  }
}
const ALL = ['Reading the Surface', 'Finding Long Gaps', 'Ordering the Vertices', 'Reading the Paint', 'Laying Directions']

describe('the run context', () => {
  const source = prepareSource(blobSmall())

  it('holds everything a step needs, each table of the size it says', () => {
    const ctx = contextOf(source, makeParams({ density: 30 }))
    const { field, candidates, rank, lines, sizing, cross } = ctx
    expect(ctx.percentOfD).toBe(source.diagonal / 100)
    expect(ctx.percentOfS).toBe(source.area / 100)
    expect(ctx.guides).toEqual(NONE)
    expect(ctx.targetCount).toBe(pointsFor(candidates.count, 30))

    // F keeps the vertices of the model, with their ids.
    expect(field.sourceVertices).toBe(source.vertexCount)
    expect(field.positions.subarray(0, source.positions.length)).toEqual(source.positions)
    expect(field.positions).toHaveLength(field.vertexCount * 3)
    expect(field.indices).toHaveLength(field.triangleCount * 3)

    expect(candidates.count).toBeGreaterThanOrEqual(source.vertexCount)
    expect(candidates.modelVertices).toBe(source.vertexCount)
    expect(candidates.count).toBe(candidates.modelVertices + candidates.filled)
    expect(candidates.positions.subarray(0, source.positions.length)).toEqual(source.positions)
    expect(candidates.nearest).toHaveLength(field.vertexCount)
    expect(candidates.typicalEdge).toBeGreaterThan(0)
    let area = 0
    for (const a of candidates.areas) area += a
    expect(area / source.area).toBeCloseTo(1, 4)

    expect([...rank].sort((a, b) => a - b)).toEqual([...rank.keys()])      // a permutation
    expect(lines.edgeLine).toHaveLength(source.edges.count)
    expect(lines.chainStart).toHaveLength(lines.chainClosed.length + 1)
    expect(ctx.paint.strokes).toEqual([])
    expect(ctx.paint.density).toHaveLength(field.vertexCount)
    expect(ctx.paint.direction).toHaveLength(field.vertexCount * 2)
    expect(sizing.share).toHaveLength(candidates.count)
    expect(sizing.base).toHaveLength(candidates.count)
    expect(sizing.spacing).toHaveLength(field.vertexCount)
    expect(sizing.fit).toBeGreaterThan(0)

    // The cross field: a unit tangent at every vertex of F.
    expect(cross).toHaveLength(field.vertexCount * 3)
    for (let v = 0; v < field.vertexCount; v++) {
      const [x, y, z] = cross.subarray(v * 3, v * 3 + 3), n = field.vertexNormals.subarray(v * 3, v * 3 + 3)
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5)
      expect(Math.abs(x * n[0] + y * n[1] + z * n[2])).toBeLessThan(1e-5)
    }
  })

  it('is made in the order of the pipeline, and what a session holds is not made again', () => {
    const cache = newCache()
    const first = prepare(source, {}, NONE, cache)
    expect(first.stages).toEqual(ALL)
    expect(cache.source).toBe(source)

    const again = prepare(source, {}, NONE, cache)
    expect(again.stages).toEqual([])
    for (const part of ['field', 'candidates', 'rank', 'lines', 'paint', 'cross'] as const) {
      expect(again.ctx[part], part).toBe(first.ctx[part])
    }
    expect(again.ctx.sizing).not.toBe(first.ctx.sizing)                   // share and spacing belong to a run
    expect(again.ctx.sizing).toEqual(first.ctx.sizing)

    // Another density needs nothing that was kept made again.
    const dense = prepare(source, { density: 80 }, NONE, cache)
    expect(dense.stages).toEqual([])
    expect(dense.ctx.targetCount).toBe(pointsFor(dense.ctx.candidates.count, 80))
    expect(dense.ctx.rank).toBe(first.ctx.rank)
  })

  it('finds the long gaps again when their settings change, and only then', () => {
    const cache = newCache()
    const first = prepare(source, { fillGaps: true, gapLength: 4 }, NONE, cache)
    const longer = prepare(source, { fillGaps: true, gapLength: 9 }, NONE, cache)
    expect(longer.stages).toEqual(['Finding Long Gaps', 'Ordering the Vertices', 'Laying Directions'])
    expect(longer.ctx.field).toBe(first.ctx.field)
    expect(longer.ctx.paint).toBe(first.ctx.paint)
    // What hangs on the candidates is made again with them.
    for (const part of ['candidates', 'rank', 'lines', 'cross'] as const) {
      expect(longer.ctx[part], part).not.toBe(first.ctx[part])
    }
    expect(cache.candidates).toBe(longer.ctx.candidates)
    expect(cache.rank).toBe(longer.ctx.rank)
    expect(cache.cross).toBe(longer.ctx.cross)
    expect(prepare(source, { fillGaps: false, gapLength: 9 }, NONE, cache).stages)
      .toEqual(['Finding Long Gaps', 'Ordering the Vertices', 'Laying Directions'])
    // A gap is never long from less than K.GAP_LENGTH_MIN edges: below it every length is that one.
    prepare(source, { fillGaps: false, gapLength: K.GAP_LENGTH_MIN }, NONE, cache)
    expect(prepare(source, { fillGaps: false, gapLength: 0.5 }, NONE, cache).stages).toEqual([])
  })

  it('reads the paint again when the strokes change, and lays directions again only for a direction stroke', () => {
    const cache = newCache()
    const bare = prepare(source, {}, NONE, cache)
    const one = prepare(source, {}, { strokes: [stroke('a')] }, cache)
    expect(one.stages).toEqual(['Reading the Paint'])
    expect(one.ctx.cross).toBe(bare.ctx.cross)
    expect(one.ctx.paint.strokes).toEqual([stroke('a')])
    expect(prepare(source, {}, { strokes: copy([stroke('a')]) }, cache).stages).toEqual([])

    const turned = prepare(source, {}, { strokes: [stroke('a'), stroke('b', 'direction')] }, cache)
    expect(turned.stages).toEqual(['Reading the Paint', 'Laying Directions'])
    // A magnetism stroke after it leaves the directions as they are.
    const three = [stroke('a'), stroke('b', 'direction'), stroke('c', 'magnetism')]
    const sticky = prepare(source, {}, { strokes: three }, cache)
    expect(sticky.stages).toEqual(['Reading the Paint'])
    expect(sticky.ctx.cross).toBe(turned.ctx.cross)
    // The same direction stroke with another amount is another stroke.
    const weaker = { ...stroke('b', 'direction'), amount: 0.5 }
    expect(prepare(source, {}, { strokes: [stroke('a'), weaker] }, cache).stages).toEqual(['Reading the Paint', 'Laying Directions'])
  })

  it('a list of strokes that extends the one before is replayed from it, and what a run was given stays as it was', () => {
    const cache = newCache(), a = stroke('a'), b = stroke('b', 'magnetism', 0.3), c = stroke('c', 'direction', 0.6)
    const first = prepare(source, {}, { strokes: [a] }, cache)
    const kept = structuredClone(first.ctx.paint)
    painted.mockClear()
    const second = prepare(source, {}, { strokes: copy([a, b, c]) }, cache)
    expect(painted).toHaveBeenCalledTimes(1)
    expect(painted).toHaveBeenLastCalledWith(source, first.ctx.field, [a, b, c], first.ctx.paint)
    expect(second.ctx.paint).not.toBe(first.ctx.paint)
    expect(second.ctx.paint.strokes).toEqual([a, b, c])
    for (const field of ['density', 'magnetism', 'direction'] as const) {
      expect(second.ctx.paint[field], field).not.toBe(first.ctx.paint[field])        // a copy, not the same memory
      expect(second.ctx.paint[field].buffer, field).not.toBe(first.ctx.paint[field].buffer)
    }
    expect(first.ctx.paint).toEqual(kept)
    // The same again from a new session paints the whole list from nothing, and gives the same.
    const fresh = prepare(source, {}, { strokes: [a, b, c] }, newCache())
    expect(painted).toHaveBeenLastCalledWith(source, fresh.ctx.field, [a, b, c], null)
    expect(fresh.ctx.paint).toEqual(second.ctx.paint)
    expect(fresh.ctx.cross).toEqual(second.ctx.cross)
  })

  it('a new model empties what was kept', () => {
    const cache = newCache(), other = prepareSource(cube(4))
    const first = prepare(source, {}, { strokes: [stroke('a')] }, cache)
    const second = prepare(other, {}, { strokes: [stroke('a')] }, cache)
    expect(second.stages).toEqual(ALL)
    expect(cache.source).toBe(other)
    expect(second.ctx.field).not.toBe(first.ctx.field)
    expect(second.ctx.candidates.modelVertices).toBe(other.vertexCount)
    expect(second.ctx.paint).not.toBe(first.ctx.paint)
  })

  it('is not disturbed by a paint request that comes while it is being made', () => {
    const cache = newCache(), mine = [stroke('a'), stroke('b', 'direction')], theirs = [stroke('z', 'direction', 0.5)]
    const steps = prepareContext(source, makeParams(), { strokes: mine }, cache)
    expect(steps.next().value).toBe('Reading the Surface')
    const field = fieldOf(source, cache)                                  // a request makes F first
    for (let step = steps.next(); ; step = steps.next()) {
      // At every stage from here on a request for the paint of other strokes takes the cache.
      paintOf(source, theirs, cache)
      if (!step.done) continue
      const ctx = step.value
      expect(ctx.field).toBe(field)
      expect(ctx.paint.strokes).toEqual(mine)
      expect(cache.paint?.strokes).toEqual(theirs)
      // The directions it laid are those of its own strokes: the next run with them finds them.
      expect(prepare(source, {}, { strokes: mine }, cache).ctx.cross).toBe(ctx.cross)
      break
    }
  })
})

describe('what is kept of the paint', () => {
  const source = prepareSource(cube(4))

  it('F is made once per model', () => {
    const cache = newCache(), field = fieldOf(source, cache)
    expect(fieldOf(source, cache)).toBe(field)
    expect(cache.source).toBe(source)
    const other = prepareSource(cube(3))
    expect(fieldOf(other, cache)).not.toBe(field)
    expect(cache.source).toBe(other)
  })

  it('the same list is not painted again; a longer one is replayed from where the kept one ends', () => {
    const cache = newCache(), a = stroke('a'), b = stroke('b', 'magnetism'), c = stroke('c', 'direction')
    painted.mockClear()
    const first = paintOf(source, [a, b], cache)
    expect(painted).toHaveBeenLastCalledWith(source, fieldOf(source, cache), [a, b], null)
    expect(first.strokes).toEqual([a, b])
    expect(cache.paint).toBe(first)

    expect(paintOf(source, copy([a, b]), cache)).toBe(first)
    expect(painted).toHaveBeenCalledTimes(1)

    const longer = paintOf(source, copy([a, b, c]), cache)
    expect(painted).toHaveBeenLastCalledWith(source, fieldOf(source, cache), [a, b, c], first)
    expect(longer).not.toBe(first)
    expect(first.strokes).toEqual([a, b])                                  // what was handed out stays as it was
    expect(cache.paint).toBe(longer)
  })

  it('a list that does not start with the kept one is painted from nothing', () => {
    const cache = newCache(), a = stroke('a'), b = stroke('b'), c = stroke('c')
    const changes: [string, Stroke[]][] = [
      ['shorter', [a]], ['another last stroke', [a, c]], ['another first stroke', [c, b]], ['none', []],
      ['a point moved', [a, { ...b, points: [...b.points.slice(0, 5), 9] }]],
      ['a point more', [a, { ...b, points: [...b.points, 0, 0, 0] }]],
      ['another radius', [a, { ...b, radius: 6 }]], ['another amount', [a, { ...b, amount: -1 }]],
      ['another kind', [a, { ...b, kind: 'magnetism' }]], ['another id', [a, { ...b, id: 'x' }]],
    ]
    for (const [what, list] of changes) {
      paintOf(source, [a, b], cache)
      painted.mockClear()
      expect(paintOf(source, list, cache).strokes, what).toEqual(list)
      expect(painted, what).toHaveBeenCalledTimes(1)
      expect(painted.mock.calls[0][3], what).toBeNull()
    }
  })
})

describe('the cloud as a table', () => {
  const columns = (cloud: Cloud): [string, ArrayLike<number>, number][] => [
    ['positions', cloud.positions, 3], ['normals', cloud.normals, 3], ['origins', cloud.origins, 1],
    ['starts', cloud.starts, 3], ['goals', cloud.goals, 3], ['sizes', cloud.sizes, 1], ['axes', cloud.axes, 3],
    ['kinds', cloud.kinds, 1], ['magnets', cloud.magnets, 1], ['sides', cloud.sides, 9], ['sideCount', cloud.sideCount, 1],
    ['lineEdge', cloud.lineEdge, 1], ['lineAt', cloud.lineAt, 1], ['lineVertex', cloud.lineVertex, 1],
    ['triangles', cloud.triangles, 1],
  ]
  /** Every number of a row range, 7 everywhere. */
  const fill = (cloud: Cloud, from: number, to: number): void => {
    for (const [, column, width] of columns(cloud)) (column as Float32Array).fill(7, from * width, to * width)
  }
  const all = (cloud: Cloud, from: number, to: number, value: number): void => {
    for (const [name, column, width] of columns(cloud)) {
      expect(column.length, name).toBeGreaterThanOrEqual(to * width)
      for (let i = from * width; i < to * width; i++) expect(column[i], `${name}[${i}]`).toBe(value)
    }
  }

  it('rows that stay keep what they hold, and new rows are zero, in every column', () => {
    const cloud = new Cloud()
    cloud.resize(4)
    expect([cloud.count, cloud.added, cloud.rows]).toEqual([4, 0, 4])
    all(cloud, 0, 4, 0)
    fill(cloud, 0, 4)
    cloud.resize(9)
    all(cloud, 0, 4, 7)
    all(cloud, 4, 9, 0)
    fill(cloud, 4, 9)
    cloud.resize(2)
    cloud.resize(9)                                            // what was cut off does not come back
    all(cloud, 0, 2, 7)
    all(cloud, 2, 9, 0)
  })

  it('added places are rows behind the cubes, and a new number of cubes removes them', () => {
    const cloud = new Cloud()
    cloud.resize(3)
    fill(cloud, 0, 3)
    cloud.resizeAdded(2)
    expect([cloud.count, cloud.added, cloud.rows]).toEqual([3, 2, 5])
    all(cloud, 0, 3, 7)
    all(cloud, 3, 5, 0)
    fill(cloud, 3, 5)
    cloud.resizeAdded(1)
    cloud.resizeAdded(4)
    all(cloud, 0, 4, 7)
    all(cloud, 4, 7, 0)
    // The snapshot of the cloud is its cubes.
    const snapshot = toSnapshot(cloud)
    expect([snapshot.points.length, snapshot.normals.length, snapshot.sizes.length, snapshot.axes.length,
      snapshot.kinds.length, snapshot.quads.length]).toEqual([9, 9, 3, 9, 3, 0])
    cloud.resize(3)
    expect([cloud.count, cloud.added, cloud.rows]).toEqual([3, 0, 3])
    cloud.resizeAdded(4)
    all(cloud, 0, 3, 7)
    all(cloud, 3, 7, 0)
  })

  it('growing, shrinking and growing again, in any order: a row that stays keeps its numbers, a new one is zero', () => {
    const cloud = new Cloud()
    let held: number[] = [], step = 0                          // what every column should hold, per row
    const draw = (below: number): number => scramble(step++) % below
    for (let turn = 0; turn < 400; turn++) {
      const before = held.length
      if (draw(3) === 0) {
        const count = draw(4) === 0 ? 0 : draw(60)
        cloud.resize(count)
        expect([cloud.count, cloud.added]).toEqual([count, 0])
        held = held.slice(0, count)
      } else {
        const added = draw(25)
        cloud.resizeAdded(added)
        expect(cloud.added).toBe(added)
        held = held.slice(0, cloud.count + added)
      }
      expect(cloud.rows).toBe(cloud.count + cloud.added)
      while (held.length < cloud.rows) held.push(0)
      for (const [name, column, width] of columns(cloud)) {
        expect(column.length, name).toBeGreaterThanOrEqual(cloud.rows * width)
        const want: number[] = []
        for (const value of held) for (let k = 0; k < width; k++) want.push(value)
        expect([...Array.prototype.slice.call(column, 0, cloud.rows * width)], `${name} at turn ${turn}`).toEqual(want)
      }
      // Something new into a few rows, the new ones among them.
      for (let i = Math.min(before, held.length); i < held.length; i++) if (draw(2)) held[i] = 1 + draw(200)
      if (held.length) held[draw(held.length)] = 1 + draw(200)
      for (let i = 0; i < held.length; i++) {
        for (const [, column, width] of columns(cloud)) (column as Float32Array).fill(held[i], i * width, (i + 1) * width)
      }
    }
  })
})

describe('the fingerprint of a snapshot', () => {
  it('tells apart two snapshots that differ in any one of their six arrays', () => {
    const one = (): Snapshot => ({
      points: new Float32Array([1, 2, 3]), normals: new Float32Array([0, 0, 1]), sizes: new Float32Array([0.5]),
      axes: new Float32Array([1, 0, 0]), kinds: new Uint8Array([KIND.FREE]), quads: new Uint32Array([0, 0, 0, 0]),
    })
    const base = digest(one())
    expect(digest(one())).toBe(base)
    for (const array of ['points', 'normals', 'sizes', 'axes', 'kinds', 'quads'] as const) {
      const other = one()
      other[array][0] += 1
      expect(digest(other), array).not.toBe(base)
    }
    expect(digest({ ...one(), quads: new Uint32Array(0) })).not.toBe(base)
  })
})

describe('the seed', () => {
  it('fills every column of the cubes, each cube on its candidate', () => {
    const source = prepareSource(blobSmall()), ctx = contextOf(source, makeParams()), cloud = new Cloud()
    cloud.resize(10)
    cloud.resizeAdded(5)
    cloud.scale = 3
    cloud.round = 9
    seed(ctx, cloud)
    const { candidates } = ctx
    expect([cloud.count, cloud.added, cloud.scale, cloud.round]).toEqual([ctx.targetCount, 0, 1, 0])
    let before = -1
    for (let i = 0; i < cloud.count; i++) {
      const v = cloud.origins[i], at = cloud.positions.subarray(i * 3, i * 3 + 3), n = cloud.normals.subarray(i * 3, i * 3 + 3)
      expect(v).toBeGreaterThan(before)                        // in rising candidate row
      before = v
      expect(ctx.rank[v]).toBeLessThan(ctx.targetCount)
      expect(at).toEqual(candidates.positions.subarray(v * 3, v * 3 + 3))
      expect(n).toEqual(candidates.normals.subarray(v * 3, v * 3 + 3))
      expect(cloud.starts.subarray(i * 3, i * 3 + 3)).toEqual(at)
      expect([...cloud.goals.subarray(i * 3, i * 3 + 3)]).toEqual([NaN, NaN, NaN])
      expect(cloud.sizes[i]).toBe(ctx.sizing.base[v])
      expect(cloud.sizes[i]).toBeGreaterThan(0)
      expect(cloud.magnets[i]).toBe(1)                         // nothing is painted
      expect(cloud.kinds[i]).toBe(KIND.FREE)
      expect([...cloud.sides.subarray(i * 9, i * 9 + 9)]).toEqual([...n, 0, 0, 0, 0, 0, 0])
      expect([cloud.sideCount[i], cloud.lineEdge[i], cloud.lineVertex[i], cloud.triangles[i]]).toEqual([1, -1, -1, -1])
      const axis = cloud.axes.subarray(i * 3, i * 3 + 3)
      expect(Math.hypot(axis[0], axis[1], axis[2])).toBeCloseTo(1, 5)
      expect(Math.abs(axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2])).toBeLessThan(1e-4)
    }
  })

  it('holds every cube on its vertex from a share of 95% up', () => {
    const source = prepareSource(cube(4)), cloud = new Cloud()
    // The cube of 98 vertices has long gaps: filled, there are 4,514 vertices to stand on.
    for (const [fillGaps, candidates] of [[false, 98], [true, 4514]] as const) {
      const full = contextOf(source, makeParams({ density: 100, fillGaps }))
      seed(full, cloud)
      expect(full.candidates.count).toBe(candidates)
      expect(full.candidates.modelVertices).toBe(source.vertexCount)
      expect(cloud.count).toBe(candidates)
      expect(cloud.kinds.subarray(0, cloud.count).every(kind => kind === KIND.HELD)).toBe(true)
      // The limit itself holds, though 0.95 as it is stored (a float32) is a little less than 0.95.
      for (const [density, kind] of [[95, KIND.HELD], [97.5, KIND.HELD], [94.9, KIND.FREE], [30, KIND.FREE]]) {
        seed(contextOf(source, makeParams({ density, fillGaps })), cloud)
        expect(cloud.count).toBe(pointsFor(candidates, density))
        expect(cloud.kinds.subarray(0, cloud.count).every(k => k === kind), `at ${density}%`).toBe(true)
      }
    }
  })
})

describe('a run on the steps as they stand', () => {
  type SnapshotEvent = Extract<RunEvent, { kind: 'snapshot' }>
  async function run(interrupt?: () => void): Promise<{ events: RunEvent[]; seen: SnapshotEvent[] }> {
    const session = createSession()
    await session.loadSource(blobSmall())
    const events: RunEvent[] = []
    for await (const event of session.run(makeParams(), NONE)) {
      events.push(event)
      interrupt?.call(session)
    }
    return { events, seen: events.filter(e => e.kind === 'snapshot') }
  }
  /** Every array has a row per row of points, and the first rows are cubes that can be drawn. */
  function expectCubes(mesh: Snapshot, cubes: number): void {
    const rows = mesh.points.length / 3
    expect(rows).toBeGreaterThanOrEqual(cubes)
    expect([mesh.normals.length, mesh.sizes.length, mesh.axes.length, mesh.kinds.length])
      .toEqual([rows * 3, rows, rows * 3, rows])
    for (let i = 0; i < cubes; i++) {
      const axis = mesh.axes.subarray(i * 3, i * 3 + 3), n = mesh.normals.subarray(i * 3, i * 3 + 3)
      expect(mesh.sizes[i]).toBeGreaterThan(0)
      expect(Math.hypot(axis[0], axis[1], axis[2])).toBeCloseTo(1, 5)
      expect(Math.abs(axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2])).toBeLessThan(1e-4)
      expect(mesh.kinds[i]).toBeLessThanOrEqual(KIND.HELD)
    }
  }

  it('goes from the seed to a final snapshot, every snapshot with all its arrays', async () => {
    const { events, seen } = await run()
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(seen.map(e => e.final)).toEqual([...seen.slice(1).map(() => false), true])
    expect(events.at(-1)).toBe(seen.at(-1))
    for (const { mesh, stats } of seen) {
      expect(stats.points).toBe(769)
      expectCubes(mesh, 769)
      expect(stats.candidates).toBeGreaterThanOrEqual(2562)
      expect(stats.filled).toBe(stats.candidates - 2562)
      expect(stats.typicalEdge).toBeGreaterThan(0)
      expect(stats.typicalEdge).toBeLessThan(10)               // percent of D
    }
    for (const { mesh, stats } of seen.slice(0, -1)) {
      expect(mesh.points).toHaveLength(769 * 3)                // the cubes, and nothing behind them
      expect(mesh.quads).toHaveLength(0)
      expect([stats.vertices, stats.added, stats.quads]).toEqual([0, 0, 0])
    }
    const last = seen.at(-1)!
    expect(last.stats.passes).toBeLessThanOrEqual(MAX_PASSES)
    expect(last.stats.vertices).toBe(last.mesh.points.length / 3)
    expect(last.stats.added).toBe(last.stats.vertices - last.stats.points)
    expect(last.stats.quads).toBe(last.mesh.quads.length / 4)
    // The stages of a run come in the order of the pipeline.
    const order = [...ALL, 'Planning Rows', 'Settling', 'Joining into Quads']
    const stages = events.filter(e => e.kind === 'progress').map(e => order.indexOf(e.stage)).filter(at => at >= 0)
    expect(stages).toEqual([...stages].sort((a, b) => a - b))
    expect(stages.slice(0, 5)).toEqual([0, 1, 2, 3, 4])
  })

  // The same bits again on the same session: design.test.ts, item 6, for every sample.
  it.each(SAMPLE_NAMES)('%s: from the seed to one final snapshot, cubes that can be drawn, the same bits on another session', async name => {
    const follow = async (session: ReturnType<typeof createSession>): Promise<SnapshotEvent[]> => {
      const events: RunEvent[] = []
      for await (const event of session.run(makeParams(), NONE)) events.push(event)
      const seen = events.filter(e => e.kind === 'snapshot')
      expect(seen.filter(e => e.final)).toHaveLength(1)
      expect(events.at(-1)).toBe(seen.at(-1))
      expect(seen.map(e => e.pass)).toEqual([...seen.keys()])
      return seen
    }
    const session = createSession(), other = createSession()
    const info = await session.loadSource(TEST_MESHES[name]())
    await other.loadSource(TEST_MESHES[name]())
    const first = await follow(session), fresh = await follow(other)
    expect(fresh.map(e => digest(e.mesh))).toEqual(first.map(e => digest(e.mesh)))

    const cubes = first[0].stats.points
    expect(cubes).toBe(pointsFor(first[0].stats.candidates, 30))
    for (const { mesh, stats, final } of first) {
      const rows = mesh.points.length / 3
      expect(stats.points).toBe(cubes)
      expect(rows).toBeGreaterThanOrEqual(cubes)
      if (!final) expect([rows, mesh.quads.length]).toEqual([cubes, 0])
      expect([mesh.normals.length, mesh.sizes.length, mesh.axes.length, mesh.kinds.length])
        .toEqual([rows * 3, rows, rows * 3, rows])
      // The smallest side, and the axis that is furthest from unit length and from the tangent plane.
      let least = Infinity, offLength = 0, offPlane = 0, offNormal = 0
      for (let i = 0; i < cubes; i++) {
        const [ax, ay, az] = mesh.axes.subarray(i * 3, i * 3 + 3), [nx, ny, nz] = mesh.normals.subarray(i * 3, i * 3 + 3)
        least = Math.min(least, mesh.sizes[i])
        offLength = Math.max(offLength, Math.abs(Math.hypot(ax, ay, az) - 1))
        offNormal = Math.max(offNormal, Math.abs(Math.hypot(nx, ny, nz) - 1))
        offPlane = Math.max(offPlane, Math.abs(ax * nx + ay * ny + az * nz))
      }
      expect(least).toBeGreaterThan(0)
      expect(least).toBeLessThan(info.diagonal)
      expect(offLength).toBeLessThan(1e-5)
      expect(offNormal).toBeLessThan(1e-5)
      expect(offPlane).toBeLessThan(1e-5)
      expect(mesh.sizes.every(Number.isFinite) && mesh.axes.every(Number.isFinite)).toBe(true)
    }

    // Snapshot 0: every cube bit for bit on a candidate, no two on the same.
    const { candidates } = contextOf(prepareSource(TEST_MESHES[name]()), makeParams())
    const free = new Set<string>(), at = candidates.positions, start = first[0].mesh.points
    for (let v = 0; v < candidates.count; v++) free.add(`${at[v * 3]},${at[v * 3 + 1]},${at[v * 3 + 2]}`)
    let offVertex = 0
    for (let i = 0; i < cubes; i++) if (!free.delete(`${start[i * 3]},${start[i * 3 + 1]},${start[i * 3 + 2]}`)) offVertex++
    expect(offVertex).toBe(0)
  })

  it('goes on with the model it began with when another one is loaded meanwhile', async () => {
    const session = createSession()
    await session.loadSource(blobSmall())
    const running = session.run(makeParams(), NONE), seen: SnapshotEvent[] = []
    await running.next()                                       // its first event; then the model is replaced
    await session.loadSource(cube(4))
    for (let step = await running.next(); !step.done; step = await running.next()) {
      if (step.value.kind === 'snapshot') seen.push(step.value)
    }
    expect(seen.at(-1)).toMatchObject({ final: true, stats: { points: 769 } })
    // The session is the new model's: it has no result until that model is run, and paint is shown on it.
    expect(session.current()).toBeNull()
    // The surface that paint is shown on is the cube's, finer than the cube of 98 vertices itself; the blob's would
    // have other bounds.
    const shown = session.paintSurface()!.positions
    expect(shown.length / 3).toBeGreaterThanOrEqual(98)
    expect(shown.reduce((most, x) => Math.max(most, Math.abs(x)), 0)).toBeCloseTo(1, 6)
    const events: RunEvent[] = []
    for await (const event of session.run(makeParams(), NONE)) events.push(event)
    expect(session.current()?.stats).toMatchObject({ candidates: 4514, points: pointsFor(4514, 30), stopped: 'settled' })

    // A session that is disposed of in the middle of a run lets the run end.
    const ending = session.run(makeParams(), NONE)
    await ending.next()
    session.dispose()
    let last: RunEvent | undefined
    for (let step = await ending.next(); !step.done; step = await ending.next()) last = step.value
    expect(last).toMatchObject({ kind: 'snapshot', final: true })
    expect(session.current()).toBeNull()
  })

  it('shows the paint surface and what is painted, and that does not change a run', async () => {
    const empty = createSession()
    expect(empty.paintSurface()).toBeNull()
    expect(empty.paint('density', NONE)).toBeNull()

    const plain = await run()
    const strokes = [stroke('a'), stroke('b', 'direction')]
    let asked = 0
    const disturbed = await run(function (this: ReturnType<typeof createSession>) {
      // After every event of the run: as the worker does it for a request that comes in the middle of a run.
      const surface = this.paintSurface()!, vertices = surface.positions.length / 3
      expect(this.paintSurface()).toEqual(surface)
      expect(surface.normals).toHaveLength(vertices * 3)
      expect(surface.indices.length % 3).toBe(0)
      expect(Math.max(...surface.indices)).toBe(vertices - 1)
      for (const kind of ['density', 'magnetism', 'direction'] as const) {
        const values = this.paint(kind, { strokes })!
        expect(values.kind).toBe(kind)
        expect(values.values).toHaveLength(vertices)
        expect(values.directions).toHaveLength(kind === 'direction' ? vertices * 3 : 0)
      }
      asked++
    })
    expect(asked).toBe(disturbed.events.length)
    expect(disturbed.seen.map(e => digest(e.mesh))).toEqual(plain.seen.map(e => digest(e.mesh)))
  })
})
