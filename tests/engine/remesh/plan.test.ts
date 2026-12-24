// The plan (docs/DESIGN.md, section 2.9): the places, their number, which cube goes where, and what of it is written
// to the cloud. What is asserted of a whole plan holds whatever the steps before it give; lines, held cubes and gaps
// are made by hand, so that the places on corners and lines and the two rounds of matching are gone through whether
// or not the model in hand has any.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import { contextOf } from '../../../src/engine/remesh/context'
import { Cloud, K, KIND, NO_ORIGIN, type Lines, type RunContext } from '../../../src/engine/remesh/contract'
import { PointGrid } from '../../../src/engine/remesh/grid'
import { matchPlaces } from '../../../src/engine/remesh/matching'
import { Places, PLANNING } from '../../../src/engine/remesh/places'
import { plan, planPlaces, type Planned } from '../../../src/engine/remesh/plan'
import { seed } from '../../../src/engine/remesh/seed'
import { prepareSource, type PreparedSource } from '../../../src/engine/source'
import { blob, blobSmall, cube, cylinder, plate, tube, TUBE } from '../../../src/engine/testmeshes'
import type { Params } from '../../../src/engine/types'
import { AWKWARD } from './awkward'

// ---- Helpers ---------------------------------------------------------------------------------------------------

/** A generator run to its end: what it returned, and what it yielded on the way. */
function finish<T>(steps: Generator<string, T>): { value: T; stages: string[] } {
  const stages: string[] = []
  for (;;) {
    const step = steps.next()
    if (step.done) return { value: step.value, stages }
    stages.push(step.value)
  }
}

const COLUMNS = [
  ['positions', 3], ['normals', 3], ['origins', 1], ['starts', 3], ['goals', 3], ['sizes', 1], ['axes', 3], ['kinds', 1],
  ['magnets', 1], ['sides', 9], ['sideCount', 1], ['lineEdge', 1], ['lineAt', 1], ['lineVertex', 1], ['triangles', 1],
] as const
type Column = (typeof COLUMNS)[number][0]

/** Everything a cloud holds, as copies. */
function copyOf(cloud: Cloud): Cloud {
  const copy = new Cloud()
  copy.resize(cloud.count)
  copy.resizeAdded(cloud.added)
  copy.scale = cloud.scale
  copy.round = cloud.round
  for (const [name, width] of COLUMNS) (copy[name] as Float32Array).set(cloud[name].subarray(0, cloud.rows * width))
  return copy
}

/** The rows `from` .. `to` - 1 of a column, bit for bit. */
function bits(cloud: Cloud, name: Column, width: number, from: number, to: number): Buffer {
  const column = cloud[name], size = column.BYTES_PER_ELEMENT * width
  return Buffer.from(column.buffer, column.byteOffset + from * size, (to - from) * size)
}

/** Two clouds that hold the same, bit for bit. */
function expectSame(cloud: Cloud, other: Cloud): void {
  expect([cloud.count, cloud.added, cloud.scale, cloud.round]).toEqual([other.count, other.added, other.scale, other.round])
  for (const [name, width] of COLUMNS) {
    expect(bits(cloud, name, width, 0, cloud.rows).equals(bits(other, name, width, 0, other.rows)), name).toBe(true)
  }
}

function started(source: PreparedSource, params: Partial<Params> = {}): { ctx: RunContext; cloud: Cloud } {
  const ctx = contextOf(source, makeParams(params)), cloud = new Cloud()
  seed(ctx, cloud)
  return { ctx, cloud }
}

const distance = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): number =>
  Math.hypot(a[i * 3] - b[j * 3], a[i * 3 + 1] - b[j * 3 + 1], a[i * 3 + 2] - b[j * 3 + 2])

/** Do two places lie on the same side of the model: one normal of the one with one of the other? */
function sameSide(places: Places, a: number, b: number): boolean {
  const n = places.normals
  for (let k = 0; k < places.sideCount[a]; k++) {
    if (places.faces(b, n[a * 9 + k * 3], n[a * 9 + k * 3 + 1], n[a * 9 + k * 3 + 2])) return true
  }
  return false
}

/** The least distance between two places on the same side of the model, in the smaller of their two sizes. */
function nearestPair(places: Places): number {
  const p = places.positions, sizes = places.sizes.subarray(0, places.count)
  const reach = sizes.reduce((most, size) => Math.max(most, size), 0), grid = new PointGrid()
  grid.build(p, places.count, reach)
  let least = Infinity
  for (let a = 0; a < places.count; a++) {
    grid.around(p[a * 3], p[a * 3 + 1], p[a * 3 + 2], reach, b => {
      if (b > a && sameSide(places, a, b)) least = Math.min(least, distance(p, a, p, b) / Math.min(sizes[a], sizes[b]))
    })
  }
  return least
}

/** The share of the cubes that have another cube of their side nearer than 0.7 of their size: the start of a cloud
 *  that is evenly thinned has next to none. */
function crowded(cloud: Cloud): number {
  const p = cloud.positions, n = cloud.normals, sizes = cloud.sizes.subarray(0, cloud.count)
  const reach = 0.7 * sizes.reduce((most, size) => Math.max(most, size), 0), grid = new PointGrid()
  grid.build(p, cloud.count, reach)
  let close = 0
  for (let a = 0; a < cloud.count; a++) {
    let near = false
    grid.around(p[a * 3], p[a * 3 + 1], p[a * 3 + 2], reach, b => {
      const facing = n[a * 3] * n[b * 3] + n[a * 3 + 1] * n[b * 3 + 1] + n[a * 3 + 2] * n[b * 3 + 2] > K.COMPATIBLE
      if (b !== a && facing && distance(p, a, p, b) < 0.7 * sizes[a]) near = true
      return near
    })
    if (near) close++
  }
  return close / cloud.count
}

/** How the cubes lie to their places: the share without one, and the mean and the furthest way to a place in sizes of
 *  the place. */
