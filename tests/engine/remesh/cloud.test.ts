// The cloud as a table, its start (seed.ts) and the share and spacing of a run (sizing.ts): docs/DESIGN.md, sections
// 2.7 and 2.8, and of section 5 item 4, item 15 as far as snapshot 0 shows it, and the start of item 18.
//
// Paint is laid by hand where a test needs it (a dab as section 2.5 defines it, written straight into the fields), so
// that nothing here waits for paint.ts; one test repeats the dabs through the strokes themselves.
import { describe, expect, it } from 'vitest'
import { emptySnapshot, makeParams } from '../../../src/engine/defaults'
import { contextOf, newCache } from '../../../src/engine/remesh/context'
import {
  Cloud, K, KIND, pointsFor, toSnapshot, type PaintFields, type RunContext,
} from '../../../src/engine/remesh/contract'
import { PointGrid } from '../../../src/engine/remesh/grid'
import { measure } from '../../../src/engine/remesh/measure'
import { seed } from '../../../src/engine/remesh/seed'
import { buildSizing } from '../../../src/engine/remesh/sizing'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { buildEdges } from '../../../src/engine/source/edges'
import { tessellate } from '../../../src/engine/source/tessellate'
import { blob, blobSmall, cube, plate, SAMPLE_NAMES, TEST_MESHES, tube, TUBE } from '../../../src/engine/testmeshes'
import type { Params, SourceInput, Stroke, Vec3 } from '../../../src/engine/types'
import { AWKWARD } from './awkward'

function contextFor(input: SourceInput, density = 30, partial: Partial<Params> = {}): RunContext {
  return contextOf(prepareSource(input), makeParams({ density, ...partial }))
}

/** A value made once, when it is first asked for. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null
  return () => (made ??= { value: make() }).value
}
const blobSource = once(() => prepareSource(blob()))
const blobAt30 = once(() => contextOf(blobSource(), makeParams({ density: 30 })))
const tubeSource = once(() => prepareSource(tube()))
const tubeAt30 = once(() => contextOf(tubeSource(), makeParams({ density: 30 })))

/** Whether tessellate cuts yet, asked on one long triangle. While it is a stub nothing can be filled, and what is
 *  asserted of a filled model does not count. */
const cuts = once(() => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 8, 0]), indices = new Uint32Array([0, 1, 2])
  const edges = buildEdges(indices, 3), segments = new Uint32Array(3), target = new Float64Array(3)
  for (let e = 0; e < 3; e++) {
    const a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
    const length = Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1])
    segments[e] = Math.max(1, Math.round(length))
    target[e] = segments[e] > 1 ? length / segments[e] : Infinity
  }
  return tessellate(positions, indices, edges, segments, target).positions.length > positions.length
})

/** The cloud at its start. */
function start(ctx: RunContext): Cloud {
  const cloud = new Cloud()
  seed(ctx, cloud)
  return cloud
}

/** Per candidate: 1 if the cloud starts on it. */
function picked(ctx: RunContext): Uint8Array {
  const cloud = start(ctx), on = new Uint8Array(ctx.candidates.count)
  for (let i = 0; i < cloud.count; i++) on[cloud.origins[i]] = 1
  return on
}

/** A field of F at a candidate, read from its three vertices of F with their weights. */
function at(ctx: RunContext, values: Float32Array, v: number): number {
  const { fieldCorner: corner, fieldWeight: weight } = ctx.candidates, o = v * 3
  return weight[o] * values[corner[o]] + weight[o + 1] * values[corner[o + 1]] + weight[o + 2] * values[corner[o + 2]]
}

/** A point of the model and its normal: the nearest to `near`. */
function onModel(source: PreparedSource, near: Vec3): { point: Vec3; normal: Vec3 } {
  const hit = new SurfaceHit()
  source.closest(near[0], near[1], near[2], hit)
  return { point: [hit.x, hit.y, hit.z], normal: [hit.nx, hit.ny, hit.nz] }
}

/** The context with one dab laid by hand into the density or the magnetism field: `amount` in the middle, falling to
 *  nothing at `radius` (model units), on the side of the model that the dab is on. Share and spacing are made anew. */
function dabbed(
  ctx: RunContext, where: { point: Vec3; normal: Vec3 }, radius: number, amount: number,
  kind: 'density' | 'magnetism' = 'density',
): RunContext {
  const { field } = ctx, p = field.positions, n = field.vertexNormals, { point, normal } = where
  const values = new Float32Array(field.vertexCount)
  for (let x = 0; x < field.vertexCount; x++) {
    const o = x * 3, d = Math.hypot(p[o] - point[0], p[o + 1] - point[1], p[o + 2] - point[2])
    if (d >= radius || n[o] * normal[0] + n[o + 1] * normal[1] + n[o + 2] * normal[2] <= K.THROUGH_DOT) continue
    values[x] = amount * (1 - (d / radius) ** 2) ** 2
  }
  const none = new Float32Array(field.vertexCount)
  const paint: PaintFields = {
    strokes: [], density: kind === 'density' ? values : none, magnetism: kind === 'magnetism' ? values : none,
    direction: new Float32Array(field.vertexCount * 2), merge: none,
  }
  return { ...ctx, paint, sizing: buildSizing(ctx.source, field, ctx.candidates, paint, ctx.params.density) }
}

/** What a dab did to the start of the cloud: the part of the candidates within a third of its radius that the cloud
 *  starts on, how many candidates beyond its radius changed between picked and not, the cubes, the sum of shares. */
