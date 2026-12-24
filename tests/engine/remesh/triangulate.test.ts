// Cut, insert, label, collapse, flip (docs/DESIGN.md, section 2.11): from a cloud to the triangle mesh whose vertices
// are its rows. The clouds are made here by hand, so what is asserted holds whatever the steps before this one do;
// and the surface of the result is counted here, in another way than the step works.
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import { contextOf } from '../../../src/engine/remesh/context'
import {
  Cloud, K, KIND, NO_ORIGIN, pointsFor, type Lines, type RunContext, type WorkMesh,
} from '../../../src/engine/remesh/contract'
import { scramble } from '../../../src/engine/remesh/seed'
import { assertWorkMesh, buildWorkMesh, next, prev } from '../../../src/engine/remesh/table'
import { triangulate } from '../../../src/engine/remesh/triangulate'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { tessellate } from '../../../src/engine/source/tessellate'
import { blob, blobSmall, cube, cubeTurned, SAMPLE_NAMES, spikes, TEST_MESHES } from '../../../src/engine/testmeshes'
import type { SourceInput } from '../../../src/engine/types'
import { AWKWARD, twoCubesOnAVertex } from './awkward'

const STAGE = 'Joining into Quads'
/** The samples whose vertices lie evenly: all but the tube, which has long faces. */
const EVEN = SAMPLE_NAMES.filter(name => name !== 'tube')

function contextFor(input: SourceInput): RunContext {
  return contextOf(prepareSource(input), makeParams())
}

/** The same context with nothing filled into long gaps, whatever the settings found: the candidates are the vertices
 *  of the model and G is the model itself, or the mesh given, which must keep the model's vertices. */
function plain(ctx: RunContext, mesh?: RunContext['candidates']['mesh']): RunContext {
  const { source, candidates } = ctx, { edges } = source
  const whole = tessellate(source.positions, source.indices, edges, new Uint32Array(edges.count).fill(1),
    new Float64Array(edges.count).fill(Infinity))
  return {
    ...ctx,
    candidates: {
      ...candidates, count: source.vertexCount, filled: 0, mesh: mesh ?? whole,
      positions: source.positions, normals: source.vertexNormals,
      meshVertex: Uint32Array.from({ length: source.vertexCount }, (_, v) => v),
    },
  }
}

// ---- Clouds made by hand -----------------------------------------------------------------------------------------

/** A cloud of `rows` cubes of one size with nothing in them yet: no goal, no line, no triangle. */
function blank(rows: number, size: number): Cloud {
  const cloud = new Cloud()
  cloud.resize(rows)
  cloud.goals.fill(NaN)
  cloud.lineEdge.fill(-1)
  cloud.lineVertex.fill(-1)
  cloud.triangles.fill(-1)
  cloud.origins.fill(NO_ORIGIN)
  cloud.sizes.fill(size)
  cloud.magnets.fill(1)
  cloud.sideCount.fill(1)
  return cloud
}

/** Puts row i of the cloud at a point, with a normal. */
function place(cloud: Cloud, i: number, at: ArrayLike<number>, normal: ArrayLike<number>): void {
  for (let k = 0; k < 3; k++) {
    cloud.positions[i * 3 + k] = at[k]
    cloud.normals[i * 3 + k] = cloud.sides[i * 9 + k] = normal[k]
  }
}

/** A cube on each of the candidates given, as the seed leaves them: where they start. */
function onVertices(ctx: RunContext, picks: number[], kind: number = KIND.FREE): Cloud {
  const { candidates, source } = ctx, cloud = blank(picks.length, Math.sqrt(source.area / picks.length))
  picks.forEach((v, i) => {
    place(cloud, i, candidates.positions.subarray(v * 3, v * 3 + 3), candidates.normals.subarray(v * 3, v * 3 + 3))
    cloud.starts.set(candidates.positions.subarray(v * 3, v * 3 + 3), i * 3)
    cloud.origins[i] = v
    cloud.kinds[i] = kind
  })
  return cloud
}

/** About `percent` of the candidates, taken without any order: neighbours among them, and holes. */
function scrambled(ctx: RunContext, percent: number): number[] {
  const picks: number[] = []
  for (let v = 0; v < ctx.candidates.count; v++) if (scramble(v) % 1000 < percent * 10) picks.push(v)
  return picks.length ? picks : [0]
}

/** A number from -1 to 1 that is the same every time for the same i. */
const noise = (i: number): number => (scramble(i + 77) / 0xffffffff) * 2 - 1

/** Cubes that have moved off their vertices: each to the surface under a point up to `by` of its side away along
 *  every axis. Every second one knows the triangle of F that it lies on. */
function jittered(ctx: RunContext, picks: number[], by: number): Cloud {
  const cloud = onVertices(ctx, picks), hit = new SurfaceHit(), p = cloud.positions
  for (let i = 0; i < cloud.count; i++) {
    const o = i * 3, reach = cloud.sizes[i] * by
    ctx.field.closest(p[o] + noise(o) * reach, p[o + 1] + noise(o + 1) * reach, p[o + 2] + noise(o + 2) * reach, hit)
    place(cloud, i, [hit.x, hit.y, hit.z], [hit.nx, hit.ny, hit.nz])
    if (i % 2) cloud.triangles[i] = hit.triangle
  }
  return cloud
}

function all(ctx: RunContext): number[] {
  return [...Array(ctx.candidates.count).keys()]
}

/** The step run to its end, with the stages it named on the way. */
function run(ctx: RunContext, cloud: Cloud): { mesh: WorkMesh; stages: string[]; ms: number } {
  const began = performance.now(), steps = triangulate(ctx, cloud), stages: string[] = []
  for (;;) {
    const step = steps.next()
    if (step.done) return { mesh: step.value, stages, ms: performance.now() - began }
    stages.push(step.value)
  }
}

// ---- The surface, counted from the triangles alone -----------------------------------------------------------------

interface Facts {
  triangles: number
  parts: number
  borderEdges: number
  loops: number           // closed runs of border edges
  crowded: number         // edges with more than two triangles, and vertices where two borders meet
  twice: number           // edges that two triangles run along in the same direction
  repeated: number        // triangles with a vertex twice
  fans: number            // vertices whose triangles are not one fan
  euler: number[]         // vertices - edges + triangles of each part, sorted
}