function ways(before: Cloud, { places, placeOf }: Planned): { without: number; mean: number; furthest: number } {
  let without = 0, sum = 0, furthest = 0, moving = 0
  for (let i = 0; i < before.count; i++) {
    const g = placeOf[i]
    if (g < 0) { without++; continue }
    if (places.kinds[g] === KIND.HELD) continue
    const way = distance(before.positions, i, places.positions, g) / places.sizes[g]
    sum += way
    moving++
    if (way > furthest) furthest = way
  }
  return { without: without / before.count, mean: moving ? sum / moving : 0, furthest }
}

/** Everything that must hold of a plan, whatever the model: `before` is the cloud as it was, `cloud` the same cloud
 *  after plan(), `planned` what planPlaces() gives for the cloud as it was. */
function expectPlan(ctx: RunContext, before: Cloud, cloud: Cloud, planned: Planned): void {
  const { places, placeOf } = planned, cubes = before.count, scale = places.scale
  // The cubes are the same cubes where they were.
  expect(cloud.count).toBe(cubes)
  expect(cloud.round).toBe(before.round)
  for (const [name, width] of COLUMNS) {
    if (['positions', 'normals', 'origins', 'starts', 'axes', 'magnets', 'triangles'].includes(name)) {
      expect(bits(cloud, name, width, 0, cubes).equals(bits(before, name, width, 0, cubes)), name).toBe(true)
    }
  }
  expect(scale).toBeGreaterThan(0)
  expect(Number.isFinite(scale)).toBe(true)
  expect(cloud.scale).toBe(scale)

  // Every place has one cube at most and every cube one place at most, and they know of each other.
  expect(placeOf).toHaveLength(cubes)
  const taken = new Set<number>()
  let empty = 0
  for (let g = 0; g < places.count; g++) {
    const i = places.cubes[g]
    expect(places.sizes[g]).toBeGreaterThan(0)
    if (i < 0) { empty++; continue }
    expect(taken.has(i)).toBe(false)
    taken.add(i)
    expect(placeOf[i]).toBe(g)
  }
  let lineCubes = 0, cornerCubes = 0
  for (let i = 0; i < cubes; i++) {
    const g = placeOf[i], at = cloud.goals.subarray(i * 3, i * 3 + 3), sides = [...cloud.sides.subarray(i * 9, i * 9 + 9)]
    expect(cloud.sizes[i]).toBe(Math.fround(before.sizes[i] * scale))
    if (g < 0) {
      // A cube without a place stays as it was, and has no goal.
      expect([...at]).toEqual([NaN, NaN, NaN])
      expect(cloud.kinds[i]).toBe(before.kinds[i])
      expect(before.kinds[i]).not.toBe(KIND.HELD)
      expect([cloud.lineEdge[i], cloud.lineVertex[i], cloud.sideCount[i]]).toEqual([-1, -1, before.sideCount[i]])
      continue
    }
    expect(places.cubes[g]).toBe(i)
    expect(at).toEqual(places.positions.subarray(g * 3, g * 3 + 3))
    const kind = places.kinds[g], way = distance(before.positions, i, places.positions, g)
    if (kind === KIND.HELD) {
      // A held cube is its own place.
      expect(before.kinds[i]).toBe(KIND.HELD)
      expect(way).toBe(0)
      expect(cloud.kinds[i]).toBe(KIND.HELD)
      expect(sides).toEqual([...before.sides.subarray(i * 9, i * 9 + 9)])
      continue
    }
    expect(before.kinds[i]).not.toBe(KIND.HELD)
    expect(way).toBeLessThanOrEqual(K.LOOKS[K.LOOKS.length - 1] * places.sizes[g])
    // On the same side of the model; or the cube starts on the very vertex of the corner, whose own normal may lean
    // on none of its faces.
    expect(places.faces(g, before.normals[i * 3], before.normals[i * 3 + 1], before.normals[i * 3 + 2])
      || before.origins[i] === places.vertices[g]).toBe(true)
    expect(cloud.kinds[i]).toBe(kind === KIND.FREE ? before.kinds[i] : kind)
    expect(sides).toEqual([...places.normals.subarray(g * 9, g * 9 + 9)])
    expect(cloud.sideCount[i]).toBe(places.sideCount[g])
    expect(cloud.lineEdge[i]).toBe(kind === KIND.LINE ? places.edges[g] : -1)
    expect(cloud.lineVertex[i]).toBe(kind === KIND.CORNER ? places.vertices[g] : -1)
    if (kind === KIND.LINE) { lineCubes++; expect(cloud.lineAt[i]).toBe(places.at[g]) }
    if (kind === KIND.CORNER) cornerCubes++
  }
  expect(lineCubes + cornerCubes).toBeLessThanOrEqual(cubes)

  // The places that no cube took follow the cubes, in their order, each as a row that has all a row needs.
  expect(cloud.added).toBe(empty)
  let row = cubes
  for (let g = 0; g < places.count; g++) {
    if (places.cubes[g] >= 0) continue
    const at = cloud.positions.subarray(row * 3, row * 3 + 3), kind = places.kinds[g]
    expect(at).toEqual(places.positions.subarray(g * 3, g * 3 + 3))
    expect(cloud.starts.subarray(row * 3, row * 3 + 3)).toEqual(at)
    expect([...cloud.goals.subarray(row * 3, row * 3 + 3)]).toEqual([NaN, NaN, NaN])
    expect(cloud.origins[row]).toBe(NO_ORIGIN)
    expect(cloud.sizes[row]).toBe(places.sizes[g])
    expect(cloud.magnets[row]).toBe(1)
    expect(cloud.kinds[row]).toBe(kind === KIND.FREE ? KIND.ADDED : kind)
    expect(kind).not.toBe(KIND.HELD)
    expect([...cloud.sides.subarray(row * 9, row * 9 + 9)]).toEqual([...places.normals.subarray(g * 9, g * 9 + 9)])
    expect(cloud.sideCount[row]).toBe(places.sideCount[g])
    expect([cloud.lineEdge[row], cloud.lineVertex[row]]).toEqual([places.edges[g], places.vertices[g]])
    expect(cloud.triangles[row]).toBe(places.triangles[g])
    // One unit normal on the side of the place, and a unit axis in its plane.
    const [nx, ny, nz] = cloud.normals.subarray(row * 3, row * 3 + 3), [ux, uy, uz] = cloud.axes.subarray(row * 3, row * 3 + 3)
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5)
    expect(Math.hypot(ux, uy, uz)).toBeCloseTo(1, 5)
    expect(Math.abs(nx * ux + ny * uy + nz * uz)).toBeLessThan(1e-5)
    expect(places.faces(g, nx, ny, nz)).toBe(true)
    row++
  }

  // Every place lies on the model, and none where no candidate is near: a place is laid within COUNTS of a size of a
  // candidate, and is then moved by half a size at most.
  const { candidates, source } = ctx, near = new PointGrid()
  let reach = 0
  for (let g = 0; g < places.count; g++) reach = Math.max(reach, places.sizes[g])
  reach *= K.COUNTS + K.MOVE_CAP
  near.build(candidates.positions, candidates.count, reach)
  for (let g = 0; g < places.count; g++) {
    const [x, y, z] = places.positions.subarray(g * 3, g * 3 + 3)
    expect(source.distanceTo(x, y, z)).toBeLessThan(1e-5 * source.diagonal)
    let least = Infinity
    near.around(x, y, z, reach, v => { least = Math.min(least, distance(places.positions, g, candidates.positions, v)) })
    expect(least).toBeLessThanOrEqual((K.COUNTS + K.MOVE_CAP) * places.sizes[g])
  }
}