function dabFigures(plain: RunContext, painted: RunContext, where: { point: Vec3; normal: Vec3 }, radius: number) {
  const { candidates } = plain, p = candidates.positions, n = candidates.normals, { point, normal } = where
  const before = picked(plain), now = picked(painted)
  let core = 0, coreTaken = 0, changedOutside = 0, cubes = 0, shares = 0
  for (let v = 0; v < candidates.count; v++) {
    const o = v * 3, d = Math.hypot(p[o] - point[0], p[o + 1] - point[1], p[o + 2] - point[2])
    cubes += now[v]
    shares += painted.sizing.share[v]
    if (d > radius && now[v] !== before[v]) changedOutside++
    if (d < radius / 3 && n[o] * normal[0] + n[o + 1] * normal[1] + n[o + 2] * normal[2] > K.THROUGH_DOT) {
      core++
      coreTaken += now[v]
    }
  }
  return { core, taken: coreTaken / core, changedOutside, cubes, shares }
}

describe('pointsFor', () => {
  it('is the share of the vertices, between one point and all of them', () => {
    expect(pointsFor(40962, 30)).toBe(12289)
    expect(pointsFor(1000, 100)).toBe(1000)
    expect(pointsFor(1000, 250)).toBe(1000)
    expect(pointsFor(1000, 0.01)).toBe(1)
    expect(pointsFor(1000, 0)).toBe(1)
  })
})

describe('the cloud', () => {
  it('grows and shrinks, and keeps the rows that stay', () => {
    const cloud = new Cloud()
    cloud.resize(2)
    cloud.positions.set([1, 2, 3, 4, 5, 6])
    cloud.normals.set([0, 0, 1, 0, 1, 0])
    cloud.resize(3)
    expect([...cloud.positions.subarray(0, 9)]).toEqual([1, 2, 3, 4, 5, 6, 0, 0, 0])
    cloud.resize(1)
    expect(toSnapshot(cloud)).toEqual(emptySnapshot(new Float32Array([1, 2, 3]), new Float32Array([0, 0, 1])))
    cloud.resize(2)
    expect([...cloud.positions.subarray(0, 6)]).toEqual([1, 2, 3, 0, 0, 0])      // what was cut off does not come back
  })

  it('gives out copies', () => {
    const cloud = new Cloud()
    cloud.resize(1)
    const snapshot = toSnapshot(cloud)
    cloud.positions[0] = 7
    expect(snapshot.points[0]).toBe(0)
  })
})