/** What the live triangles of a mesh say of its surface. Nothing of the corner table is used but tv. */
function facts(mesh: WorkMesh): Facts {
  const { tv } = mesh, n = mesh.vertices
  const edges = new Map<number, number>(), directed = new Set<number>(), used = new Uint8Array(n)
  const root = Int32Array.from({ length: n }, (_, v) => v)
  const find = (v: number): number => {
    while (root[v] !== v) v = root[v] = root[root[v]]
    return v
  }
  let triangles = 0, twice = 0, crowded = 0, repeated = 0
  // The corner at the start of every directed edge: two triangles that run along an edge in opposite directions are
  // neighbours in the fans at both its ends.
  const cornerFrom = new Map<number, number>()
  for (let t = 0; t < mesh.triangles; t++) {
    if (tv[t * 3] < 0) continue
    triangles++
    if (tv[t * 3] === tv[t * 3 + 1] || tv[t * 3 + 1] === tv[t * 3 + 2] || tv[t * 3 + 2] === tv[t * 3]) repeated++
    for (let k = 0; k < 3; k++) {
      const a = tv[t * 3 + k], b = tv[t * 3 + ((k + 1) % 3)]
      used[a] = 1
      if (directed.has(a * n + b)) twice++
      directed.add(a * n + b)
      cornerFrom.set(a * n + b, t * 3 + k)
      const key = Math.min(a, b) * n + Math.max(a, b)
      edges.set(key, (edges.get(key) ?? 0) + 1)
      root[find(a)] = find(b)
    }
  }
  // A border edge runs from one vertex to the next as its triangle does: the loops are followed that way.
  const after = new Map<number, number>()
  let borderEdges = 0
  for (const [key, count] of edges) {
    if (count > 2) crowded++
    if (count !== 1) continue
    borderEdges++
    const a = Math.floor(key / n), b = key % n, from = directed.has(a * n + b) ? a : b
    if (after.has(from)) crowded++
    after.set(from, from === a ? b : a)
  }
  let loops = 0
  const seen = new Set<number>()
  for (const start of after.keys()) {
    if (seen.has(start)) continue
    loops++
    for (let v = start; !seen.has(v); v = after.get(v)!) seen.add(v)
  }
  // Fans: the corners at a vertex, joined wherever two of their triangles share an edge at it.
  const fanOf = Int32Array.from({ length: mesh.triangles * 3 }, (_, c) => c)
  const fan = (c: number): number => {
    while (fanOf[c] !== c) c = fanOf[c] = fanOf[fanOf[c]]
    return c
  }
  for (const [key, c] of cornerFrom) {
    const a = Math.floor(key / n), b = key % n, back = cornerFrom.get(b * n + a)
    // The triangle that runs from b to a has its corner at a one after the corner that the edge starts from.
    if (back !== undefined) fanOf[fan(c)] = fan(back - (back % 3) + ((back % 3) + 1) % 3)
  }
  const fansAt = new Int32Array(n)
  for (const c of cornerFrom.values()) if (fan(c) === c) fansAt[tv[c]]++
  const fans = fansAt.reduce((sum, count) => sum + (count > 1 ? 1 : 0), 0)
  const perPart = new Map<number, number>()
  for (let v = 0; v < n; v++) if (used[v]) perPart.set(find(v), (perPart.get(find(v)) ?? 0) + 1)
  for (const key of edges.keys()) perPart.set(find(key % n), perPart.get(find(key % n))! - 1)
  for (let t = 0; t < mesh.triangles; t++) if (tv[t * 3] >= 0) perPart.set(find(tv[t * 3]), perPart.get(find(tv[t * 3]))! + 1)
  return {
    triangles, parts: perPart.size, borderEdges, loops, crowded, twice, repeated, fans,
    euler: [...perPart.values()].sort((a, b) => a - b),
  }
}

/** The model as it is after the cut alone. */
function modelFacts(source: PreparedSource): Facts {
  return facts(buildWorkMesh(source.positions, source.indices, 0, 0))
}

/** The result is a sound corner table and has the surface of the model: its parts, its borders, and the Euler number
 *  of each part, with every edge in two triangles that run along it in opposite directions, or in one on a border. */
function expectSurface(source: PreparedSource, mesh: WorkMesh, what = ''): Facts {
  assertWorkMesh(mesh)
  const model = modelFacts(source), got = facts(mesh)
  expect([got.crowded, got.twice], `${what}: edges that are not shared by two`).toEqual([0, 0])
  expect([got.repeated, got.fans], `${what}: triangles with a vertex twice, vertices with more than one fan`).toEqual([0, 0])
  expect({ parts: got.parts, loops: got.loops, euler: got.euler }, what)
    .toEqual({ parts: model.parts, loops: model.loops, euler: model.euler })
  return got
}

/** Every row is a vertex of the mesh, exactly where the row is, and no two rows are the same vertex. A row that is
 *  none lies within K.WELD of a row before it that is one; the cubes among those are what `dropped` counts. Returns
 *  the vertex of every row. */
function expectRows(ctx: RunContext, cloud: Cloud, mesh: WorkMesh, what = ''): Int32Array {
  const vertexOf = new Int32Array(cloud.rows).fill(-1), p = cloud.positions, faults: string[] = []
  for (let v = 0; v < mesh.vertices; v++) {
    const i = mesh.row[v]
    if (i < 0) continue
    if (i >= cloud.rows) faults.push(`vertex ${v} is row ${i}, and there are ${cloud.rows}`)
    else if (vertexOf[i] >= 0) faults.push(`row ${i} is vertex ${vertexOf[i]} and vertex ${v}`)
    else if (mesh.vc[v] < 0) faults.push(`vertex ${v} of row ${i} is removed`)
    else {
      vertexOf[i] = v
      for (let k = 0; k < 3; k++) {
        if (mesh.pos[v * 3 + k] !== p[i * 3 + k]) faults.push(`row ${i} is not where its vertex ${v} is`)
      }
    }
  }
  const weld = K.WELD * ctx.source.diagonal
  let droppedCubes = 0
  for (let i = 0; i < cloud.rows; i++) {
    if (vertexOf[i] >= 0) continue
    if (i < cloud.count) droppedCubes++
    let onAnother = false
    for (let j = 0; j < i && !onAnother; j++) {
      onAnother = vertexOf[j] >= 0
        && Math.hypot(p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1], p[j * 3 + 2] - p[i * 3 + 2]) <= weld
    }
    if (!onAnother) faults.push(`row ${i} is no vertex, and lies on no row before it`)
  }
  expect(faults.slice(0, 5), what).toEqual([])
  expect(mesh.dropped, `${what}: dropped`).toBe(droppedCubes)
  return vertexOf
}

/** Triangles of the result that are no triangle of G: not its three vertices, or not wound as G winds them. */
function strangers(indices: ArrayLike<number>, mesh: WorkMesh): number {
  const key = (a: number, b: number, c: number): string => (a < b && a < c ? `${a} ${b} ${c}` : b < c ? `${b} ${c} ${a}` : `${c} ${a} ${b}`)
  const own = new Set<string>()
  for (let c = 0; c < indices.length; c += 3) own.add(key(indices[c], indices[c + 1], indices[c + 2]))
  let count = 0
  for (let t = 0; t < mesh.triangles; t++) {
    if (mesh.tv[t * 3] >= 0 && !own.has(key(mesh.tv[t * 3], mesh.tv[t * 3 + 1], mesh.tv[t * 3 + 2]))) count++
  }
  return count
}

/** Vertices of the result that are no row of the cloud. */
function extras(mesh: WorkMesh): number {
  let count = 0
  for (let v = 0; v < mesh.vertices; v++) if (mesh.vc[v] >= 0 && mesh.row[v] < 0) count++
  return count
}

/** The normal of triangle t, as long as twice its area. */
function normalOf(mesh: WorkMesh, t: number): [number, number, number] {
  const { tv, pos } = mesh, a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3
  const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
  const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}