/** plan() on a cloud and planPlaces() on a copy of it, with everything that must hold of the two checked. */
function planned(ctx: RunContext, cloud: Cloud): { before: Cloud; result: Planned; stages: string[] } {
  const before = copyOf(cloud), result = finish(planPlaces(ctx, copyOf(cloud))).value
  const { stages } = finish(plan(ctx, cloud))
  expect(stages.length).toBeGreaterThan(0)
  expect(stages.every(stage => stage === PLANNING)).toBe(true)
  expectPlan(ctx, before, cloud, result)
  return { before, result, stages }
}

/** The model edge between two vertices. */
function edgeFinder(source: PreparedSource): (a: number, b: number) => number {
  const { edges, vertexCount } = source, ids = new Map<number, number>()
  for (let e = 0; e < edges.count; e++) ids.set(edges.vertices[e * 2] * vertexCount + edges.vertices[e * 2 + 1], e)
  return (a, b) => {
    const e = ids.get(Math.min(a, b) * vertexCount + Math.max(a, b))
    if (e === undefined) throw new Error(`No edge joins the vertices ${a} and ${b}.`)
    return e
  }
}

/** Lines made by hand from chains of model vertices; a closed chain does not repeat its first vertex. */
function linesOf(source: PreparedSource, chains: { vertices: number[]; closed: boolean }[], corners: number[]): Lines {
  const p = source.positions, edgeOf = edgeFinder(source)
  const edgeLine = new Uint8Array(source.edges.count), vertexKind = new Uint8Array(source.vertexCount)
  const chainStart = [0], chainVertices: number[] = [], chainEdges: number[] = [], chainArc: number[] = []
  const chainLength: number[] = []
  for (const { vertices, closed } of chains) {
    let arc = 0
    vertices.forEach((v, k) => {
      const last = k === vertices.length - 1, to = vertices[(k + 1) % vertices.length]
      chainVertices.push(v)
      chainArc.push(arc)
      vertexKind[v] = 1
      if (last && !closed) { chainEdges.push(0); return }
      const e = edgeOf(v, to)
      chainEdges.push(e)
      edgeLine[e] = 1
      arc += distance(p, v, p, to)
    })
    chainLength.push(arc)
    chainStart.push(chainVertices.length)
  }
  for (const v of corners) vertexKind[v] = 2
  return {
    edgeLine, vertexKind, corners: Uint32Array.from(corners).sort(), chainStart: Uint32Array.from(chainStart),
    chainVertices: Uint32Array.from(chainVertices), chainEdges: Uint32Array.from(chainEdges),
    chainArc: Float64Array.from(chainArc), chainClosed: Uint8Array.from(chains.map(chain => (chain.closed ? 1 : 0))),
    chainLength: Float64Array.from(chainLength),
  }
}

/** The twelve edges of the cube as chains from corner to corner, and its eight corners. */
function cubeLines(source: PreparedSource): Lines {
  const p = source.positions, all = [...Array(source.vertexCount).keys()]
  const chains: { vertices: number[]; closed: boolean }[] = []
  for (let axis = 0; axis < 3; axis++) {
    for (const a of [-1, 1]) {
      for (const b of [-1, 1]) {
        const vertices = all.filter(v => p[v * 3 + (axis + 1) % 3] === a && p[v * 3 + (axis + 2) % 3] === b)
        chains.push({ vertices: vertices.sort((v, w) => p[v * 3 + axis] - p[w * 3 + axis]), closed: false })
      }
    }
  }
  return linesOf(source, chains, all.filter(v => [0, 1, 2].every(k => Math.abs(p[v * 3 + k]) === 1)))
}

/** The edges of a chain, as a set. */
function edgesOfChain(lines: Lines, chain: number): Set<number> {
  const from = lines.chainStart[chain], to = lines.chainStart[chain + 1] - (lines.chainClosed[chain] ? 0 : 1)
  return new Set(lines.chainEdges.subarray(from, to))
}

/** The spacing h in the middle of the vertices of a chain. */
function spacingAlong(ctx: RunContext, chain: number): number {
  const { lines, sizing } = ctx
  const values = [...lines.chainVertices.subarray(lines.chainStart[chain], lines.chainStart[chain + 1])]
    .map(v => sizing.spacing[v]).sort((a, b) => a - b)
  return values[values.length >> 1]
}