describe('seed', () => {
  it('puts the asked number of points on the surface, each with the normal of its vertex', () => {
    const ctx = contextFor(blobSmall()), cloud = new Cloud(), hit = new SurfaceHit()
    const { positions: p, vertexNormals } = ctx.source, vertexAt = new Map<string, number>()
    for (let v = 0; v < ctx.source.vertexCount; v++) vertexAt.set(`${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`, v)
    seed(ctx, cloud)
    expect(cloud.count).toBe(ctx.targetCount)
    expect(cloud.count).toBe(769)                         // 30% of 2,562 vertices
    for (let i = 0; i < cloud.count; i++) {
      const [x, y, z] = cloud.positions.subarray(i * 3, i * 3 + 3), n = cloud.normals.subarray(i * 3, i * 3 + 3)
      ctx.source.closest(x, y, z, hit)
      expect(hit.distance).toBeLessThan(1e-6 * ctx.source.diagonal)
      expect(Math.hypot(n[0], n[1], n[2])).toBeCloseTo(1, 5)
      // The normal of the model at that vertex: the mean over the triangles around it, so at a crease it differs from
      // the normal of the one triangle that the search happens to give.
      const v = vertexAt.get(`${x},${y},${z}`)!
      expect([...n]).toEqual([...vertexNormals.subarray(v * 3, v * 3 + 3)])
      expect(n[0] * hit.nx + n[1] * hit.ny + n[2] * hit.nz).toBeGreaterThan(0.9)
    }
  })

  it('starts every point exactly on a vertex of the model, and on no vertex twice', () => {
    // Long gaps are not filled here, so the vertices of the model are all there is to start on.
    for (const input of [blobSmall(), cube(6), plate(12), tube(8)]) {
      for (const density of [10, 30, 100]) {
        const ctx = contextFor(input, density, { fillGaps: false }), cloud = new Cloud()
        seed(ctx, cloud)
        const vertices = new Set<string>(), taken = new Set<string>(), p = ctx.source.positions
        for (let v = 0; v < p.length; v += 3) vertices.add(`${p[v]},${p[v + 1]},${p[v + 2]}`)
        for (let i = 0; i < cloud.count; i++) {
          const key = [...cloud.positions.subarray(i * 3, i * 3 + 3)].join()
          expect(vertices.has(key), `${input.name} at ${density}%: point ${i} is on a vertex`).toBe(true)
          taken.add(key)
        }
        expect(taken.size, `${input.name} at ${density}%`).toBe(cloud.count)
        expect(cloud.count).toBe(pointsFor(ctx.source.vertexCount, density))
        if (density === 100) expect(taken.size).toBe(vertices.size)      // all of them
      }
    }
  })

  it('with long gaps filled, starts every point exactly on a candidate, and on no candidate twice', () => {
    for (const input of [cube(6), tube(8), blobSmall()]) {
      for (const density of [10, 30, 100]) {
        const ctx = contextFor(input, density), cloud = start(ctx), { candidates } = ctx
        const places = new Set<string>()
        let last = -1
        for (let i = 0; i < cloud.count; i++) {
          const v = cloud.origins[i]
          expect(v).toBeGreaterThan(last)                  // in rising row, so none twice
          last = v
          expect(v).toBeLessThan(candidates.count)
          expect(cloud.positions.subarray(i * 3, i * 3 + 3)).toEqual(candidates.positions.subarray(v * 3, v * 3 + 3))
          expect(cloud.normals.subarray(i * 3, i * 3 + 3)).toEqual(candidates.normals.subarray(v * 3, v * 3 + 3))
          places.add([...cloud.positions.subarray(i * 3, i * 3 + 3)].join())
        }
        expect(places.size, `${input.name} at ${density}%`).toBe(cloud.count)     // no two candidates in one place
        expect(cloud.count).toBe(pointsFor(candidates.count, density))
      }
    }
  })

  it('takes the same share of the vertices in every part of the model', () => {
    const ctx = contextFor(blobSmall()), cloud = new Cloud(), p = ctx.source.positions
    seed(ctx, cloud)
    const part = (x: number, y: number, z: number): number => (x > 0 ? 1 : 0) + (y > 0 ? 2 : 0) + (z > 0 ? 4 : 0)
    const all = new Array<number>(8).fill(0), taken = new Array<number>(8).fill(0)
    for (let v = 0; v < p.length; v += 3) all[part(p[v], p[v + 1], p[v + 2])]++
    for (let i = 0; i < cloud.count; i++) taken[part(cloud.positions[i * 3], cloud.positions[i * 3 + 1], cloud.positions[i * 3 + 2])]++
    for (let k = 0; k < 8; k++) expect(Math.abs(taken[k] / all[k] - 0.3), `part ${k}`).toBeLessThan(0.1)
  })

  it('follows the vertices of the model: a long face that is not filled gets no point', () => {
    const ctx = contextFor(tube(), 30, { fillGaps: false }), cloud = new Cloud()
    seed(ctx, cloud)
    const ends = TUBE.length / 2 - TUBE.collar
    let along = 0
    for (let i = 0; i < cloud.count; i++) if (Math.abs(cloud.positions[i * 3 + 2]) < ends - 1e-6) along++
    expect(ctx.candidates.count).toBe(9728)
    expect(cloud.count).toBe(2918)                        // 30% of 9,728 vertices
    expect(along).toBe(0)
  })

  it('gives the same cloud every time, and replaces what was there', () => {
    const ctx = contextFor(blobSmall()), a = new Cloud(), b = new Cloud()
    seed(ctx, a)
    b.resize(5000)
    b.positions.fill(9)
    b.resizeAdded(40)
    b.scale = 3
    b.round = 17
    seed(ctx, b)
    expect(toSnapshot(b)).toEqual(toSnapshot(a))
    expect([b.count, b.added, b.scale, b.round]).toEqual([a.count, 0, 1, 0])
    for (const column of ['origins', 'starts', 'goals', 'magnets', 'sides', 'sideCount', 'lineEdge', 'lineAt',
      'lineVertex', 'triangles'] as const) {
      const width = column === 'sides' ? 9 : column === 'starts' || column === 'goals' ? 3 : 1
      expect(b[column].subarray(0, a.count * width), column).toEqual(a[column].subarray(0, a.count * width))
    }
    expect(toSnapshot(a)).toEqual((() => { const c = new Cloud(); seed(contextFor(blobSmall()), c); return toSnapshot(c) })())
  })

  it('fills every column of a row: free, on its start, without a place, with the size of its candidate', () => {
    const ctx = contextFor(cube(8)), cloud = start(ctx)
    for (let i = 0; i < cloud.count; i++) {
      const v = cloud.origins[i], n = [...cloud.normals.subarray(i * 3, i * 3 + 3)]
      expect(ctx.rank[v]).toBeLessThan(ctx.targetCount)
      expect(cloud.starts.subarray(i * 3, i * 3 + 3)).toEqual(cloud.positions.subarray(i * 3, i * 3 + 3))
      expect([...cloud.goals.subarray(i * 3, i * 3 + 3)]).toEqual([NaN, NaN, NaN])
      expect(cloud.sizes[i]).toBe(ctx.sizing.base[v])
      expect(cloud.sizes[i]).toBeGreaterThan(0)
      expect([cloud.kinds[i], cloud.magnets[i]]).toEqual([KIND.FREE, 1])
      expect([...cloud.sides.subarray(i * 9, i * 9 + 9)]).toEqual([...n, 0, 0, 0, 0, 0, 0])
      expect([cloud.sideCount[i], cloud.lineEdge[i], cloud.lineAt[i], cloud.lineVertex[i], cloud.triangles[i]])
        .toEqual([1, -1, 0, -1, -1])
      // The axis: a unit tangent, in the plane of the cube's own normal.
      const axis = cloud.axes.subarray(i * 3, i * 3 + 3)
      expect(Math.hypot(axis[0], axis[1], axis[2])).toBeCloseTo(1, 5)
      expect(Math.abs(axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2])).toBeLessThan(1e-4)
    }
  })

  it('holds every cube on its vertex from a share of 95% up', () => {
    const source = prepareSource(cube(8))
    for (const [density, kind] of [[100, KIND.HELD], [95, KIND.HELD], [97.5, KIND.HELD], [94.9, KIND.FREE], [30, KIND.FREE]]) {
      const cloud = start(contextOf(source, makeParams({ density })))
      expect(cloud.count).toBe(pointsFor(source.vertexCount, density))
      expect(cloud.kinds.subarray(0, cloud.count).every(k => k === kind), `at ${density}%`).toBe(true)
    }
  })

  it('makes a cube as sticky as the magnetism painted on its vertex, and holds it from half of full paint', () => {
    const plain = contextFor(blobSmall()), where = onModel(plain.source, [0, 0, 5])
    for (const amount of [1, -1]) {
      const ctx = dabbed(plain, where, 20 * plain.percentOfD, amount, 'magnetism'), cloud = start(ctx)
      expect(toSnapshot(cloud).points).toEqual(toSnapshot(start(plain)).points)    // magnetism moves no start
      let held = 0, sticky = 0
      for (let i = 0; i < cloud.count; i++) {
        const g = at(ctx, ctx.paint.magnetism, cloud.origins[i])
        expect(cloud.magnets[i]).toBe(Math.fround(K.MAGNET_BASE ** g))
        expect(cloud.kinds[i]).toBe(g >= K.STICK_HOLD ? KIND.HELD : KIND.FREE)
        if (cloud.kinds[i] === KIND.HELD) held++
        if (g !== 0) sticky++
      }
      expect(sticky).toBeGreaterThan(10)
      if (amount > 0) expect(held).toBeGreaterThan(3)
      else expect(held).toBe(0)
    }
  })

  it('gets through models that are not a plain closed surface, every cube with a size and an axis', () => {
    for (const [name, make] of Object.entries(AWKWARD)) {
      for (const density of [30, 100]) {
        const ctx = contextFor(make(), density), cloud = start(ctx)
        expect(cloud.count, name).toBe(pointsFor(ctx.candidates.count, density))
        for (let i = 0; i < cloud.count; i++) {
          expect(cloud.sizes[i] > 0 && Number.isFinite(cloud.sizes[i]), `${name}: size of cube ${i}`).toBe(true)
          expect(Math.hypot(cloud.axes[i * 3], cloud.axes[i * 3 + 1], cloud.axes[i * 3 + 2])).toBeCloseTo(1, 5)
        }
      }
    }
  })
})