/** Triangles that face against the model under their middle, or have no area. */
function turned(source: PreparedSource, mesh: WorkMesh): number {
  const { tv, pos } = mesh, hit = new SurfaceHit()
  let count = 0
  for (let t = 0; t < mesh.triangles; t++) {
    if (tv[t * 3] < 0) continue
    const a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3, n = normalOf(mesh, t)
    source.closest((pos[a] + pos[b] + pos[c]) / 3, (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3,
      (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3, hit)
    if (!(n[0] * hit.nx + n[1] * hit.ny + n[2] * hit.nz > 0)) count++
  }
  return count
}

/** Six times the volume that the triangles enclose, counted with the way they are wound. */
function volume(mesh: WorkMesh): number {
  const { tv, pos } = mesh
  let sum = 0
  for (let t = 0; t < mesh.triangles; t++) {
    if (tv[t * 3] < 0) continue
    const a = tv[t * 3] * 3, n = normalOf(mesh, t)
    sum += pos[a] * n[0] + pos[a + 1] * n[1] + pos[a + 2] * n[2]
  }
  return sum
}

/** The corner that faces the edge from vertex a to vertex b in the triangle that runs along it that way; -1 if there
 *  is none. */
function cornerFacing(mesh: WorkMesh, a: number, b: number): number {
  for (let c = 0; c < mesh.triangles * 3; c++) if (mesh.tv[next(c)] === a && mesh.tv[prev(c)] === b) return c
  return -1
}

/** Whether the two triangles at the edge that corner c faces are bent by more than 40 degrees. */
function bent(mesh: WorkMesh, c: number): boolean {
  const n = normalOf(mesh, (c / 3) | 0), m = normalOf(mesh, (mesh.op[c] / 3) | 0)
  return n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < K.CREASE_COS * Math.hypot(...n) * Math.hypot(...m)
}

// ---- The samples ---------------------------------------------------------------------------------------------------

/** The cloud that is rougher than any the settling leaves: moved by up to 0.3 of a side along every axis. */
const ROUGH = 'moved far off their vertices'

describe('triangulate, on every sample', () => {
  it.each(SAMPLE_NAMES)('%s: sound, with the surface of the model and every cube a vertex of it', name => {
    const ctx = contextFor(TEST_MESHES[name]()), { source } = ctx
    const some = scrambled(ctx, 30), even = (EVEN as readonly string[]).includes(name)
    const clouds: [string, Cloud][] = [
      ['on scrambled vertices', onVertices(ctx, some)],
      ['moved off their vertices', jittered(ctx, some, 0.15)],
      ['on all vertices', onVertices(ctx, all(ctx), KIND.HELD)],
      ['one cube', onVertices(ctx, [ctx.candidates.count >> 1])],
      [ROUGH, jittered(ctx, some, 0.3)],
    ]
    for (const [what, cloud] of clouds) {
      const { mesh, stages } = run(ctx, cloud), label = `${name}, ${what}`
      expect(stages.every(stage => stage === STAGE), label).toBe(true)
      expectSurface(source, mesh, label)
      expectRows(ctx, cloud, mesh, label)
      expect(mesh.dropped, label).toBe(0)
      if (what === ROUGH) {
        // Cubes that lie as unevenly as these leave a few slivers that no flip can turn back: a vertex with three
        // edges that lies a hair outside the triangle of its neighbours. Seen: at most 0.94% and 2 triangles.
        if (even) expect(extras(mesh), `${label}: vertices that are no row`).toBeLessThanOrEqual(0.02 * cloud.rows)
        if (name === 'blob' || name === 'torus') expect(turned(source, mesh), `${label}: turned triangles`).toBeLessThanOrEqual(6)
        continue
      }
      if (cloud.count === 1) {
        // One point cannot be a surface: a ball needs four, a ring seven. Those are the extras, and no more.
        expect(extras(mesh), label).toBeLessThanOrEqual(8)
        continue
      }
      if (even) expect(extras(mesh), `${label}: vertices that are no row`).toBeLessThanOrEqual(0.01 * cloud.rows)
      if (source.closed) expect(volume(mesh), `${label}: wound as the model`).toBeGreaterThan(0)
      if (name === 'blob' || name === 'torus') expect(turned(source, mesh), `${label}: turned triangles`).toBe(0)
    }
    // With a cube held on every vertex nothing is left over; and where every vertex of G is one that a cube can
    // start on, the triangles are G's own: none lost, none made, and no edge flipped, however long or bent it is.
    const full = run(ctx, clouds[2][1]).mesh, G = ctx.candidates.mesh
    expect(extras(full)).toBe(0)
    if (ctx.candidates.count === G.positions.length / 3) {
      expect(facts(full).triangles).toBe(G.indices.length / 3)
      expect(strangers(G.indices, full), `${name}: triangles that are not the model's own`).toBe(0)
    }
  })
})

// ---- Rows that need care -------------------------------------------------------------------------------------------

describe('triangulate, row by row', () => {
  it('a row that lies on a row before it becomes no vertex, and a cube among those is counted', () => {
    const ctx = contextFor(blobSmall()), picks = scrambled(ctx, 30), n = picks.length
    const cloud = jittered(ctx, [...picks, picks[0], picks[1], picks[2]], 0.15), p = cloud.positions
    const weld = K.WELD * ctx.source.diagonal
    p.copyWithin(n * 3, 0, 3)                                  // exactly on row 0
    p.copyWithin((n + 1) * 3, 3, 6)                            // half the limit from row 1
    p[(n + 1) * 3] += weld / 2
    p.copyWithin((n + 2) * 3, 6, 9)                            // well beyond the limit from row 2: its own vertex
    p[(n + 2) * 3] += weld * 40
    // An added place on a cube: it is no vertex either, and it is not a cube.
    cloud.resizeAdded(1)
    const q = cloud.positions
    q.copyWithin((n + 3) * 3, 9, 12)
    cloud.kinds[n + 3] = KIND.ADDED
    cloud.origins[n + 3] = NO_ORIGIN
    cloud.sizes[n + 3] = cloud.sizes[0]
    cloud.triangles[n + 3] = -1

    const { mesh } = run(ctx, cloud)
    expectSurface(ctx.source, mesh)
    const vertexOf = expectRows(ctx, cloud, mesh)
    expect(mesh.dropped).toBe(2)
    expect([...vertexOf.subarray(n)].map(v => v >= 0)).toEqual([false, false, true, false])
  })

  it('a part that no cube lies on gets a vertex of its own, and stays a part', () => {
    const ctx = contextFor(twoCubesOnAVertex()), { candidates } = ctx
    // Cubes on the first of the two bodies only: it reaches from -1 to 1, the other from 1 to 3.
    const picks = scrambled(ctx, 40).filter(v => candidates.positions[v * 3] < 0.9)
    const cloud = onVertices(ctx, picks), { mesh } = run(ctx, cloud)
    const got = expectSurface(ctx.source, mesh)
    expectRows(ctx, cloud, mesh)
    expect(got.parts).toBe(2)
    // The other body is a closed surface of its own, which takes four vertices at the least; none of them is a row.
    expect(extras(mesh)).toBeGreaterThanOrEqual(4)
    let bare = 0
    for (let t = 0; t < mesh.triangles; t++) {
      if (mesh.tv[t * 3] >= 0 && [0, 1, 2].every(k => mesh.row[mesh.tv[t * 3 + k]] < 0)) bare++
    }
    expect(bare).toBeGreaterThanOrEqual(4)
  })

  it('a cube that lies on an edge cuts the edge, and leaves no triangle without area', () => {
    // G is the model here, so that every edge of the model is one edge of the working mesh.
    const ctx = plain(contextFor(cube(6))), { source } = ctx, picks = scrambled(ctx, 25)
    // More cubes in the middle of every seventh edge of the model, on the faces and on the creases.
    const edges: number[] = []
    for (let e = 0; e < source.edges.count; e += 7) edges.push(e)
    const cloud = onVertices(ctx, [...picks, ...edges.map(() => picks[0]), ...edges.map(() => picks[0])])
    const s = source.positions, n = source.vertexNormals
    edges.forEach((e, k) => {
      const a = source.edges.vertices[e * 2] * 3, b = source.edges.vertices[e * 2 + 1] * 3
      place(cloud, picks.length + k, [0, 1, 2].map(x => (s[a + x] + s[b + x]) / 2), [0, 1, 2].map(x => n[a + x]))
      // And behind those a row that knows its edge, further along it: by then the edge is not whole any more.
      const i = picks.length + edges.length + k
      place(cloud, i, [0, 1, 2].map(x => Math.fround(s[a + x] + (s[b + x] - s[a + x]) * 0.75)), [0, 1, 2].map(x => n[a + x]))
      cloud.kinds[i] = KIND.LINE
      cloud.lineEdge[i] = e
      cloud.lineAt[i] = 0.75
    })
    const { mesh } = run(ctx, cloud)
    expectSurface(source, mesh)
    expectRows(ctx, cloud, mesh)
    expect(mesh.dropped).toBe(0)
    let flat = 0
    for (let t = 0; t < mesh.triangles; t++) {
      if (mesh.tv[t * 3] >= 0 && !(Math.hypot(...normalOf(mesh, t)) > 1e-9)) flat++
    }
    expect(flat).toBe(0)
    expect(extras(mesh)).toBeLessThanOrEqual(0.01 * cloud.rows)
  })

  it('a cube whose triangle is not the one it lies on is put where it is all the same', () => {
    const ctx = contextFor(blobSmall()), cloud = jittered(ctx, scrambled(ctx, 30), 0.15)
    // Every second cube knows its triangle. Some of them now name one from elsewhere on the model.
    const stale: number[] = []
    for (let i = 1; i < cloud.count; i += 2) {
      if (i % 5) continue
      cloud.triangles[i] = (cloud.triangles[i] + (ctx.field.triangleCount >> 1)) % ctx.field.triangleCount
      stale.push(i)
    }
    expect(stale.length).toBeGreaterThan(20)
    const { mesh } = run(ctx, cloud)
    expectSurface(ctx.source, mesh)
    const vertexOf = expectRows(ctx, cloud, mesh)
    // No edge at such a cube reaches across the model.
    const { tv, pos } = mesh, isStale = new Set(stale.map(i => vertexOf[i]))
    let longest = 0
    for (let c = 0; c < mesh.triangles * 3; c++) {
      if (tv[c] < 0 || !isStale.has(tv[c])) continue
      const a = tv[c] * 3, b = tv[next(c)] * 3
      longest = Math.max(longest, Math.hypot(pos[a] - pos[b], pos[a + 1] - pos[b + 1], pos[a + 2] - pos[b + 2]))
    }
    expect(longest).toBeGreaterThan(0)
    expect(longest).toBeLessThan(4 * cloud.sizes[0])
    expect(turned(ctx.source, mesh)).toBe(0)
  })

  it('a row goes into the triangle that it lies in on the model, though a corner of it will move', () => {
    // One triangle from (0, 0) to (1, 0) and (0, 1). The row of its first corner has not quite come to it: it takes
    // the vertex there, and moves it into the triangle. The last row lies in the triangle as the model has it, and
    // outside it as it is once the corner has moved. It is put in while the corner is still where the model has it.
    const ctx = plain(contextOf(prepareSource(AWKWARD.oneTriangle()), makeParams({ fillGaps: false })))
    const cloud = onVertices(ctx, [0, 1, 2, 0])
    cloud.sizes.fill(0.6)
    place(cloud, 0, [0.25, 0.25, 0], [0, 0, 1])
    cloud.kinds[0] = KIND.CORNER
    cloud.lineVertex[0] = 0
    place(cloud, 3, [0.5, 0.1, 0], [0, 0, 1])
    const { mesh } = run(ctx, cloud)
    expectSurface(ctx.source, mesh)
    const vertexOf = expectRows(ctx, cloud, mesh)
    expect([...vertexOf.subarray(0, 3)]).toEqual([0, 1, 2])
    // The last row is a vertex inside, joined to the three corners; an edge of the triangle was not cut at it.
    const around: number[][] = []
    for (let t = 0; t < mesh.triangles; t++) {
      if (mesh.tv[t * 3] < 0) continue
      const rows = [0, 1, 2].map(k => mesh.row[mesh.tv[t * 3 + k]]), at = rows.indexOf(3)
      expect(at, `triangle ${t} has the last row`).toBeGreaterThanOrEqual(0)
      around.push([rows[(at + 1) % 3], rows[(at + 2) % 3]])
    }
    expect(around.sort((a, b) => a[0] - b[0])).toEqual([[0, 1], [1, 2], [2, 0]])
  })

  it('where cubes are held on their vertices the triangles between them stay the model\'s own', () => {
    // A cube held on every vertex of one half of the model, as under magnetism paint; on the other half, a little
    // away so that none of them lies in a triangle of the first, fewer cubes, and moved. On the turned cube the two
    // diagonals of a cell are as good as each other: a flip is always near.
    for (const input of [blobSmall, () => cubeTurned(8)]) {
      const ctx = contextFor(input()), { candidates } = ctx, G = candidates.mesh, at = candidates.positions
      expect(candidates.count).toBe(G.positions.length / 3)
      const held = all(ctx).filter(v => at[v * 3] + at[v * 3 + 1] > 0)
      const loose = scrambled(ctx, 40).filter(v => at[v * 3] + at[v * 3 + 1] < -0.2)
      const cloud = jittered(ctx, [...loose, ...held], 0.15)
      for (let i = loose.length; i < cloud.count; i++) {
        const v = held[i - loose.length]
        place(cloud, i, at.subarray(v * 3, v * 3 + 3), candidates.normals.subarray(v * 3, v * 3 + 3))
        cloud.kinds[i] = KIND.HELD
      }
      const { mesh } = run(ctx, cloud)
      expectSurface(ctx.source, mesh)
      const vertexOf = expectRows(ctx, cloud, mesh)
      // Every triangle of G between three held cubes is a triangle of the result. At the rim of the half there are
      // some more between three of them, where a vertex that no cube is on has gone.
      const isHeld = new Uint8Array(mesh.vertices)
      for (let i = loose.length; i < cloud.count; i++) isHeld[vertexOf[i]] = 1
      const key = (a: number, b: number, c: number): string => (a < b && a < c ? `${a} ${b} ${c}` : b < c ? `${b} ${c} ${a}` : `${c} ${a} ${b}`)
      const own = new Set<string>()
      for (let c = 0; c < G.indices.length; c += 3) {
        const [a, b, d] = G.indices.subarray(c, c + 3)
        if (isHeld[a] && isHeld[b] && isHeld[d]) own.add(key(a, b, d))
      }
      expect(own.size).toBeGreaterThan(100)
      const got = new Set<string>()
      for (let t = 0; t < mesh.triangles; t++) {
        const [a, b, d] = mesh.tv.subarray(t * 3, t * 3 + 3)
        if (a >= 0 && isHeld[a] && isHeld[b] && isHeld[d]) got.add(key(a, b, d))
      }
      const missing = [...own].filter(triangle => !got.has(triangle))
      expect(missing).toEqual([])
      expect(got.size - own.size).toBeLessThan(0.05 * own.size)
    }
  })

  it('an edge is not flipped when an end of it would be left with two edges', () => {
    // Two triangles on the long diagonal of a kite, a cube on each of the four vertices. The short diagonal makes the
    // rounder triangles, but each end of the long one has three edges, and would have two.
    const kite: SourceInput = {
      name: 'kite', positions: Float32Array.of(-0.2, 0.5, 0, 0, 0, 0, 0, 1, 0, 0.2, 0.5, 0), indices: Uint32Array.of(0, 1, 2, 3, 2, 1),
    }
    const ctx = plain(contextOf(prepareSource(kite), makeParams({ fillGaps: false })))
    const cloud = onVertices(ctx, [0, 1, 2, 3]), { mesh } = run(ctx, cloud)
    expectSurface(ctx.source, mesh)
    expect([...expectRows(ctx, cloud, mesh)]).toEqual([0, 1, 2, 3])
    expect(cornerFacing(mesh, 1, 2)).toBeGreaterThanOrEqual(0)
    expect(cornerFacing(mesh, 2, 1)).toBeGreaterThanOrEqual(0)
    // Between four triangles the same edge is flipped: its ends keep three edges each.
    const wide: SourceInput = {
      name: 'kite with wings', positions: Float32Array.of(-0.2, 0.5, 0, 0, 0, 0, 0, 1, 0, 0.2, 0.5, 0, -1, 0.5, 0, 1, 0.5, 0),
      indices: Uint32Array.of(0, 1, 2, 3, 2, 1, 4, 1, 0, 4, 0, 2, 5, 3, 1, 5, 2, 3),
    }
    const open = plain(contextOf(prepareSource(wide), makeParams({ fillGaps: false })))
    const flipped = run(open, onVertices(open, [0, 1, 2, 3, 4, 5])).mesh
    expectSurface(open.source, flipped)
    expect(cornerFacing(flipped, 1, 2)).toBe(-1)
    expect(cornerFacing(flipped, 0, 3)).toBeGreaterThanOrEqual(0)
  })

  it('a row that only lies near a vertex does not take it from the cube that started there', () => {
    const ctx = contextFor(cube(6)), picks = scrambled(ctx, 30)
    // Row 0 has moved to a hair from the vertex of the last row, which has not moved.
    const cloud = onVertices(ctx, picks), last = cloud.count - 1, p = cloud.positions
    const size = cloud.sizes[0], hit = new SurfaceHit()
    ctx.field.closest(p[last * 3] + size * 0.02, p[last * 3 + 1] + size * 0.02, p[last * 3 + 2] + size * 0.02, hit)
    place(cloud, 0, [hit.x, hit.y, hit.z], [hit.nx, hit.ny, hit.nz])
    const { mesh } = run(ctx, cloud)
    expectSurface(ctx.source, mesh)
    const vertexOf = expectRows(ctx, cloud, mesh)
    expect(mesh.dropped).toBe(0)
    expect(vertexOf[last]).toBe(ctx.candidates.meshVertex[picks[last]])
    expect(vertexOf[0]).not.toBe(vertexOf[last])
  })
})

// ---- Lines and corners ---------------------------------------------------------------------------------------------

/** The lines of the cube from -1 to 1, written out by hand: its twelve edges as chains between its eight corners.
 *  `rail[e]` is the chain that model edge e lies on, -1 for an edge on a face. */
function cubeLines(source: PreparedSource): { lines: Lines; rail: Int32Array } {
  const { positions: p, edges, vertexCount } = source
  const flat = (v: number, k: number): boolean => Math.abs(Math.abs(p[v * 3 + k]) - 1) < 1e-6
  const railOf = (a: number, b: number): string => {
    const fixed = [0, 1, 2].filter(k => flat(a, k) && flat(b, k) && Math.sign(p[a * 3 + k]) === Math.sign(p[b * 3 + k]))
    return fixed.length >= 2 ? fixed.map(k => `${k}${p[a * 3 + k] > 0 ? '+' : '-'}`).join('') : ''
  }
  const rails = new Map<string, number[]>()
  for (let e = 0; e < edges.count; e++) {
    const key = railOf(edges.vertices[e * 2], edges.vertices[e * 2 + 1])
    if (key) rails.set(key, [...(rails.get(key) ?? []), e])
  }
  const edgeLine = new Uint8Array(edges.count), vertexKind = new Uint8Array(vertexCount), rail = new Int32Array(edges.count).fill(-1)
  const chainStart = [0], chainVertices: number[] = [], chainEdges: number[] = [], chainArc: number[] = [], chainLength: number[] = []
  for (const list of rails.values()) {
    const a = edges.vertices[list[0] * 2], b = edges.vertices[list[0] * 2 + 1]
    const axis = [0, 1, 2].find(k => p[a * 3 + k] !== p[b * 3 + k])!
    // Along the rail: every edge from its lower end to its higher.
    const low = (e: number): number => Math.min(p[edges.vertices[e * 2] * 3 + axis], p[edges.vertices[e * 2 + 1] * 3 + axis])
    list.sort((e, f) => low(e) - low(f))
    const chain = chainStart.length - 1
    list.forEach((e, k) => {
      const [u, v] = [edges.vertices[e * 2], edges.vertices[e * 2 + 1]].sort((x, y) => p[x * 3 + axis] - p[y * 3 + axis])
      edgeLine[e] = 1
      rail[e] = chain
      vertexKind[u] = Math.max(vertexKind[u], 1)
      chainVertices.push(u)
      chainEdges.push(e)
      chainArc.push(p[u * 3 + axis] + 1)
      if (k === list.length - 1) {
        // The last vertex of an open chain has no edge to a next one: what stands there must not be read.
        chainVertices.push(v)
        chainEdges.push(list[0])
        chainArc.push(2)
      }
    })
    chainLength.push(2)
    chainStart.push(chainVertices.length)
  }
  const corners: number[] = []
  for (let v = 0; v < vertexCount; v++) if (flat(v, 0) && flat(v, 1) && flat(v, 2)) { corners.push(v); vertexKind[v] = 2 }
  return {
    rail,
    lines: {
      edgeLine, vertexKind, corners: Uint32Array.from(corners), chainStart: Uint32Array.from(chainStart),
      chainVertices: Uint32Array.from(chainVertices), chainEdges: Uint32Array.from(chainEdges),
      chainArc: Float64Array.from(chainArc), chainClosed: new Uint8Array(chainLength.length),
      chainLength: Float64Array.from(chainLength),
    },
  }
}

/** Makes row i a LINE row on model edge e of the cube, `at` of the way from its lower vertex to its higher. */
function lineRow(source: PreparedSource, cloud: Cloud, i: number, e: number, at: number): void {
  const p = source.positions, a = source.edges.vertices[e * 2] * 3, b = source.edges.vertices[e * 2 + 1] * 3
  const point = [0, 1, 2].map(k => Math.fround(p[a + k] + (p[b + k] - p[a + k]) * at))
  // The two faces that meet at the edge: the normal is half way between them.
  const faces = [0, 1, 2].filter(k => Math.abs(Math.abs(point[k]) - 1) < 1e-6 && p[a + k] === p[b + k])
  const mean = [0, 1, 2].map(k => (faces.includes(k) ? Math.sign(point[k]) / Math.sqrt(faces.length) : 0))
  place(cloud, i, point, mean)
  faces.forEach((k, f) => {
    for (let x = 0; x < 3; x++) cloud.sides[i * 9 + f * 3 + x] = x === k ? Math.sign(point[k]) : 0
  })
  cloud.sideCount[i] = faces.length
  cloud.kinds[i] = KIND.LINE
  cloud.lineEdge[i] = e
  cloud.lineAt[i] = at
}

describe('triangulate, with rows on lines and corners', () => {
  // G is the model in these tests, whatever the candidates of the day fill in: the rows are laid along its edges.
  const ctx = plain(contextFor(cube(8))), { source } = ctx, { lines, rail } = cubeLines(source)
  const withLines: RunContext = { ...ctx, lines }
  const withoutLines: RunContext = {
    ...ctx,
    lines: {
      edgeLine: new Uint8Array(source.edges.count), vertexKind: new Uint8Array(source.vertexCount),
      corners: new Uint32Array(0), chainStart: new Uint32Array(1), chainVertices: new Uint32Array(0),
      chainEdges: new Uint32Array(0), chainArc: new Float64Array(0), chainClosed: new Uint8Array(0),
      chainLength: new Float64Array(0),
    },
  }
  const p = source.positions
  const onRail = (v: number): boolean => lines.vertexKind[v] > 0

  it('the lines made by hand are the twelve edges of the cube', () => {
    expect(lines.chainClosed).toHaveLength(12)
    expect(lines.corners).toHaveLength(8)
    expect(lines.chainVertices).toHaveLength(12 * 9)
    expect(rail.filter(chain => chain >= 0)).toHaveLength(12 * 8)
  })

  /** The cloud of these tests: a row on every corner, rows along every edge of the cube, cubes on the faces, and
   *  added places behind them. Returns it with the rows of every chain in their order along it. */
  function lined(): { cloud: Cloud; chains: number[][]; snapped: number[]; addedOnLine: number } {
    const faces = scrambled(ctx, 50).filter(v => !onRail(v))
    const railEdges = [...rail.keys()].filter(e => rail[e] >= 0)
    // Three edges in the middle of their rails, each on a rail of its own: no corner at either end.
    const middle = railEdges.filter(e =>
      lines.vertexKind[source.edges.vertices[e * 2]] === 1 && lines.vertexKind[source.edges.vertices[e * 2 + 1]] === 1)
    const busy = middle[0], other = middle.find(e => rail[e] !== rail[busy])!
    const third = middle.find(e => rail[e] !== rail[busy] && rail[e] !== rail[other])!
    const rows = faces.length + 8 + railEdges.length + 4
    const cloud = onVertices(ctx, [...faces, ...Array<number>(rows - faces.length).fill(faces[0])])
    cloud.sizes.fill(0.25)                                     // the edge of the model
    for (let i = faces.length; i < rows; i++) cloud.starts.fill(9, i * 3, i * 3 + 3)     // they have all moved
    let i = faces.length
    const members: { chain: number; along: number; row: number }[] = []
    const add = (row: number, chain: number): void => {
      const from = lines.chainVertices[lines.chainStart[chain]] * 3, at = cloud.positions.subarray(row * 3, row * 3 + 3)
      members.push({ chain, along: Math.hypot(at[0] - p[from], at[1] - p[from + 1], at[2] - p[from + 2]), row })
    }
    for (const v of lines.corners) {
      place(cloud, i, p.subarray(v * 3, v * 3 + 3), source.vertexNormals.subarray(v * 3, v * 3 + 3))
      cloud.kinds[i] = KIND.CORNER
      cloud.lineVertex[i] = v
      for (let chain = 0; chain < 12; chain++) {
        const first = lines.chainVertices[lines.chainStart[chain]], last = lines.chainVertices[lines.chainStart[chain + 1] - 1]
        if (first === v || last === v) add(i, chain)
      }
      i++
    }
    // The middle of every edge of the model on a rail; on one of them three rows more, not in their order along
    // it, the last of them a hair from the vertex at its lower end.
    for (const e of railEdges) { lineRow(source, cloud, i, e, 0.5); add(i++, rail[e]) }
    lineRow(source, cloud, i, busy, 0.8); add(i++, rail[busy])
    lineRow(source, cloud, i, busy, 0.25); add(i++, rail[busy])
    const snapped = [i, i + 1]
    lineRow(source, cloud, i, busy, 0.03); add(i++, rail[busy])
    // And on another edge a row a hair from the vertex at its higher end.
    lineRow(source, cloud, i, third, 0.97); add(i++, rail[third])
    expect(i).toBe(rows)

    // Added places: two on faces, whose line columns are the zeros that a new row has, and one on a line.
    cloud.resizeAdded(3)
    // The two on faces lie in the middle of triangles away from the edges of the cube: a row nearer to a line than
    // the rows on it would draw the vertices of the line to itself.
    const t = source.indices, inner: number[] = []
    for (let f = 0; f < source.triangleCount; f++) if (!onRail(t[f * 3]) && !onRail(t[f * 3 + 1]) && !onRail(t[f * 3 + 2])) inner.push(f)
    for (const [k, triangle] of [[0, inner[3]], [1, inner[inner.length >> 1]]]) {
      const middle = [0, 1, 2].map(x => (p[t[triangle * 3] * 3 + x] + p[t[triangle * 3 + 1] * 3 + x] + p[t[triangle * 3 + 2] * 3 + x]) / 3)
      place(cloud, rows + k, middle, source.faceNormals.subarray(triangle * 3, triangle * 3 + 3))
      cloud.kinds[rows + k] = KIND.ADDED
    }
    const addedOnLine = rows + 2
    lineRow(source, cloud, addedOnLine, other, 0.7); add(addedOnLine, rail[other])
    for (let row = rows; row < rows + 3; row++) {
      cloud.origins[row] = NO_ORIGIN
      cloud.sizes[row] = 0.25
      cloud.triangles[row] = -1
      cloud.goals.fill(NaN, row * 3, row * 3 + 3)
    }
    const chains: number[][] = Array.from({ length: 12 }, () => [])
    for (const m of members.sort((a, b) => a.along - b.along || a.row - b.row)) chains[m.chain].push(m.row)
    return { cloud, chains, snapped, addedOnLine }
  }

  it('they are vertices on their lines, in their order, and the edges between them are locked', () => {
    const { cloud, chains, snapped } = lined(), { mesh } = run(withLines, cloud)
    expectSurface(source, mesh)
    const vertexOf = expectRows(withLines, cloud, mesh)
    expect(mesh.dropped).toBe(0)
    expect(extras(mesh)).toBe(0)
    // A row a hair from an end of its edge took the vertex of the model there; every corner row took its corner.
    for (const i of snapped) {
      const ends = source.edges.vertices.subarray(cloud.lineEdge[i] * 2, cloud.lineEdge[i] * 2 + 2)
      expect(vertexOf[i]).toBe(ends[cloud.lineAt[i] < 0.5 ? 0 : 1])
    }
    for (let i = 0; i < cloud.rows; i++) if (cloud.kinds[i] === KIND.CORNER) expect(vertexOf[i]).toBe(cloud.lineVertex[i])

    // Two rows that follow each other on a chain are joined by an edge, and it is locked from both sides.
    const follow = new Set<string>()
    for (const chain of chains) {
      expect(chain.length).toBeGreaterThanOrEqual(10)          // two corners and the middles of eight edges
      for (let k = 0; k + 1 < chain.length; k++) {
        const a = vertexOf[chain[k]], b = vertexOf[chain[k + 1]], c = cornerFacing(mesh, a, b), o = cornerFacing(mesh, b, a)
        expect(c, `rows ${chain[k]} and ${chain[k + 1]} are joined`).toBeGreaterThanOrEqual(0)
        expect(mesh.op[c]).toBe(o)
        expect([mesh.locked[c], mesh.locked[o]]).toEqual([1, 1])
        follow.add(`${Math.min(a, b)} ${Math.max(a, b)}`)
      }
    }
    // What is locked is those edges and the edges that are bent, and nothing else; a border has no lock.
    let locked = 0
    for (let c = 0; c < mesh.triangles * 3; c++) {
      if (mesh.tv[c] < 0) continue
      const o = mesh.op[c], a = mesh.tv[next(c)], b = mesh.tv[prev(c)]
      const wanted = o >= 0 && (follow.has(`${Math.min(a, b)} ${Math.max(a, b)}`) || bent(mesh, c))
      if (mesh.locked[c] !== (wanted ? 1 : 0)) throw new Error(`corner ${c}: locked ${mesh.locked[c]}, wanted ${wanted}`)
      locked += mesh.locked[c]
    }
    expect(locked).toBeGreaterThanOrEqual(2 * 12 * 9)
    // The edges of the cube are still edges: no triangle cuts a corner off.
    expect(turned(source, mesh)).toBe(0)
    for (let t = 0; t < mesh.triangles; t++) {
      if (mesh.tv[t * 3] < 0) continue
      const n = normalOf(mesh, t), l = Math.hypot(...n)
      expect(Math.max(Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])) / l, `triangle ${t} lies in a face`).toBeGreaterThan(0.999999)
    }
  })

  it('without the lines the same rows are still vertices, and nothing is locked but the bends', () => {
    const { cloud } = lined(), { mesh } = run(withoutLines, cloud)
    expectSurface(source, mesh)
    expectRows(withoutLines, cloud, mesh)
    for (let c = 0; c < mesh.triangles * 3; c++) {
      if (mesh.tv[c] < 0) continue
      expect(mesh.locked[c], `corner ${c}`).toBe(mesh.op[c] >= 0 && bent(mesh, c) ? 1 : 0)
    }
  })

  it('a row that has not come to its line or its corner goes in where it is', () => {
    const { cloud, addedOnLine } = lined(), corner = [...cloud.kinds.subarray(0, cloud.count)].indexOf(KIND.CORNER)
    // Both in the middle of a face, far from where their columns say.
    place(cloud, corner, [0.1, 0.2, 1], [0, 0, 1])
    place(cloud, addedOnLine, [-1, 0.1, 0.3], [-1, 0, 0])
    const { mesh } = run(withLines, cloud)
    expectSurface(source, mesh)
    const vertexOf = expectRows(withLines, cloud, mesh)
    expect(vertexOf[corner]).not.toBe(cloud.lineVertex[corner])
  })

  /** A line along y = 0 over the top of the cube, as the border of a gap would be: one open chain over a flat face,
   *  with the vertices of the model on it and the edges of the model between them. */
  function acrossTheTop(): { across: Lines; chain: number[]; steps: number[] } {
    const along = [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75]
    const vertexAt = (x: number, y: number): number => {
      for (let v = 0; v < source.vertexCount; v++) if (p[v * 3] === x && p[v * 3 + 1] === y && p[v * 3 + 2] === 1) return v
      throw new Error(`The cube has no vertex at ${x}, ${y} on its top.`)
    }
    const edgeOf = (a: number, b: number): number => {
      const { vertices, count } = source.edges
      for (let e = 0; e < count; e++) if (vertices[e * 2] === Math.min(a, b) && vertices[e * 2 + 1] === Math.max(a, b)) return e
      throw new Error(`The cube has no edge from ${a} to ${b}.`)
    }
    const chain = along.map(x => vertexAt(x, 0)), steps = chain.slice(1).map((v, k) => edgeOf(chain[k], v))
    const across: Lines = {
      ...withoutLines.lines, chainStart: Uint32Array.of(0, chain.length), chainVertices: Uint32Array.from(chain),
      chainEdges: Uint32Array.from([...steps, steps[0]]), chainArc: Float64Array.from(along.map(x => x + 0.75)),
      chainClosed: new Uint8Array(1), chainLength: Float64Array.of(1.5),
    }
    return { across, chain, steps }
  }

  it('on a line across a flat face the edges between its rows stay, though a flip would make rounder triangles', () => {
    // Rows on the line every two edges of the model, and between every two of them a cube close to the line on
    // either side.
    const { across, steps } = acrossTheTop()
    const elsewhere = scrambled(ctx, 50).filter(v => !(p[v * 3 + 2] === 1 && Math.abs(p[v * 3 + 1]) < 0.5))
    const cloud = onVertices(ctx, [...elsewhere, ...Array<number>(3 + 4).fill(elsewhere[0])])
    cloud.sizes.fill(0.25)
    const onLine: number[] = []
    let i = elsewhere.length
    for (const k of [0, 2, 4]) {
      onLine.push(i)
      lineRow(source, cloud, i, steps[k], 0.5)
      cloud.normals.set([0, 0, 1], i * 3)
      cloud.sides.set([0, 0, 1], i * 9)
      cloud.sideCount[i++] = 1
    }
    for (const x of [-0.375, 0.125]) for (const y of [0.1, -0.1]) place(cloud, i++, [x, y, 1], [0, 0, 1])
    for (let row = elsewhere.length; row < cloud.count; row++) cloud.starts.fill(9, row * 3, row * 3 + 3)

    const joined = (mesh: WorkMesh, vertexOf: Int32Array): number[] =>
      [0, 1].map(k => cornerFacing(mesh, vertexOf[onLine[k]], vertexOf[onLine[k + 1]]))
    const held = run({ ...ctx, lines: across }, cloud).mesh
    expectSurface(source, held)
    const corners = joined(held, expectRows(ctx, cloud, held))
    for (const c of corners) {
      expect(c).toBeGreaterThanOrEqual(0)
      expect(bent(held, c)).toBe(false)
      expect([held.locked[c], held.locked[held.op[c]]]).toEqual([1, 1])
    }
    // The same cloud on a model without that line: the two edges are flipped away.
    const loose = run(withoutLines, cloud).mesh
    expectSurface(source, loose)
    expect(joined(loose, expectRows(ctx, cloud, loose))).toEqual([-1, -1])
  })

  it('held cubes on the vertices of a line stand on it: the edges of the line between them are locked', () => {
    // A cube held on every vertex, as at a density of 100: none of them is a LINE or a CORNER row.
    const { across, chain } = acrossTheTop(), cloud = onVertices(ctx, all(ctx), KIND.HELD)
    const corners = (mesh: WorkMesh): number[] => chain.slice(1).map((v, k) => cornerFacing(mesh, chain[k], v))
    const lined = run({ ...ctx, lines: across }, cloud).mesh
    expectSurface(source, lined)
    expectRows(ctx, cloud, lined)
    for (const c of corners(lined)) {
      expect(c).toBeGreaterThanOrEqual(0)
      expect(bent(lined, c)).toBe(false)
      expect([lined.locked[c], lined.locked[lined.op[c]]]).toEqual([1, 1])
    }
    // The same cloud on a model without that line: the edges are there, as every edge between held cubes is, and
    // nothing locks them.
    const loose = run(withoutLines, cloud).mesh
    for (const c of corners(loose)) {
      expect(c).toBeGreaterThanOrEqual(0)
      expect([loose.locked[c], loose.locked[loose.op[c]]]).toEqual([0, 0])
    }
    // A cube that is not held there is no row of the line: the two rows beside it follow each other.
    const gap = onVertices(ctx, all(ctx), KIND.HELD)
    gap.kinds[chain[3]] = KIND.FREE
    const open = run({ ...ctx, lines: across }, gap).mesh
    const locks = corners(open).map(c => (c < 0 ? -1 : open.locked[c]))
    expect(locks).toEqual([1, 1, 0, 0, 1, 1])
  })

  it('on a border a row cuts the one triangle at its edge, and the border stays the border', () => {
    const open = plain(contextFor(spikes(16))), model = open.source, edges = model.edges
    const border = [...Array(edges.count).keys()].filter(e => edges.uses[e] === 1)
    expect(border.length).toBeGreaterThan(8)
    const onBorder = new Uint8Array(model.vertexCount)
    for (const e of border) onBorder[edges.vertices[e * 2]] = onBorder[edges.vertices[e * 2 + 1]] = 1
    const inner = scrambled(open, 40).filter(v => !onBorder[v])
    const cloud = onVertices(open, [...inner, ...border.map(() => inner[0])])
    const s = model.positions
    border.forEach((e, k) => {
      const i = inner.length + k, a = edges.vertices[e * 2] * 3, b = edges.vertices[e * 2 + 1] * 3
      place(cloud, i, [0, 1, 2].map(x => Math.fround((s[a + x] + s[b + x]) / 2)), model.vertexNormals.subarray(a, a + 3))
      cloud.kinds[i] = KIND.LINE
      cloud.lineEdge[i] = e
      cloud.lineAt[i] = 0.5
    })
    const { mesh } = run(open, cloud)
    const got = expectSurface(model, mesh)
    const vertexOf = expectRows(open, cloud, mesh)
    expect(got.loops).toBe(1)
    // The border of the result goes through the rows on the border of the model, and through nothing else.
    const rim = new Set<number>()
    for (let c = 0; c < mesh.triangles * 3; c++) {
      if (mesh.tv[c] >= 0 && mesh.op[c] < 0) { rim.add(mesh.tv[next(c)]); rim.add(mesh.tv[prev(c)]) }
    }
    expect([...rim].sort((a, b) => a - b)).toEqual([...vertexOf.subarray(inner.length)].sort((a, b) => a - b))
    expect(got.borderEdges).toBe(border.length)
  })

  it('with G cut finer than the model: rows on the points of an edge, between them, and in the pieces of a face', () => {
    const coarse = contextFor(cube(4)), model = coarse.source, edges = model.edges
    const G = tessellate(model.positions, model.indices, edges, new Uint32Array(edges.count).fill(3),
      new Float64Array(edges.count).fill(0.5 / 3))
    expect(G.positions.length / 3).toBeGreaterThan(model.vertexCount)
    const made = cubeLines(model)
    const fine: RunContext = { ...plain(coarse, G), lines: made.lines }
    const railEdges = [...made.rail.keys()].filter(e => made.rail[e] >= 0)
    const faces = scrambled(fine, 60).filter(v => made.lines.vertexKind[v] === 0)
    const moved = jittered(fine, faces, 0.3)
    const rows = faces.length + 8 + railEdges.length * 2
    const cloud = onVertices(fine, [...faces, ...Array<number>(rows - faces.length).fill(faces[0])])
    cloud.sizes.fill(0.5 / 3)
    for (let i = 0; i < faces.length; i++) {
      place(cloud, i, moved.positions.subarray(i * 3, i * 3 + 3), moved.normals.subarray(i * 3, i * 3 + 3))
      cloud.triangles[i] = moved.triangles[i]
    }
    let i = faces.length
    for (const v of made.lines.corners) {
      place(cloud, i, model.positions.subarray(v * 3, v * 3 + 3), model.vertexNormals.subarray(v * 3, v * 3 + 3))
      cloud.kinds[i] = KIND.CORNER
      cloud.lineVertex[i++] = v
    }
    // On every edge of a rail: one row on the first point that G has there, one between that point and the next.
    const onPoint: number[] = []
    for (const e of railEdges) {
      onPoint.push(i)
      lineRow(model, cloud, i++, e, 1 / 3)
      lineRow(model, cloud, i++, e, 0.5)
    }
    for (let row = faces.length; row < rows; row++) cloud.starts.fill(9, row * 3, row * 3 + 3)
    const { mesh } = run(fine, cloud)
    expectSurface(model, mesh)
    const vertexOf = expectRows(fine, cloud, mesh)
    expect(mesh.dropped).toBe(0)
    // A row on a point of G took that point: it is a vertex that G had, where its edge has its points.
    railEdges.forEach((e, k) => expect(vertexOf[onPoint[k]], `edge ${e}`).toBe(G.edgeStart[e]))
    expect(turned(model, mesh)).toBe(0)
    expect(extras(mesh)).toBeLessThanOrEqual(0.01 * cloud.rows)
  })
})