// ---- The plan as a whole ---------------------------------------------------------------------------------------

describe.each(['cube', 'blob'] as const)('the plan of the %s at a density of 30', name => {
  const source = prepareSource(name === 'cube' ? cube() : blob()), { ctx, cloud } = started(source, { density: 30 })
  const even = crowded(cloud) <= 0.01
  const { before, result, stages } = planned(ctx, cloud)
  const { places } = result, fit = ctx.sizing.fit

  it('lays as many places as the spacing asks for, and 3% more at most', () => {
    expect(places.count).toBeGreaterThanOrEqual(fit)
    expect(places.count).toBeLessThanOrEqual(1.03 * fit)
  })

  // Measured: 0.970 on the cube. On the blob 0.584: one pair of its 12,295 places; every other pair is 0.6 apart or
  // more, and 13 pairs are nearer than 0.7.
  it(`lays no two places of one side nearer than ${name === 'cube' ? 0.6 : 0.55} of their size`, () => {
    expect(nearestPair(places)).toBeGreaterThanOrEqual(name === 'cube' ? 0.6 : 0.55)
  })

  it('gives every cube a goal or none, no two cubes the same, and none further than 2 sizes away', () => {
    const { without, furthest } = ways(before, result)
    expect(furthest).toBeLessThanOrEqual(2)
    const goals = new Set<string>()
    for (let i = 0; i < cloud.count; i++) {
      if (!Number.isNaN(cloud.goals[i * 3])) goals.add(cloud.goals.subarray(i * 3, i * 3 + 3).join())
    }
    expect(goals.size).toBe(Math.round((1 - without) * cloud.count))
  })

  // Asked of a cloud that starts evenly thinned, which is what the rank is there for.
  it.skipIf(!even)('leaves 0.5% of the cubes without a place at most, and sends them 1.3 sizes in the mean at most', () => {
    const { without, mean } = ways(before, result)
    expect(without).toBeLessThanOrEqual(0.005)
    expect(mean).toBeLessThanOrEqual(1.3)
  })

  it('adds a row for every place without a cube, and leaves the cubes where they are', () => {
    let empty = 0
    for (let g = 0; g < places.count; g++) if (places.cubes[g] < 0) empty++
    expect(cloud.added).toBe(empty)
    expect(cloud.rows).toBe(before.count + empty)
    expect(bits(cloud, 'positions', 3, 0, before.count).equals(bits(before, 'positions', 3, 0, before.count))).toBe(true)
    expect(bits(cloud, 'normals', 3, 0, before.count).equals(bits(before, 'normals', 3, 0, before.count))).toBe(true)
  })

  it('writes nothing to the cloud before its end', () => {
    const fresh = copyOf(before), steps = plan(ctx, fresh)
    let yields = 0
    for (let step = steps.next(); !step.done; step = steps.next()) {
      yields++
      expectSame(fresh, before)
    }
    expect(yields).toBe(stages.length)
    // Abandoned after its first yield, and never taken up again.
    const left = copyOf(before), abandoned = plan(ctx, left)
    expect(abandoned.next()).toEqual({ done: false, value: PLANNING })
    abandoned.return()
    expectSame(left, before)
  })

  it('gives the same plan for the same cloud, bit for bit', () => {
    const again = copyOf(before)
    finish(plan(ctx, again))
    expectSame(again, cloud)
  })

  if (name === 'blob') {
    it('is laid and matched in under 1.2 s (asserted with room for a shared machine: 3.6 s)', () => {
      const fresh = copyOf(before), began = performance.now()
      finish(plan(ctx, fresh))
      expect(performance.now() - began).toBeLessThan(3600)
    })
  }
})

describe('the plan at other densities and on models that are not a plain surface', () => {
  it.each([0.0001, 1, 10, 60, 94])('blobSmall at a density of %s', density => {
    const { ctx, cloud } = started(prepareSource(blobSmall()), { density })
    const { result } = planned(ctx, cloud)
    expect(result.places.count).toBeGreaterThan(0)
  })

  it.each(Object.keys(AWKWARD))('%s', name => {
    const { ctx, cloud } = started(prepareSource(AWKWARD[name]()), { density: 30 })
    planned(ctx, cloud)
    expect(cloud.sizes.subarray(0, cloud.rows).every(size => size > 0 && Number.isFinite(size))).toBe(true)
    expect(cloud.positions.subarray(0, cloud.rows * 3).every(Number.isFinite)).toBe(true)
  })

  it.each([30, 60])('the tetrahedron at %s%%: a cube that starts on a pointed corner has a place', density => {
    // The normal of such a vertex has a dot product under 0.3 with each of the three faces. Left without a place the
    // cube would stay on the vertex, and the cube that is sent to the corner would land on it.
    const { ctx, cloud } = started(prepareSource(AWKWARD.tetrahedron()), { density })
    const { result } = planned(ctx, cloud)
    let pointed = 0
    for (let i = 0; i < cloud.count; i++) {
      const v = cloud.origins[i]
      if (v >= ctx.candidates.modelVertices || ctx.lines.vertexKind[v] !== 2) continue
      const n = cloud.normals.subarray(i * 3, i * 3 + 3), g = result.placeOf[i]
      expect(g).toBeGreaterThanOrEqual(0)
      const corner = result.places.vertices.indexOf(v)
      if (!result.places.faces(corner, n[0], n[1], n[2])) { pointed++; expect(g).toBe(corner) }
    }
    expect(pointed).toBe(3)
  })
})

// ---- Lines and corners -----------------------------------------------------------------------------------------