describe('snapshot 0: the cloud on its vertices (item 2)', () => {
  const DENSITIES = [1, 10, 30, 60, 95, 100]
  const MODELS: [string, () => SourceInput][] = [
    ['tube(8)', () => tube(8)], ['cube(6)', () => cube(6)], ['blobSmall', blobSmall], ['tube', tube],
    ['finOnACube', AWKWARD.finOnACube], ['tetrahedron', AWKWARD.tetrahedron], ['moebius', AWKWARD.moebius],
  ]

  /** The candidate that lies at each place, by the bits of its three coordinates. */
  function placesOf(ctx: RunContext): Map<string, number> {
    const p = ctx.candidates.positions, places = new Map<string, number>()
    for (let v = 0; v < ctx.candidates.count; v++) places.set(`${p[v * 3]},${p[v * 3 + 1]},${p[v * 3 + 2]}`, v)
    expect(places.size, 'no two candidates in one place').toBe(ctx.candidates.count)
    return places
  }

  /** Looks every point of snapshot 0 up among the candidates, by its position alone: each is bit for bit on one, with
   *  that candidate's normal, and no two are on the same. Returns which candidates the cloud starts on. */
  function onCandidates(ctx: RunContext, cloud: Cloud, places: Map<string, number>, label: string): Uint8Array {
    const snapshot = toSnapshot(cloud), { points, normals } = snapshot, { candidates } = ctx
    const on = new Uint8Array(candidates.count)
    expect(points).toHaveLength(cloud.count * 3)
    let off = 0, twice = 0, wrong = 0
    for (let i = 0; i < cloud.count; i++) {
      const v = places.get(`${points[i * 3]},${points[i * 3 + 1]},${points[i * 3 + 2]}`)
      if (v === undefined) { off++; continue }
      if (on[v] === 1) twice++
      on[v] = 1
      if (cloud.origins[i] !== v) wrong++
      for (let k = 0; k < 3; k++) if (normals[i * 3 + k] !== candidates.normals[v * 3 + k]) wrong++
      if (!(snapshot.sizes[i] > 0 && Number.isFinite(snapshot.sizes[i]))) wrong++
      if (snapshot.sizes[i] !== ctx.sizing.base[v]) wrong++
    }
    expect([off, twice, wrong], label).toEqual([0, 0, 0])
    return on
  }

  it('at 1, 10, 30, 60, 95 and 100%, with long gaps filled and not: every point bit for bit on a candidate, no two on the same, and each density keeps the points of the one below', () => {
    for (const [name, make] of MODELS) {
      const source = name === 'tube' ? tubeSource() : prepareSource(make())
      for (const fillGaps of [true, false]) {
        const cache = newCache()
        let below: Uint8Array | null = null, places: Map<string, number> | null = null
        for (const density of DENSITIES) {
          const ctx = contextOf(source, makeParams({ density, fillGaps }), { strokes: [] }, cache)
          const cloud = start(ctx), { candidates } = ctx
          const label = `${name} at ${density}%, ${fillGaps ? 'filled' : 'not filled'}`
          const on = onCandidates(ctx, cloud, places ??= placesOf(ctx), label)
          expect(cloud.count, label).toBe(pointsFor(candidates.count, density))
          expect(ctx.sizing.fit, label).toBe(cloud.count)
          if (!fillGaps) {
            // Nothing but the vertices of the model to start on.
            expect(candidates.count, label).toBe(source.vertexCount)
            expect(candidates.positions, label).toEqual(source.positions)
          }
          // From a share of 95% up every cube is held on its vertex, below it none is.
          const kind = density >= 95 ? KIND.HELD : KIND.FREE
          expect(cloud.kinds.subarray(0, cloud.count).every(k => k === kind), label).toBe(true)
          let lost = 0
          for (let v = 0; below && v < on.length; v++) if (below[v] === 1 && on[v] === 0) lost++
          expect(lost, label).toBe(0)
          if (density === 100) expect(on.every(taken => taken === 1), label).toBe(true)
          below = on
        }
      }
    }
  })

  it('with density painted, at every density: still bit for bit on candidates, none twice; where nothing is painted the picks are those without paint; paint that adds loses no point and paint that takes away gains none', () => {
    const cases: [string, () => SourceInput, boolean, Vec3][] = [
      ['blobSmall', blobSmall, true, [0, 0, 5]], ['tube(8)', () => tube(8), true, [0.5, 0.1, 0.2]],
      ['tube(8)', () => tube(8), false, [0.5, 0.1, 2.8]], ['cube(6)', () => cube(6), true, [1, 0.2, 0.3]],
    ]
    for (const [name, make, fillGaps, near] of cases) {
      const source = prepareSource(make()), where = onModel(source, near)
      for (const amount of [1, 0.4, -0.4, -1]) {
        const cache = newCache()
        let below: Uint8Array | null = null, places: Map<string, number> | null = null
        for (const density of DENSITIES) {
          const plain = contextOf(source, makeParams({ density, fillGaps }), { strokes: [] }, cache)
          const ctx = dabbed(plain, where, 15 * plain.percentOfD, amount), cloud = start(ctx)
          const label = `${name} at ${density}%, ${fillGaps ? 'filled' : 'not filled'}, a dab of ${amount}`
          const on = onCandidates(ctx, cloud, places ??= placesOf(ctx), label), before = picked(plain)
          let painted = 0, changedOutside = 0, lost = 0, gained = 0, dropped = 0, wrongKind = 0
          for (let v = 0; v < on.length; v++) {
            if (at(ctx, ctx.paint.density, v) !== 0) painted++
            else if (on[v] !== before[v]) changedOutside++
            if (before[v] === 1 && on[v] === 0) lost++
            if (before[v] === 0 && on[v] === 1) gained++
            if (below && below[v] === 1 && on[v] === 0) dropped++
          }
          for (let i = 0; i < cloud.count; i++) {
            const held = ctx.sizing.share[cloud.origins[i]] >= Math.fround(K.HOLD_SHARE)
            if (cloud.kinds[i] !== (held ? KIND.HELD : KIND.FREE)) wrongKind++
          }
          expect(painted, label).toBeGreaterThan(10)
          expect([changedOutside, amount > 0 ? lost : gained, dropped, wrongKind], label).toEqual([0, 0, 0, 0])
          expect(cloud.count, label).toBeGreaterThanOrEqual(1)
          expect(cloud.count, label).toBeLessThanOrEqual(ctx.candidates.count)
          below = on
        }
      }
    }
  })
})