// ---- Models that are not a plain closed surface --------------------------------------------------------------------

describe('triangulate, on the awkward models', () => {
  it.each(Object.keys(AWKWARD))('%s: the surface of the model as the cut leaves it', name => {
    const ctx = contextFor(AWKWARD[name]()), { source } = ctx
    const some = scrambled(ctx, 30)
    const clouds: [string, Cloud][] = [
      ['on scrambled vertices', onVertices(ctx, some)],
      ['moved off their vertices', jittered(ctx, some, 0.15)],
      ['on all vertices', onVertices(ctx, all(ctx), KIND.HELD)],
      ['one cube', onVertices(ctx, [ctx.candidates.count >> 1])],
    ]
    for (const [what, cloud] of clouds) {
      const { mesh } = run(ctx, cloud), label = `${name}, ${what}`
      expectSurface(source, mesh, label)
      expectRows(ctx, cloud, mesh, label)
    }
  })
})

// ---- The same every time, and nothing but its own result changed ---------------------------------------------------

describe('triangulate, as a step', () => {
  const ctx = contextFor(blobSmall())

  it('gives the same mesh bit for bit for the same cloud', () => {
    const cloud = jittered(ctx, scrambled(ctx, 30), 0.3)
    const first = run(ctx, cloud).mesh, second = run(ctx, cloud).mesh
    expect(second).toEqual(first)
    expect(second.tv).not.toBe(first.tv)
  })

  it('names its stages, and changes neither the cloud nor what it was given', () => {
    const cloud = jittered(ctx, scrambled(ctx, 30), 0.3)
    cloud.resizeAdded(1)
    place(cloud, cloud.count, ctx.source.positions.subarray(0, 3), ctx.source.vertexNormals.subarray(0, 3))
    cloud.sizes[cloud.count] = cloud.sizes[0]
    cloud.triangles[cloud.count] = -1
    const columns = (): ArrayLike<number>[] => [cloud.positions, cloud.normals, cloud.origins, cloud.starts, cloud.goals,
      cloud.sizes, cloud.axes, cloud.kinds, cloud.magnets, cloud.sides, cloud.sideCount, cloud.lineEdge, cloud.lineAt,
      cloud.lineVertex, cloud.triangles]
    const before = structuredClone(columns()), G = ctx.candidates.mesh, cubes = cloud.count
    const given = structuredClone([G.positions, G.indices, ctx.candidates.meshVertex, ctx.field.positions])
    const { mesh, stages } = run(ctx, cloud)
    expect(stages.length).toBeGreaterThanOrEqual(4)             // cut and insert, label, collapse, flip
    expect(new Set(stages)).toEqual(new Set([STAGE]))
    expect(columns()).toEqual(before)
    expect([cloud.count, cloud.added, cloud.round, cloud.scale]).toEqual([cubes, 1, 0, 1])
    expect([G.positions, G.indices, ctx.candidates.meshVertex, ctx.field.positions]).toEqual(given)
    // Room for the rows was asked for, and what is in use lies within it.
    expect(mesh.triangles * 3).toBeLessThanOrEqual(mesh.tv.length)
    expect(mesh.vertices).toBeLessThanOrEqual(mesh.vc.length)
    expect(mesh.tv).toHaveLength((G.indices.length / 3 + 2 * cloud.rows + 8) * 3)
  })

  it('a step that is left after its first stage has changed nothing', () => {
    const cloud = onVertices(ctx, scrambled(ctx, 30)), before = structuredClone(cloud)
    const steps = triangulate(ctx, cloud)
    expect(steps.next()).toEqual({ done: false, value: STAGE })
    steps.return?.(undefined as never)
    expect(cloud).toEqual(before)
  })
})

// ---- Speed ---------------------------------------------------------------------------------------------------------

describe('triangulate, in time', () => {
  it('the blob: 12,289 cubes in under 400 ms and a cube on every vertex in under 800 ms (three times that here)', () => {
    const ctx = contextFor(blob())
    expect(ctx.candidates.count).toBe(40962)
    // The 30% of the vertices that come first when they are put in a scrambled order.
    const order = all(ctx).sort((a, b) => scramble(a) - scramble(b))
    const some = order.slice(0, pointsFor(ctx.candidates.count, 30)).sort((a, b) => a - b)
    expect(some).toHaveLength(12289)
    run(ctx, onVertices(ctx, some.slice(0, 500)))                // once, so that the code is compiled
    const third = run(ctx, onVertices(ctx, some))
    const whole = run(ctx, onVertices(ctx, all(ctx), KIND.HELD))
    expectSurface(ctx.source, third.mesh)
    expectSurface(ctx.source, whole.mesh)
    expect(third.ms).toBeLessThan(3 * 400)
    expect(whole.ms).toBeLessThan(3 * 800)
  })
})