describe('places on lines and corners, with lines made by hand', () => {
  const source = prepareSource(cube(20))

  it.each([30, 10, 3, 0.5])('the cube at a density of %s: a place on every corner, and round(length / h) intervals on every chain', density => {
    const base = started(source, { density }), lines = cubeLines(source)
    expect([lines.chainClosed.length, lines.corners.length]).toEqual([12, 8])
    const ctx: RunContext = { ...base.ctx, lines }, { cloud } = base
    const { result: { places } } = planned(ctx, cloud)
    const p = source.positions, { edges, faceNormals } = source

    // The corners: on the vertex, with the three faces that meet there, and an axis in the plane of each.
    const corners = [...Array(places.count).keys()].filter(g => places.kinds[g] === KIND.CORNER)
    expect(corners.map(g => places.vertices[g])).toEqual([...lines.corners])
    for (const g of corners) {
      const v = places.vertices[g]
      expect(places.positions.subarray(g * 3, g * 3 + 3)).toEqual(p.subarray(v * 3, v * 3 + 3))
      expect(places.sideCount[g]).toBe(3)
      const faces = [0, 1, 2].map(k => [...places.normals.subarray(g * 9 + k * 3, g * 9 + k * 3 + 3)])
      // One normal along each axis, pointing the way the corner does.
      expect(faces.map(n => n.map(Math.abs).indexOf(1)).sort()).toEqual([0, 1, 2])
      for (const [k, n] of faces.entries()) {
        const axis = n.map(Math.abs).indexOf(1), u = places.axes.subarray(g * 9 + k * 3, g * 9 + k * 3 + 3)
        expect(n[axis]).toBe(p[v * 3 + axis])
        expect(Math.hypot(u[0], u[1], u[2])).toBeCloseTo(1, 5)
        expect(Math.abs(u[axis])).toBeLessThan(1e-5)
      }
    }

    // The chains. Each is 2 long; with h the spacing along it, it has max(1, round(2 / h)) intervals, so one place
    // fewer than that, at equal steps.
    for (let chain = 0; chain < 12; chain++) {
      const own = edgesOfChain(lines, chain), h = places.scale * spacingAlong(ctx, chain)
      const on = [...Array(places.count).keys()].filter(g => places.kinds[g] === KIND.LINE && own.has(places.edges[g]))
      const sizes = lines.chainLength[chain] / h, intervals = on.length + 1
      // Where the length is half way between two numbers of sizes, either will do.
      expect(Math.abs(Math.max(1, sizes) - intervals)).toBeLessThanOrEqual(0.52)
      expect(intervals).toBeGreaterThanOrEqual(1)

      const first = lines.chainVertices[lines.chainStart[chain]], along: number[] = []
      for (const g of on) {
        const e = places.edges[g], lo = edges.vertices[e * 2], hi = edges.vertices[e * 2 + 1], at = places.at[g]
        // On its edge, where `at` says, with the two faces of the edge and the edge as its axis.
        for (let k = 0; k < 3; k++) {
          expect(places.positions[g * 3 + k]).toBeCloseTo(p[lo * 3 + k] + (p[hi * 3 + k] - p[lo * 3 + k]) * at, 6)
        }
        expect(at).toBeGreaterThanOrEqual(0)
        expect(at).toBeLessThanOrEqual(1)
        expect(places.sideCount[g]).toBe(2)
        const length = distance(p, lo, p, hi)
        for (let side = 0; side < 2; side++) {
          const t = edges.triangles[e * 2 + side] * 3, s = g * 9 + side * 3
          expect([...places.normals.subarray(s, s + 3)]).toEqual([...faceNormals.subarray(t, t + 3)])
          for (let k = 0; k < 3; k++) expect(places.axes[s + k]).toBeCloseTo((p[hi * 3 + k] - p[lo * 3 + k]) / length, 6)
        }
        along.push(distance(places.positions, g, p, first))
      }
      along.sort((a, b) => a - b)
      const step = lines.chainLength[chain] / intervals
      for (const [k, arc] of along.entries()) expect(Math.abs(arc - (k + 1) * step)).toBeLessThan(0.05 * step)
    }
  })

  it('the cube at 30%: line and corner places choose their cubes first, and those cubes go to no face place', () => {
    const base = started(source, { density: 30 }), lines = cubeLines(source)
    const ctx: RunContext = { ...base.ctx, lines }, { cloud } = base
    const { before, result: { places, placeOf } } = planned(ctx, cloud)
    const p = source.positions, { edges } = source

    let lineCubes = 0, cornerCubes = 0, onLines = 0, filled = 0
    for (let g = 0; g < places.count; g++) {
      if (places.kinds[g] !== KIND.LINE && places.kinds[g] !== KIND.CORNER) continue
      onLines++
      if (places.cubes[g] >= 0) filled++
    }
    expect(onLines).toBeGreaterThan(8 + 12)
    for (let i = 0; i < cloud.count; i++) {
      const kind = cloud.kinds[i], at = cloud.goals.subarray(i * 3, i * 3 + 3)
      if (kind === KIND.LINE) {
        lineCubes++
        // Its goal lies on its edge, where lineAt says, and it has the two faces of the edge as its sides.
        const e = cloud.lineEdge[i], lo = edges.vertices[e * 2], hi = edges.vertices[e * 2 + 1]
        expect(lines.edgeLine[e]).toBe(1)
        for (let k = 0; k < 3; k++) expect(at[k]).toBeCloseTo(p[lo * 3 + k] + (p[hi * 3 + k] - p[lo * 3 + k]) * cloud.lineAt[i], 6)
        expect(cloud.sideCount[i]).toBe(2)
        expect(cloud.lineVertex[i]).toBe(-1)
      } else if (kind === KIND.CORNER) {
        cornerCubes++
        const v = cloud.lineVertex[i]
        expect(lines.vertexKind[v]).toBe(2)
        expect(at).toEqual(p.subarray(v * 3, v * 3 + 3))
        expect(cloud.sideCount[i]).toBe(3)
        expect(cloud.lineEdge[i]).toBe(-1)
      } else {
        expect(kind).toBe(KIND.FREE)
        expect([cloud.lineEdge[i], cloud.lineVertex[i]]).toEqual([-1, -1])
        if (placeOf[i] >= 0) expect(places.kinds[placeOf[i]]).toBe(KIND.FREE)
      }
    }
    expect(lineCubes + cornerCubes).toBe(filled)
    // A line place goes without a cube only if no free cube is to be had within two sizes: the faces took none of
    // the cubes that a line place could reach.
    for (let g = 0; g < places.count; g++) {
      if (places.cubes[g] >= 0 || places.kinds[g] === KIND.FREE) continue
      for (let i = 0; i < before.count; i++) {
        const reachable = distance(before.positions, i, places.positions, g) <= 2 * places.sizes[g]
          && places.faces(g, before.normals[i * 3], before.normals[i * 3 + 1], before.normals[i * 3 + 2])
        if (reachable) expect(places.kinds[placeOf[i]]).not.toBe(KIND.FREE)
      }
    }
    expect(filled).toBeGreaterThan(0.9 * onLines)
  })

  it('closed chains: as many places as intervals, three at least', () => {
    const round = prepareSource(cylinder()), p = round.positions
    const rim = (z: number): number[] => [...Array(round.vertexCount).keys()]
      .filter(v => p[v * 3 + 2] === z && Math.abs(Math.hypot(p[v * 3], p[v * 3 + 1]) - 0.5) < 1e-6)
      .sort((v, w) => Math.atan2(p[v * 3 + 1], p[v * 3]) - Math.atan2(p[w * 3 + 1], p[w * 3]))
    const top = Math.max(...p.filter((_, i) => i % 3 === 2))
    const lines = linesOf(round, [{ vertices: rim(top), closed: true }, { vertices: rim(-top), closed: true }], [])
    expect(lines.chainLength[0]).toBeGreaterThan(3)

    for (const density of [30, 2, 0.05]) {
      const base = started(round, { density }), ctx: RunContext = { ...base.ctx, lines }
      const { result: { places } } = planned(ctx, base.cloud)
      for (let chain = 0; chain < 2; chain++) {
        const own = edgesOfChain(lines, chain), sizes = lines.chainLength[chain] / (places.scale * spacingAlong(ctx, chain))
        const on = [...Array(places.count).keys()].filter(g => places.kinds[g] === KIND.LINE && own.has(places.edges[g]))
        expect(on.length).toBeGreaterThanOrEqual(3)
        expect(Math.abs(Math.max(3, sizes) - on.length)).toBeLessThanOrEqual(0.52)
        // A rim has the cap and the wall as its faces.
        for (const g of on) expect(places.sideCount[g]).toBe(2)
      }
      expect(places.kinds.subarray(0, places.count).includes(KIND.CORNER)).toBe(false)
    }
  })
})