describe('the count is met, on vertices, evenly (item 4)', () => {
  it('without density paint the cloud has pointsFor of the candidates: at least one, at most all', () => {
    const small = prepareSource(blobSmall())
    for (const [density, points] of [[30, 769], [0.0001, 1], [0, 1], [500, 2562], [100, 2562]]) {
      const ctx = contextOf(small, makeParams({ density }))
      expect(ctx.candidates.count).toBe(2562)             // no long gap: the vertices of the model
      expect(start(ctx).count, `at ${density}%`).toBe(points)
    }
    for (const input of [cube(8), plate(12), tube(8), cube(6)]) {
      const source = prepareSource(input)
      for (const fillGaps of [true, false]) {
        const cache = newCache()
        for (const density of [0.0001, 1, 10, 30, 45, 60, 99.99, 100, 500]) {
          const ctx = contextOf(source, makeParams({ density, fillGaps }), { strokes: [] }, cache)
          const cloud = start(ctx), label = `${input.name} at ${density}%, ${fillGaps ? 'filled' : 'not filled'}`
          if (!fillGaps) expect(ctx.candidates.count, label).toBe(source.vertexCount)
          expect(cloud.count, label).toBe(pointsFor(ctx.candidates.count, density))
          expect(cloud.count, label).toBeGreaterThanOrEqual(1)
          expect(cloud.count, label).toBeLessThanOrEqual(ctx.candidates.count)
          expect(ctx.sizing.fit, label).toBe(cloud.count)  // and the spacing asks for as many places
        }
      }
    }
  })

  it('has pointsFor of the candidates also at a density where a share kept as a float32 would round to another count', () => {
    // The tube of 8 cells a side, not filled, has 640 candidates. The densities that ask for a whole number of points
    // and a half, where the share as it is stored (a float32) times 640 rounds the other way.
    const source = prepareSource(tube(8)), cache = newCache(), total = 640, densities: number[] = []
    for (let m = 1; m < total && densities.length < 8; m++) {
      const density = (100 * (m + 0.5)) / total
      if (pointsFor(total, density) !== Math.round(total * Math.fround(density / 100))) densities.push(density)
    }
    expect(densities).toHaveLength(8)
    for (const density of densities) {
      const ctx = contextOf(source, makeParams({ density, fillGaps: false }), { strokes: [] }, cache)
      expect(ctx.candidates.count).toBe(total)
      expect(start(ctx).count, `at ${density}%`).toBe(pointsFor(total, density))
      expect(ctx.sizing.fit, `at ${density}%`).toBe(pointsFor(total, density))
    }
  })

  it('with density paint the cloud has the sum of the shares, within 0.5% + 2', () => {
    const plain = blobAt30(), D = plain.percentOfD
    for (const near of [[0, 0, 5], [5, 1, 0], [-3, -4, 1]] as Vec3[]) {
      const where = onModel(plain.source, near)
      for (const radius of [4, 10, 25]) {
        for (const amount of [1, 0.5, -0.5, -1]) {
          const ctx = dabbed(plain, where, radius * D, amount), cubes = start(ctx).count
          let shares = 0
          for (let v = 0; v < ctx.candidates.count; v++) shares += ctx.sizing.share[v]
          const label = `a dab of ${amount}, radius ${radius}% of D, near ${near}`
          expect(Math.abs(cubes - shares), label).toBeLessThanOrEqual(0.005 * shares + 2)
          expect(Math.abs(ctx.sizing.fit - shares), label).toBeLessThanOrEqual(0.005 * shares + 2)
          expect(Math.sign(cubes - plain.targetCount), label).toBe(Math.sign(amount))
        }
      }
    }
  })

  // Measured: 0.0, 0.0, 0.0, 1.3, 0.0, 0.0, 0.0, 8.6 and 2.2 percent, in the order of the samples.
  it('at 30% hardly a cube starts with another nearer than 0.7 of its size (the tube: once tessellate cuts)', () => {
    const most: Record<string, number> = {
      blob: 0.01, cube: 0.01, cubeTurned: 0.01, cylinder: 0.01, torus: 0.01, plate: 0.01, capsule: 0.03, tube: 0.04,
      spikes: 0.18,
    }
    for (const name of SAMPLE_NAMES) {
      if (name === 'tube' && !cuts()) continue
      const ctx = name === 'blob' ? blobAt30() : name === 'tube' ? tubeAt30() : contextFor(TEST_MESHES[name]())
      const cloud = start(ctx), p = cloud.positions, n = cloud.count
      const grid = new PointGrid()
      grid.build(p, n, cloud.sizes.slice(0, n).sort()[n >> 1])
      let crowded = 0
      for (let i = 0; i < n; i++) {
        const reach = 0.7 * cloud.sizes[i], o = i * 3
        let near = false
        grid.around(p[o], p[o + 1], p[o + 2], reach, j => {
          if (j !== i && Math.hypot(p[j * 3] - p[o], p[j * 3 + 1] - p[o + 1], p[j * 3 + 2] - p[o + 2]) < reach) near = true
          return near
        })
        if (near) crowded++
      }
      expect(crowded / n, name).toBeLessThanOrEqual(most[name])
    }
  })

  // Measured: 0.246 to 0.338 for 90% of the candidates, 0.200 to 0.369 for all of them.
  it('takes the same share everywhere: of the 64 candidates nearest to any one on the blob, 20% to 40%', () => {
    const ctx = blobAt30(), { candidates, rank } = ctx, total = candidates.count, p = candidates.positions
    const grid = new PointGrid()
    grid.build(p, total, 4 * candidates.typicalEdge)
    const near = new Float64Array(4096), who = new Uint32Array(4096), order = new Uint32Array(4096)
    let inside = 0
    for (let v = 0; v < total; v++) {
      const o = v * 3, reach = 6 * candidates.spacing[v]
      let found = 0
      grid.around(p[o], p[o + 1], p[o + 2], reach, j => {
        const d = Math.hypot(p[j * 3] - p[o], p[j * 3 + 1] - p[o + 1], p[j * 3 + 2] - p[o + 2])
        if (j !== v && d < reach && found < 4096) { near[found] = d; who[found] = j; order[found] = found; found++ }
      })
      expect(found).toBeGreaterThanOrEqual(64)
      const nearest = order.subarray(0, found).sort((a, b) => near[a] - near[b] || who[a] - who[b])
      let taken = rank[v] < ctx.targetCount ? 1 : 0
      for (let k = 0; k < 64; k++) if (rank[who[nearest[k]]] < ctx.targetCount) taken++
      if (taken / 65 >= 0.2 && taken / 65 <= 0.4) inside++
    }
    expect(inside / total).toBeGreaterThanOrEqual(0.9)
  })

  it('keeps every point of a lower density at a higher one (the filled tube: once tessellate cuts)', () => {
    const cases: [PreparedSource, boolean][] = [[blobSource(), true], [tubeSource(), false]]
    if (cuts()) cases.push([tubeSource(), true])
    for (const [source, fillGaps] of cases) {
      const cache = newCache(), strokes: Stroke[] = []
      const low = picked(contextOf(source, makeParams({ density: 30, fillGaps }), { strokes }, cache))
      const high = picked(contextOf(source, makeParams({ density: 60, fillGaps }), { strokes }, cache))
      let lost = 0, lowCount = 0, highCount = 0
      for (let v = 0; v < low.length; v++) {
        lowCount += low[v]
        highCount += high[v]
        if (low[v] === 1 && high[v] === 0) lost++
      }
      expect(lost).toBe(0)
      expect(highCount).toBeGreaterThan(1.9 * lowCount)
    }
  })

  it('starts no two points of the default cloud on neighbouring vertices', () => {
    for (const ctx of [blobAt30(), contextFor(blobSmall()), contextFor(cube(8)), contextFor(tube(), 30, { fillGaps: false })]) {
      const on = picked(ctx), { adjStart, adj } = ctx.candidates
      let pairs = 0
      for (let v = 0; v < on.length; v++) {
        if (on[v] === 0) continue
        for (let i = adjStart[v]; i < adjStart[v + 1]; i++) if (on[adj[i]] === 1) pairs++
      }
      expect(pairs, ctx.source.info.name).toBe(0)
    }
  })
})