// ---- Held cubes ------------------------------------------------------------------------------------------------

describe('held cubes', () => {
  it('are places where they stand, and the rows around them keep their distance', () => {
    const source = prepareSource(blobSmall()), { ctx, cloud } = started(source, { density: 30 })
    // A patch of the cloud is held by hand: every cube within a fifth of the diagonal of the first one.
    let held = 0
    for (let i = 0; i < cloud.count; i++) {
      if (distance(cloud.positions, i, cloud.positions, 0) > 0.2 * source.diagonal) continue
      cloud.kinds[i] = KIND.HELD
      held++
    }
    expect(held).toBeGreaterThan(20)
    expect(held).toBeLessThan(cloud.count / 2)
    const { before, result: { places, placeOf } } = planned(ctx, cloud)

    // The first places are the held cubes, in their order, each with its cube.
    let g = 0
    for (let i = 0; i < before.count; i++) {
      if (before.kinds[i] !== KIND.HELD) continue
      expect([places.kinds[g], places.cubes[g], placeOf[i]]).toEqual([KIND.HELD, i, g])
      expect(places.positions.subarray(g * 3, g * 3 + 3)).toEqual(before.positions.subarray(i * 3, i * 3 + 3))
      expect(places.sizes[g]).toBe(Math.fround(places.scale * before.sizes[i]))
      expect(cloud.kinds[i]).toBe(KIND.HELD)
      expect(cloud.goals.subarray(i * 3, i * 3 + 3)).toEqual(before.positions.subarray(i * 3, i * 3 + 3))
      g++
    }
    expect(g).toBe(held)
    // No place is laid on top of a held cube: none that was laid lies within half a size of one.
    for (let laid = held; laid < places.count; laid++) {
      expect(places.kinds[laid]).not.toBe(KIND.HELD)
      for (let h = 0; h < held; h++) {
        if (!sameSide(places, laid, h)) continue
        expect(distance(places.positions, laid, places.positions, h)).toBeGreaterThan(0.5 * places.sizes[laid])
      }
    }
    // The rest of the cloud is planned around them.
    expect(places.count).toBeGreaterThan(held + (before.count - held) / 2)
  })

  it('on a corner take the place of the corner', () => {
    const source = prepareSource(cube(20)), base = started(source, { density: 30 }), lines = cubeLines(source)
    const ctx: RunContext = { ...base.ctx, lines }, { cloud } = base, corner = lines.corners[3]
    // One cube is put on a corner by hand, and held there.
    const p = ctx.candidates.positions, n = ctx.candidates.normals
    for (let k = 0; k < 3; k++) {
      cloud.positions[k] = cloud.starts[k] = p[corner * 3 + k]
      cloud.normals[k] = cloud.sides[k] = n[corner * 3 + k]
    }
    cloud.origins[0] = corner
    cloud.kinds[0] = KIND.HELD
    const { result: { places } } = planned(ctx, cloud)
    const corners = [...Array(places.count).keys()].filter(g => places.kinds[g] === KIND.CORNER).map(g => places.vertices[g])
    expect(corners).toEqual([...lines.corners].filter(v => v !== corner))
    expect([places.kinds[0], places.cubes[0]]).toEqual([KIND.HELD, 0])
    expect(cloud.kinds[0]).toBe(KIND.HELD)
  })

  it('all of them: no growth, no added row, and the cloud at its scale', () => {
    const { ctx, cloud } = started(prepareSource(blobSmall()), { density: 100 })
    expect(cloud.kinds.subarray(0, cloud.count).every(kind => kind === KIND.HELD)).toBe(true)
    const { before, result: { places }, stages } = planned(ctx, cloud)
    expect(stages).toEqual([PLANNING])
    expect([places.count, cloud.added, cloud.scale]).toEqual([before.count, 0, 1])
    expect(bits(cloud, 'goals', 3, 0, cloud.count).equals(bits(before, 'positions', 3, 0, cloud.count))).toBe(true)
    expect(bits(cloud, 'sizes', 1, 0, cloud.count).equals(bits(before, 'sizes', 1, 0, cloud.count))).toBe(true)
    expect(bits(cloud, 'kinds', 1, 0, cloud.count).equals(bits(before, 'kinds', 1, 0, cloud.count))).toBe(true)
  })
})