describe('a density stroke, as snapshot 0 shows it (item 15)', () => {
  const places: Vec3[] = [[0, 0, 5], [5, 1, 0]]

  // Measured: +1 takes 91.1% and 92.5% of the candidates within a third of the radius, -1 leaves 1.3% and 5.6%.
  it('a dab of +1 takes nearly all candidates in its middle, one of -1 nearly none, and neither reaches beyond its radius', () => {
    const plain = blobAt30(), radius = 10 * plain.percentOfD
    for (const near of places) {
      const where = onModel(plain.source, near)
      const more = dabFigures(plain, dabbed(plain, where, radius, 1), where, radius)
      expect(more.core).toBeGreaterThan(50)
      expect(more.taken).toBeGreaterThanOrEqual(0.85)
      expect(more.changedOutside).toBe(0)
      const less = dabFigures(plain, dabbed(plain, where, radius, -1), where, radius)
      expect(less.taken).toBeLessThanOrEqual(0.12)
      expect(less.changedOutside).toBe(0)
      expect(more.cubes).toBeGreaterThan(plain.targetCount)
      expect(less.cubes).toBeLessThan(plain.targetCount)
    }
  })

  it('the same through the strokes themselves, and +1 then -1 gives the start without strokes (once paint.ts lays them)', () => {
    const plain = blobAt30(), source = plain.source, radius = 10 * plain.percentOfD, cache = newCache()
    const dab = (id: string, point: Vec3, amount: number): Stroke =>
      ({ id, kind: 'density', points: [...point], radius: 10, amount })
    for (const near of places) {
      const where = onModel(source, near)
      const more = contextOf(source, makeParams({ density: 30 }), { strokes: [dab('a', where.point, 1)] }, cache)
      if (!more.paint.density.some(value => value !== 0)) return       // paint is a stub: no stroke paints yet
      const adds = dabFigures(plain, more, where, radius)
      expect(adds.taken).toBeGreaterThanOrEqual(0.85)
      expect(adds.changedOutside).toBe(0)
      expect(Math.abs(adds.cubes - adds.shares)).toBeLessThanOrEqual(0.005 * adds.shares + 2)
      const less = contextOf(source, makeParams({ density: 30 }), { strokes: [dab('b', where.point, -1)] }, cache)
      const takes = dabFigures(plain, less, where, radius)
      expect(takes.taken).toBeLessThanOrEqual(0.12)
      expect(takes.changedOutside).toBe(0)
      const both = contextOf(
        source, makeParams({ density: 30 }), { strokes: [dab('a', where.point, 1), dab('b', where.point, -1)] }, cache)
      expect(toSnapshot(start(both))).toEqual(toSnapshot(start(plain)))
    }
  })
})