// ---- The lines, the cross field and the spacing that a run has -------------------------------------------------

/** How many sides of a cube a chain is long: every piece that F cuts its edges into, by the spacing at the two ends
 *  of the piece. */
function sidesAlong(ctx: RunContext, chain: number, scale: number): number {
  const { lines, sizing, source, field } = ctx, at = field.positions
  let sides = 0
  for (const e of edgesOfChain(lines, chain)) {
    const pieces = field.edgeSegments[e]
    let from = source.edges.vertices[e * 2]
    for (let k = 1; k <= pieces; k++) {
      const to = k < pieces ? field.edgeStart[e] + k - 1 : source.edges.vertices[e * 2 + 1]
      sides += distance(at, from, at, to) / (scale * (sizing.spacing[from] + sizing.spacing[to]) / 2)
      from = to
    }
  }
  return sides
}

describe('the plan with the lines, the cross field and the spacing of a run, at a density of 30', () => {
  // Measured with the steps as they are: the places are 0.9% (cube), 2.7% (cylinder) and 2.5% (tube) more than the
  // spacing asks for and 0.2% fewer on the plate, where no growth reaches the number; 0 to 0.4% of the cubes are
  // without a place; the nearest two places of one side are 0.65 (plate) to 0.97 (cube) sizes apart.
  it.each([
    ['cube', cube], ['cylinder', cylinder], ['plate', plate], ['tube', tube],
  ] as const)('%s: a place on every corner, every chain at its number, and places for all cubes', (_name, make) => {
    const { ctx, cloud } = started(prepareSource(make()), { density: 30 })
    const { before, result } = planned(ctx, cloud)
    const { places } = result, { lines } = ctx, fit = ctx.sizing.fit, all = [...Array(places.count).keys()]

    expect(places.count).toBeGreaterThanOrEqual(0.99 * fit)
    expect(places.count).toBeLessThanOrEqual(1.04 * fit)
    expect(nearestPair(places)).toBeGreaterThanOrEqual(0.6)
    const { without, mean, furthest } = ways(before, result)
    expect(without).toBeLessThanOrEqual(0.005)
    expect(mean).toBeLessThanOrEqual(1.3)
    expect(furthest).toBeLessThanOrEqual(2 + 1e-6)

    // A place on every corner that the lines have, on the vertex itself.
    const corners = all.filter(g => places.kinds[g] === KIND.CORNER)
    expect(corners.map(g => places.vertices[g]).sort((a, b) => a - b)).toEqual([...lines.corners].sort((a, b) => a - b))
    for (const g of corners) {
      const v = places.vertices[g]
      expect(places.positions.subarray(g * 3, g * 3 + 3)).toEqual(ctx.source.positions.subarray(v * 3, v * 3 + 3))
    }

    // Every chain has as many intervals as it is sides long, to the nearest whole number; a closed one three at
    // least. Every place of a line is on one chain.
    let onChains = 0
    for (let chain = 0; chain < lines.chainClosed.length; chain++) {
      const own = edgesOfChain(lines, chain), closed = lines.chainClosed[chain] === 1
      const on = all.filter(g => places.kinds[g] === KIND.LINE && own.has(places.edges[g])).length
      const intervals = closed ? on : on + 1, sides = sidesAlong(ctx, chain, places.scale)
      expect(Math.abs(Math.max(closed ? 3 : 1, sides) - intervals), `chain ${chain}, ${sides.toFixed(2)} sides`).toBeLessThanOrEqual(0.52)
      onChains += on
    }
    expect(onChains).toBe(all.filter(g => places.kinds[g] === KIND.LINE).length)
    // A place on a line or a corner is never left without a cube when a cube is in reach: those choose first.
    const empty = all.filter(g => places.kinds[g] !== KIND.FREE && places.cubes[g] < 0).length
    expect(empty).toBeLessThanOrEqual(0.01 * Math.max(1, onChains + corners.length))
  })
})

// ---- A stretch without candidates ------------------------------------------------------------------------------

describe('a gap that is not filled', () => {
  it('the tube: no place lies in the stretch that has no candidates', () => {
    const source = prepareSource(tube()), base = started(source, { density: 30, fillGaps: false })
    // The long faces are marked as gaps by hand, whatever the candidates say of them.
    const { edges, positions: p } = source, gapTriangle = new Uint8Array(source.triangleCount)
    let gaps = 0
    for (let t = 0; t < source.triangleCount; t++) {
      for (let k = 0; k < 3; k++) {
        const e = edges.ofTriangle[t * 3 + k]
        if (distance(p, edges.vertices[e * 2], p, edges.vertices[e * 2 + 1]) > 0.5 * TUBE.length) gapTriangle[t] = 1
      }
      gaps += gapTriangle[t]
    }
    expect(gaps).toBeGreaterThan(0)
    const ctx: RunContext = { ...base.ctx, candidates: { ...base.ctx.candidates, gapTriangle } }
    // The bare stretch runs between the two dense ends: no candidate lies in it.
    const bare = TUBE.length / 2 - TUBE.collar, at = ctx.candidates.positions
    for (let v = 0; v < ctx.candidates.count; v++) expect(Math.abs(at[v * 3 + 2])).toBeGreaterThan(bare - 1e-6)
    const { result: { places } } = planned(ctx, base.cloud)

    // A place may stand in the stretch as far as a candidate at its border still counts for it, and no further.
    let inside = 0, deepest = 0
    for (let g = 0; g < places.count; g++) {
      const into = bare - Math.abs(places.positions[g * 3 + 2])
      if (into <= 0) continue
      inside++
      deepest = Math.max(deepest, into / places.sizes[g])
    }
    expect(deepest).toBeLessThanOrEqual(K.COUNTS + K.MOVE_CAP)
    expect(inside).toBeLessThan(0.1 * places.count)
    for (let g = 0; g < places.count; g++) expect(Math.abs(places.positions[g * 3 + 2])).toBeGreaterThan(bare - 0.5)
  })
})

// ---- Matching, on places and cubes made by hand ----------------------------------------------------------------

describe('matching', () => {
  /** Cubes on the plane z = 0, facing up unless told otherwise: x, y and optionally `held` or `down`. */
  function cubesAt(...at: [number, number, ('held' | 'down')?][]): Cloud {
    const cloud = new Cloud()
    cloud.resize(at.length)
    at.forEach(([x, y, what], i) => {
      cloud.positions.set([x, y, 0], i * 3)
      cloud.normals.set([0, 0, what === 'down' ? -1 : 1], i * 3)
      cloud.goals.fill(NaN, i * 3, i * 3 + 3)
      cloud.sizes[i] = 1
      cloud.kinds[i] = what === 'held' ? KIND.HELD : KIND.FREE
    })
    return cloud
  }
  /** Places of size 1 on the same plane: x, y and their kind; a line place faces up and sideways. */
  function placesAt(...at: [number, number, number?][]): Places {
    const places = new Places(1)
    for (const [x, y, kind = KIND.FREE] of at) {
      const g = places.add(kind, x, y, 0, 1)
      places.side(g, 0, 0, 0, 1, 1, 0, 0)
      if (kind === KIND.LINE) places.side(g, 1, 0, 1, 0, 1, 0, 0)
    }
    return places
  }

  it('takes the nearest pairs first, and of two that are as near the lower rows', () => {
    const cloud = cubesAt([0.5, 0], [0.2, 0], [3.3, 0], [2.7, 0]), places = placesAt([0, 0], [3, 0])
    expect([...matchPlaces(places, cloud)]).toEqual([-1, 0, 1, -1])
    expect([...places.cubes.subarray(0, 2)]).toEqual([1, 2])
  })

  it('moves a cube over by one place so that another finds room', () => {
    // Place 0 has two cubes in reach and takes the nearer one, which is the only cube that place 1 can reach. The
    // nearest pairs alone leave place 1 empty and cube 1 over.
    const cloud = cubesAt([0.6, 0], [-0.9, 0]), places = placesAt([0, 0], [1.5, 0])
    expect([...matchPlaces(places, cloud)]).toEqual([1, 0])
    expect([...places.cubes.subarray(0, 2)]).toEqual([1, 0])
    // A chain of three, found through a cube that already has a place.
    const row = cubesAt([-0.9, 0], [0.55, 0], [1.6, 0]), three = placesAt([0, 0], [1.05, 0], [2.1, 0])
    expect([...matchPlaces(three, row)]).toEqual([0, 1, 2])
  })

  it('looks further in three steps, up to two sizes and no further', () => {
    const cloud = cubesAt([0.9, 0], [11.3, 0], [21.9, 0], [32.1, 0]), places = placesAt([0, 0], [10, 0], [20, 0], [30, 0])
    expect([...matchPlaces(places, cloud)]).toEqual([0, 1, 2, -1])
    expect(places.cubes[3]).toBe(-1)
    // A cube that is nearer is not passed over for one that an earlier look could not reach.
    const two = cubesAt([1.9, 0], [-1.3, 0]), one = placesAt([0, 0])
    expect([...matchPlaces(one, two)]).toEqual([-1, 0])
  })

  it('lets the places on lines and corners choose before the places on faces', () => {
    // The one cube is nearer to the face place, and still goes to the line.
    const cloud = cubesAt([0.2, 0]), places = placesAt([0, 0], [1.5, 0, KIND.LINE])
    expect([...matchPlaces(places, cloud)]).toEqual([1])
    expect([...places.cubes.subarray(0, 2)]).toEqual([-1, 0])
    // A cube that a corner has is not for a face, though the face place can reach no other.
    const more = cubesAt([0.2, 0], [5, 5]), again = placesAt([0, 0], [1.5, 0, KIND.CORNER])
    expect([...matchPlaces(again, more)]).toEqual([1, -1])
  })

  it('pairs only what lies on the same side of the model, and leaves held cubes to their places', () => {
    const cloud = cubesAt([0.1, 0, 'down'], [0.8, 0], [0.05, 0.05, 'held']), places = placesAt([0, 0])
    expect([...matchPlaces(places, cloud)]).toEqual([-1, 0, -1])
    // A place that holds a cube keeps it, and takes no other.
    const held = cubesAt([0, 0, 'held'], [0.3, 0]), kept = placesAt([0, 0, KIND.HELD], [1, 0])
    kept.cubes[0] = 0
    expect([...matchPlaces(kept, held)]).toEqual([0, 1])
    expect([...kept.cubes.subarray(0, 2)]).toEqual([0, 1])
    // A cube that faces one of the two faces of a line place can go there.
    const side = cubesAt([0, 0.4]), line = placesAt([0, 0, KIND.LINE])
    side.normals.set([0, 1, 0], 0)
    expect([...matchPlaces(line, side)]).toEqual([0])
  })

  it('does not change the cloud', () => {
    const cloud = cubesAt([0.6, 0], [-0.9, 0], [4, 4, 'held']), before = copyOf(cloud)
    matchPlaces(placesAt([0, 0], [1.5, 0]), cloud)
    expectSame(cloud, before)
  })
})