describe('long gaps, as snapshot 0 shows them (item 18)', () => {
  // Measured: 30.1% of the candidates in the bare stretch are picked; the dab takes 93.3% and 92.5%.
  it('filled, the tube has 50,432 candidates and starts on 15,130, as many of them along its bare stretch as elsewhere (once tessellate cuts)', () => {
    if (!cuts()) return
    const ctx = tubeAt30(), { candidates } = ctx, cloud = start(ctx), on = picked(ctx)
    expect([candidates.count, candidates.filled, cloud.count]).toEqual([50432, 40704, 15130])
    const ends = TUBE.length / 2 - TUBE.collar
    let bare = 0, taken = 0
    for (let v = 0; v < candidates.count; v++) {
      if (Math.abs(candidates.positions[v * 3 + 2]) >= ends - 1e-6) continue
      bare++
      taken += on[v]
    }
    expect(bare).toBe(40704)
    expect(taken / bare).toBeGreaterThanOrEqual(0.27)
    expect(taken / bare).toBeLessThanOrEqual(0.33)
    // Every cube is bit for bit on its candidate, also on the long faces.
    for (let i = 0; i < cloud.count; i++) {
      const v = cloud.origins[i]
      expect(cloud.positions.subarray(i * 3, i * 3 + 3)).toEqual(candidates.positions.subarray(v * 3, v * 3 + 3))
    }
  })

  it('filled, a dab of +1 in the middle of a long face takes nearly all candidates there (once tessellate cuts)', () => {
    if (!cuts()) return
    const plain = tubeAt30(), radius = 10 * plain.percentOfD
    for (const near of [[0.5, 0.1, 0.2], [0.1, 0.5, -1.3]] as Vec3[]) {
      const where = onModel(plain.source, near)
      const figures = dabFigures(plain, dabbed(plain, where, radius, 1), where, radius)
      expect(figures.core).toBeGreaterThan(50)
      expect(figures.taken).toBeGreaterThanOrEqual(0.85)
      expect(figures.changedOutside).toBe(0)
    }
  })

  it('not filled, the tube has its 9,728 vertices as candidates and starts on 2,918 of them, bit for bit', () => {
    const ctx = contextOf(tubeSource(), makeParams({ density: 30, fillGaps: false })), cloud = start(ctx)
    expect([ctx.candidates.count, ctx.candidates.filled, cloud.count]).toEqual([9728, 0, 2918])
    const p = ctx.source.positions
    for (let i = 0; i < cloud.count; i++) {
      const v = cloud.origins[i]
      expect(cloud.positions.subarray(i * 3, i * 3 + 3)).toEqual(p.subarray(v * 3, v * 3 + 3))
    }
  })
})

describe('share and spacing', () => {
  it('without paint gives every candidate the share of the run and its own spacing over the root of it', () => {
    for (const density of [10, 30, 100]) {
      const ctx = contextFor(blobSmall(), density), { candidates, sizing, field } = ctx, q = density / 100
      expect(sizing.fit).toBe(ctx.targetCount)
      for (let v = 0; v < candidates.count; v++) {
        expect(sizing.share[v]).toBe(Math.fround(q))
        expect(sizing.base[v]).toBe(Math.fround(candidates.spacing[v] / Math.sqrt(q)))
      }
      // A vertex of F has the size of the candidate that is nearest to it along the surface.
      for (let x = 0; x < field.vertexCount; x++) expect(sizing.spacing[x]).toBe(sizing.base[candidates.nearest[x]])
    }
  })

  it('follows density paint: towards every candidate where it adds, towards none where it takes away', () => {
    const plain = contextFor(blobSmall()), where = onModel(plain.source, [0, 0, 5]), q = 0.3
    for (const amount of [1, 0.4, -0.4, -1]) {
      const ctx = dabbed(plain, where, 25 * plain.percentOfD, amount), { candidates, sizing } = ctx
      let painted = 0, asked = 0
      for (let v = 0; v < candidates.count; v++) {
        const paint = at(ctx, ctx.paint.density, v), share = paint >= 0 ? q + paint * (1 - q) : q * (1 + paint)
        if (paint !== 0) painted++
        expect(sizing.share[v]).toBeCloseTo(share, 6)
        // A share painted down to nothing still has a size: that of a sixteenth of the share of the run.
        const sized = Math.max(share, q * K.SHARE_FLOOR)
        expect(sizing.base[v] / (candidates.spacing[v] / Math.sqrt(sized))).toBeCloseTo(1, 5)
        asked += sized
      }
      expect(painted).toBeGreaterThan(20)
      expect(Math.abs(sizing.fit - asked)).toBeLessThanOrEqual(0.5 + 1e-6)
      expect(Math.max(...sizing.share)).toBeLessThanOrEqual(1)
      expect(Math.min(...sizing.share)).toBeGreaterThanOrEqual(0)
      if (amount === 1) expect(Math.max(...sizing.share)).toBeGreaterThan(0.95)
      if (amount === -1) expect(Math.min(...sizing.share)).toBeLessThan(0.02)
    }
  })

  // Measured: off by 0.00% to 0.39% (the torus) on the nine samples at 30% and at 100%; the tube filled.
  it('makes room for as many cubes as there are, within 1% (the tube: once tessellate cuts)', () => {
    for (const name of SAMPLE_NAMES) {
      if (name === 'tube' && !cuts()) continue
      const source = name === 'blob' ? blobSource() : name === 'tube' ? tubeSource() : prepareSource(TEST_MESHES[name]())
      const cache = newCache()
      for (const density of [30, 100]) {
        const ctx = contextOf(source, makeParams({ density }), { strokes: [] }, cache), { field, sizing } = ctx
        let room = 0
        for (let x = 0; x < field.vertexCount; x++) room += field.vertexAreas[x] / sizing.spacing[x] ** 2
        expect(Math.abs(room / ctx.targetCount - 1), `${name} at ${density}%`).toBeLessThan(0.01)
      }
    }
  })

  it('gives a gap that has no candidates the size of a gap: four times that of the candidates beside it', () => {
    const ctx = contextOf(tubeSource(), makeParams({ density: 30, fillGaps: false }))
    const { candidates, sizing, field } = ctx, ends = TUBE.length / 2 - TUBE.collar
    let own = 0, gap = 0
    for (let x = 0; x < field.vertexCount; x++) {
      const v = candidates.nearest[x], z = Math.abs(field.positions[x * 3 + 2])
      const inGap = candidates.along[x] > K.OWN_REACH * candidates.spacing[v]
      expect(sizing.spacing[x]).toBe(Math.fround((inGap ? K.GAP_SIZE : 1) * sizing.base[v]))
      if (inGap) gap++
      else own++
      // The dense ends are no gap, and the middle of the bare stretch is one.
      if (z >= ends) expect(inGap, `F vertex ${x} at z ${z}`).toBe(false)
      if (z < ends - 0.2) expect(inGap, `F vertex ${x} at z ${z}`).toBe(true)
    }
    expect(own).toBeGreaterThanOrEqual(9728)
    if (field.vertexCount > 9728) expect(gap).toBeGreaterThan(0)       // F is cut: it has vertices along the gap
  })

  it('never gives a size that is nothing or without end, whatever the density', () => {
    for (const density of [0, 0.0001, 100, 500]) {
      const ctx = contextFor(blobSmall(), density), { sizing } = ctx
      expect(sizing.fit).toBe(ctx.targetCount)
      for (const sizes of [sizing.base, sizing.spacing]) {
        expect(sizes.every(size => size > 0 && size <= K.GAP_SIZE * K.SIZE_CAP * ctx.source.diagonal)).toBe(true)
      }
      expect(sizing.share.every(share => share > 0 && share <= 1)).toBe(true)
    }
  })
})

describe('measure', () => {
  it('counts the points and finds the one furthest off the surface', () => {
    const ctx = contextFor(cube(8)), cloud = new Cloud()
    seed(ctx, cloud)
    const before = toSnapshot(cloud)
    expect(measure(ctx, cloud)).toEqual({ points: cloud.count, distMax: expect.closeTo(0, 6) })
    expect(toSnapshot(cloud)).toEqual(before)             // measuring changes nothing
    // One point lifted off its face by 1% of the diagonal.
    for (let k = 0; k < 3; k++) cloud.positions[30 + k] += cloud.normals[30 + k] * ctx.percentOfD
    expect(measure(ctx, cloud).distMax).toBeCloseTo(1, 4)
  })
})
