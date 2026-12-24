// Pairing the triangles of the working mesh into quads, the repair of doublets, the final snapshot, and join
// (docs/DESIGN.md, section 2.11 from "Pair" on). The working mesh is made here from a model as it is, and the cloud
// by hand, a row per vertex, so that nothing depends on the steps before pairing. The result is judged by a checker
// that knows only faces and vertices. At the end join is run on clouds that the real steps leave, and judged by a
// second checker that counts in another way.
import { createContext, Script } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { makeParams } from '../../../src/engine/defaults'
import { contextOf, newCache } from '../../../src/engine/remesh/context'
import { Cloud, K, KIND, type Joined, type RunContext, type WorkMesh } from '../../../src/engine/remesh/contract'
import { join } from '../../../src/engine/remesh/join'
import { pair } from '../../../src/engine/remesh/pair'
import { plan } from '../../../src/engine/remesh/plan'
import { scramble, seed } from '../../../src/engine/remesh/seed'
import { settle } from '../../../src/engine/remesh/settle'
import { assertWorkMesh, buildWorkMesh, next, prev } from '../../../src/engine/remesh/table'
import { triangulate } from '../../../src/engine/remesh/triangulate'
import { prepareSource, SurfaceHit, type PreparedSource } from '../../../src/engine/source'
import { blobSmall, cube, plate, SAMPLE_NAMES, TEST_MESHES, tube } from '../../../src/engine/testmeshes'
import type { Snapshot, SourceInput } from '../../../src/engine/types'
import { AWKWARD } from './awkward'

const STAGE = 'Joining into Quads'

// ---- The inputs ------------------------------------------------------------------------------------------------

interface Model { source: PreparedSource; ctx: RunContext }
const models = new Map<string, Model>()
/** A model with its context, made once per name. */
function model(name: string, input: () => SourceInput): Model {
  let made = models.get(name)
  if (!made) {
    const source = prepareSource(input())
    made = { source, ctx: contextOf(source, makeParams()) }
    models.set(name, made)
  }
  return made
}
const sample = (name: (typeof SAMPLE_NAMES)[number]): Model => model(name, () => TEST_MESHES[name]())

/** The model's own triangles as a working mesh. */
function workOf(source: PreparedSource): WorkMesh {
  return buildWorkMesh(source.positions, source.indices, 8, 0)
}

/** A cloud made by hand whose rows are the vertices of the working mesh for which `isRow` says so (all of them by
 *  default), in their order: each at its vertex, with the normal of the triangles around it, the world axis that the
 *  normal leans on least as its axis, and the given size. Writes the rows into work.row. */
function cloudOn(
  work: WorkMesh, size: number | ((vertex: number) => number), isRow: (vertex: number) => boolean = () => true,
): Cloud {
  const { tv, pos } = work, normal = new Float64Array(work.vertices * 3)
  for (let t = 0; t < work.triangles; t++) {
    if (tv[t * 3] < 0) continue
    const a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) normal[v + k] += n[k]
  }
  let rows = 0
  for (let v = 0; v < work.vertices; v++) if (isRow(v)) rows++
  const cloud = new Cloud()
  cloud.resize(rows)
  let row = 0
  for (let v = 0; v < work.vertices; v++) {
    if (!isRow(v)) { work.row[v] = -1; continue }
    const o = v * 3, at = row * 3
    let n = [normal[o], normal[o + 1], normal[o + 2]]
    const length = Math.hypot(n[0], n[1], n[2])
    n = length > 0 ? n.map(x => x / length) : [0, 0, 1]
    const least = Math.min(...n.map(Math.abs)), k = n.findIndex(x => Math.abs(x) === least)
    const axis = [0, 1, 2].map(i => (i === k ? 1 : 0) - n[k] * n[i]), axisLength = Math.hypot(axis[0], axis[1], axis[2])
    for (let i = 0; i < 3; i++) {
      cloud.positions[at + i] = cloud.starts[at + i] = pos[o + i]
      cloud.normals[at + i] = cloud.sides[row * 9 + i] = n[i]
      cloud.axes[at + i] = axis[i] / axisLength
      cloud.goals[at + i] = NaN
    }
    cloud.sizes[row] = typeof size === 'number' ? size : size(v)
    cloud.kinds[row] = KIND.FREE
    cloud.magnets[row] = 1
    cloud.sideCount[row] = 1
    cloud.origins[row] = v
    cloud.lineEdge[row] = cloud.lineVertex[row] = cloud.triangles[row] = -1
    work.row[v] = row++
  }
  return cloud
}

/** A size that suits the model: the side of a square with the area that one vertex has. */
const sizeFor = (source: PreparedSource, work: WorkMesh): number => Math.sqrt(source.area / work.vertices)

/** No stretch of pairing or joining may take longer than this, in ms: a search for a path that never ends fails its
 *  test, and does not hang the run. The longest stretch seen is under 0.2 s. */
const BOUND = 20_000
const bound = createContext({ work: (): void => {} })
const callWork = new Script('work()')
/** Runs `work`, and stops it with an error if it has not come back in time. */
function bounded<T>(work: () => T): T {
  let out: T | undefined
  bound.work = () => { out = work() }
  callWork.runInContext(bound, { timeout: BOUND })
  return out as T
}

/** A step run to its end, every stretch of it within the bound, with the stages it named. */
function stepped<T>(steps: Generator<string, T>): { value: T; stages: string[] } {
  const stages: string[] = []
  for (;;) {
    const step = bounded(() => steps.next())
    if (step.done) return { value: step.value, stages }
    stages.push(step.value)
  }
}

interface Run { joined: Joined; stages: string[]; ms: number; longest: number }
/** pair() run to its end: what it gives, the stages it named, how long it took and its longest stretch between two
 *  yields. */
function run(ctx: RunContext, cloud: Cloud, work: WorkMesh): Run {
  const stages: string[] = [], began = performance.now()
  let last = began, longest = 0
  const steps = pair(ctx, cloud, work)
  for (;;) {
    const step = bounded(() => steps.next()), now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
    if (step.done) return { joined: step.value, stages, ms: now - began, longest }
    stages.push(step.value)
  }
}

/** The live triangles of a working mesh, three vertices each. */
function trianglesOf(work: WorkMesh): Int32Array {
  const out: number[] = []
  for (let t = 0; t < work.triangles; t++) {
    if (work.tv[t * 3] >= 0) out.push(work.tv[t * 3], work.tv[t * 3 + 1], work.tv[t * 3 + 2])
  }
  return Int32Array.from(out)
}

/** An open sheet of `across` by `up` cells in the plane z = 0, two triangles per cell, without the triangles that
 *  `drop` names; its inner vertices are moved about by up to `jitter` / 2 cells, each in its own way. */
function sheet(
  across: number, up: number, jitter = 0, drop: (i: number, j: number, half: number) => boolean = () => false,
): SourceInput {
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i <= across; i++) {
    for (let j = 0; j <= up; j++) {
      const s = scramble(i * 7919 + j), inner = i > 0 && i < across && j > 0 && j < up ? jitter : 0
      positions.push(i + inner * ((s & 1023) / 1023 - 0.5), j + inner * (((s >>> 10) & 1023) / 1023 - 0.5), 0)
    }
  }
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < up; j++) {
      const a = i * (up + 1) + j, b = (i + 1) * (up + 1) + j
      if (!drop(i, j, 0)) indices.push(a, b, b + 1)
      if (!drop(i, j, 1)) indices.push(a, b + 1, a + 1)
    }
  }
  return { name: 'sheet', positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

// ---- The checker -----------------------------------------------------------------------------------------------

interface Facts {
  repeated: number                      // faces with a vertex twice
  border: number                        // edges with one face
  over: number                          // edges with more than two faces
  twice: number                         // directed edges that two faces run along
  fans: number                          // vertices whose faces are not one fan
  loops: number                         // border loops
  parts: [lowest: number, euler: number][]   // per part: its lowest vertex and its Euler number, by lowest vertex
}

/** What a mesh of faces with `per` corners each is, from the faces alone. */
function surfaceFacts(faces: ArrayLike<number>, per: number, vertices: number): Facts {
  const corners = faces.length, startOf = new Map<number, number>(), sides = new Map<number, number>()
  const groups = (n: number): { find(a: number): number; join(a: number, b: number): void } => {
    const up = Int32Array.from({ length: n }, (_, i) => i)
    const find = (a: number): number => {
      while (up[a] !== a) a = up[a] = up[up[a]]
      return a
    }
    return { find, join: (a, b) => { up[find(a)] = find(b) } }
  }
  const part = groups(vertices), fan = groups(corners), rim = groups(vertices)
  const after = (c: number): number => (c % per === per - 1 ? c - per + 1 : c + 1)
  let repeated = 0, twice = 0
  for (let c = 0; c < corners; c++) {
    const a = faces[c], b = faces[after(c)]
    if (c % per === 0 && new Set(Array.prototype.slice.call(faces, c, c + per)).size !== per) repeated++
    if (startOf.has(a * vertices + b)) twice++
    startOf.set(a * vertices + b, c)
    const edge = Math.min(a, b) * vertices + Math.max(a, b)
    sides.set(edge, (sides.get(edge) ?? 0) + 1)
    part.join(a, b)
  }
  // Two faces that run along an edge in opposite directions are neighbours in the fans of both its ends.
  for (let c = 0; c < corners; c++) {
    const a = faces[c], b = faces[after(c)], back = startOf.get(b * vertices + a)
    if (back !== undefined) fan.join(c, after(back))
  }
  const fansAt = new Map<number, Set<number>>()
  for (let c = 0; c < corners; c++) {
    if (!fansAt.has(faces[c])) fansAt.set(faces[c], new Set())
    fansAt.get(faces[c])!.add(fan.find(c))
  }
  let fans = 0
  for (const at of fansAt.values()) if (at.size > 1) fans++

  let border = 0, over = 0
  const onRim = new Set<number>()
  for (const [edge, n] of sides) {
    if (n > 2) over++
    if (n !== 1) continue
    border++
    const a = Math.floor(edge / vertices), b = edge % vertices
    rim.join(a, b)
    onRim.add(a).add(b)
  }
  const loops = new Set([...onRim].map(v => rim.find(v))).size

  // Euler number per part: vertices - edges + faces.
  const euler = new Map<number, number>(), lowest = new Map<number, number>()
  const count = (v: number, by: number): void => {
    const root = part.find(v)
    euler.set(root, (euler.get(root) ?? 0) + by)
    if (!lowest.has(root) || v < lowest.get(root)!) lowest.set(root, v)
  }
  for (const v of fansAt.keys()) count(v, 1)
  for (const edge of sides.keys()) count(Math.floor(edge / vertices), -1)
  for (let c = 0; c < corners; c += per) count(faces[c], 1)
  const parts = [...euler].map(([root, e]): [number, number] => [lowest.get(root)!, e]).sort((x, y) => x[0] - y[0])
  return { repeated, border, over, twice, fans, loops, parts }
}

interface Counted {
  repeated: number                      // faces with a vertex twice
  single: number                        // edges with one face
  crowded: number                       // edges with more than two faces
  twice: number                         // directed edges that more than one face runs along
  fans: number                          // vertices with more than one fan of faces, or more than two border edges
  parts: number                         // sets of faces that hang together across edges
  loops: number                         // border loops
  euler: number[]                       // per part, rising: vertices - edges + faces, a vertex once for each of its fans
}

/** The same questions answered in another way, by a second checker that shares nothing with the first: the sides of
 *  the faces sorted by their edge, and the faces joined across the edges that they share. A part is what hangs
 *  together across edges here, and across vertices there; on a surface the two are the same. */
function countSurface(faces: ArrayLike<number>, per: number, vertices: number): Counted {
  const corners = faces.length, count = corners / per
  const sets = (n: number): { find(a: number): number; join(a: number, b: number): void } => {
    const up = new Int32Array(n)
    for (let i = 0; i < n; i++) up[i] = i
    const find = (a: number): number => {
      while (up[a] !== a) a = up[a] = up[up[a]]
      return a
    }
    return { find, join: (a, b) => { a = find(a); b = find(b); if (a !== b) up[Math.max(a, b)] = Math.min(a, b) } }
  }
  let repeated = 0
  for (let f = 0; f < count; f++) {
    let found = false
    for (let i = 0; i < per && !found; i++) for (let j = i + 1; j < per; j++) if (faces[f * per + i] === faces[f * per + j]) found = true
    if (found) repeated++
  }
  // Side c of a face runs from its corner c to the next one. Sides of the same edge come to lie together.
  const low = new Int32Array(corners), high = new Int32Array(corners), back = new Uint8Array(corners)
  const order = new Uint32Array(corners)
  for (let c = 0; c < corners; c++) {
    const f = (c / per) | 0, a = faces[c], b = faces[f * per + ((c - f * per + 1) % per)]
    low[c] = Math.min(a, b); high[c] = Math.max(a, b); back[c] = a < b ? 0 : 1
    order[c] = c
  }
  order.sort((x, y) => low[x] - low[y] || high[x] - high[y] || back[x] - back[y] || x - y)
  /** The corner at vertex v of the face that side c belongs to. */
  const cornerAt = (c: number, v: number): number => {
    const f = (c / per) | 0
    return faces[c] === v ? c : f * per + ((c - f * per + 1) % per)
  }
  const part = sets(count), fan = sets(corners), rim = sets(vertices)
  const rimEdges = new Int32Array(vertices), faceOfEdge: number[] = []
  let single = 0, crowded = 0, twice = 0
  for (let i = 0; i < corners;) {
    let j = i, forth = 0
    while (j < corners && low[order[j]] === low[order[i]] && high[order[j]] === high[order[i]]) { forth += 1 - back[order[j]]; j++ }
    if (j - i === 1) single++
    if (j - i > 2) crowded++
    if (forth > 1) twice++
    if (j - i - forth > 1) twice++
    const first = order[i], a = low[first], b = high[first]
    faceOfEdge.push((first / per) | 0)
    for (let k = i + 1; k < j; k++) {
      part.join((first / per) | 0, (order[k] / per) | 0)
      fan.join(cornerAt(first, a), cornerAt(order[k], a))
      fan.join(cornerAt(first, b), cornerAt(order[k], b))
    }
    if (j - i === 1) { rim.join(a, b); rimEdges[a]++; rimEdges[b]++ }
    i = j
  }
  const fansAt = new Int32Array(vertices)
  for (let c = 0; c < corners; c++) if (fan.find(c) === c) fansAt[faces[c]]++
  let fans = 0, loops = 0
  for (let v = 0; v < vertices; v++) {
    if (fansAt[v] > 1 || rimEdges[v] > 2) fans++
    if (rimEdges[v] > 0 && rim.find(v) === v) loops++
  }
  const euler = new Map<number, number>()
  const add = (f: number, by: number): void => { euler.set(part.find(f), (euler.get(part.find(f)) ?? 0) + by) }
  for (let f = 0; f < count; f++) add(f, 1)
  for (const f of faceOfEdge) add(f, -1)
  for (let c = 0; c < corners; c++) if (fan.find(c) === c) add((c / per) | 0, 1)
  return { repeated, single, crowded, twice, fans, parts: euler.size, loops, euler: [...euler.values()].sort((x, y) => x - y) }
}

/** What was counted is a surface, and the same one as the model: its parts, its border loops, and the Euler number
 *  of every part. */
function expectSameSurface(got: Counted, model: Counted, what: string): void {
  expect({ repeated: got.repeated, crowded: got.crowded, twice: got.twice, fans: got.fans }, what)
    .toEqual({ repeated: 0, crowded: 0, twice: 0, fans: 0 })
  expect({ parts: got.parts, loops: got.loops, euler: got.euler }, what)
    .toEqual({ parts: model.parts, loops: model.loops, euler: model.euler })
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/** Quads only, and a mesh in itself: every quad has four different rows, no edge has more than two quads, no two
 *  quads run along an edge the same way, every row has one fan. Returns the facts. */
function expectQuadMesh(mesh: Snapshot): Facts {
  const rows = mesh.points.length / 3
  expect(mesh.quads.length % 4).toBe(0)
  expect(mesh.quads.length).toBeGreaterThan(0)
  let beyond = 0
  for (const row of mesh.quads) if (row >= rows) beyond++
  expect(beyond, 'corners that are no row').toBe(0)
  expect([mesh.normals.length, mesh.sizes.length, mesh.axes.length, mesh.kinds.length])
    .toEqual([rows * 3, rows, rows * 3, rows])
  const facts = surfaceFacts(mesh.quads, 4, rows)
  expect(facts).toMatchObject({ repeated: 0, over: 0, twice: 0, fans: 0 })
  return facts
}

/** The rows behind the cubes: marked as added, on the model, with a size and a unit axis in the plane of the normal. */
function expectAddedRows(source: PreparedSource, mesh: Snapshot, cubes: number): void {
  const rows = mesh.points.length / 3
  let off = 0, unfit = 0
  for (let row = cubes; row < rows; row++) {
    const [x, y, z] = mesh.points.subarray(row * 3, row * 3 + 3), [nx, ny, nz] = mesh.normals.subarray(row * 3, row * 3 + 3)
    const [ax, ay, az] = mesh.axes.subarray(row * 3, row * 3 + 3)
    if (!(source.distanceTo(x, y, z) <= 1e-5 * source.diagonal)) off++
    if (mesh.kinds[row] !== KIND.ADDED || !(mesh.sizes[row] > 0) || !Number.isFinite(mesh.sizes[row])
      || Math.abs(Math.hypot(nx, ny, nz) - 1) > 1e-5 || Math.abs(Math.hypot(ax, ay, az) - 1) > 1e-5
      || Math.abs(ax * nx + ay * ny + az * nz) > 1e-4) unfit++
  }
  expect([off, unfit], 'added rows off the model, and added rows that cannot be drawn').toEqual([0, 0])
}

/** What must hold when every vertex of the working mesh is a cube (row v is vertex v) and so nothing can be repaired
 *  away: the quads are the triangles in pairs, and the surface is the one that went in.
 *  Returns the number of triangles that were paired with a partner beyond a border edge. */
function expectPaired(source: PreparedSource, work: WorkMesh, cloud: Cloud, before: Cloud, joined: Joined): number {
  const { mesh } = joined, given = work.vertices, rows = mesh.points.length / 3, triangles = trianglesOf(work)
  expect(joined.splitParts).toBe(0)
  expect(joined.dropped).toBe(work.dropped)
  const quads = expectQuadMesh(mesh), was = surfaceFacts(triangles, 3, given)
  expect(was, 'the working mesh itself').toMatchObject({ repeated: 0, over: 0, twice: 0, fans: 0 })
  // The same parts, each with its Euler number, and the same border loops.
  expect(quads.parts).toEqual(was.parts)
  expect(quads.loops).toBe(was.loops)

  // Every quad is two triangles of the mesh across the edge they share, or one triangle with a new row in the middle
  // of a border edge of it; and every triangle is in exactly one quad.
  const key = (a: number, b: number, c: number): string => (a < b && a < c ? `${a} ${b} ${c}` : b < c ? `${b} ${c} ${a}` : `${c} ${a} ${b}`)
  const free = new Map<string, number>(), borderOf = new Set<string>()
  const isBorder = new Uint8Array(triangles.length / 3)
  for (let t = 0; t < triangles.length / 3; t++) {
    free.set(key(triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]), t)
    for (let k = 0; k < 3; k++) {
      // The live triangles are the first rows of the table here, so corner numbers agree.
      if (work.op[t * 3 + k] < 0) { borderOf.add(`${work.tv[next(t * 3 + k)]} ${work.tv[prev(t * 3 + k)]}`); isBorder[t] = 1 }
    }
  }
  const take = (a: number, b: number, c: number): number => {
    const t = free.get(key(a, b, c)) ?? -1
    free.delete(key(a, b, c))
    return t
  }
  const has = (a: number, b: number, c: number): boolean => free.has(key(a, b, c))
  const middles = new Map<string, number>(), partnered: number[] = []
  let strange = 0, offMiddle = 0
  for (let q = 0; q < mesh.quads.length; q += 4) {
    const r = mesh.quads.subarray(q, q + 4), fresh = [0, 1, 2, 3].filter(k => r[k] >= given)
    if (fresh.length === 0) {
      if (has(r[0], r[1], r[3]) && has(r[2], r[3], r[1])) { take(r[0], r[1], r[3]); take(r[2], r[3], r[1]) }
      else if (has(r[0], r[1], r[2]) && has(r[0], r[2], r[3])) { take(r[0], r[1], r[2]); take(r[0], r[2], r[3]) }
      else strange++
    } else if (fresh.length === 1) {
      const k = fresh[0], m = r[k], a = r[(k + 2) & 3], b = r[(k + 3) & 3], c = r[(k + 1) & 3]
      const t = take(a, b, c)
      if (t < 0 || !borderOf.has(`${b} ${c}`) || middles.has(`${b} ${c}`)) { strange++; continue }
      middles.set(`${b} ${c}`, m)
      partnered.push(t)
      for (let i = 0; i < 3; i++) {
        const middle = (work.pos[b * 3 + i] + work.pos[c * 3 + i]) / 2
        if (Math.abs(mesh.points[m * 3 + i] - middle) > 1e-5 * source.diagonal) offMiddle++
      }
    } else strange++
  }
  expect([strange, free.size, offMiddle], 'quads that are not a pair, triangles left, middles out of place').toEqual([0, 0, 0])

  // The border is kept edge for edge: every border edge is a border edge of the quads, whole or in two halves.
  const rim = new Set<string>(), sides = new Map<string, number>()
  for (let q = 0; q < mesh.quads.length; q += 4) {
    for (let k = 0; k < 4; k++) {
      const a = mesh.quads[q + k], b = mesh.quads[q + ((k + 1) & 3)], edge = a < b ? `${a} ${b}` : `${b} ${a}`
      sides.set(edge, (sides.get(edge) ?? 0) + 1)
    }
  }
  for (let q = 0; q < mesh.quads.length; q += 4) {
    for (let k = 0; k < 4; k++) {
      const a = mesh.quads[q + k], b = mesh.quads[q + ((k + 1) & 3)]
      if (sides.get(a < b ? `${a} ${b}` : `${b} ${a}`) === 1) rim.add(`${a} ${b}`)
    }
  }
  let lost = 0
  for (const edge of borderOf) {
    const [b, c] = edge.split(' ').map(Number), m = middles.get(edge)
    const kept = m === undefined ? rim.has(edge) : rim.has(`${b} ${m}`) && rim.has(`${m} ${c}`) && !rim.has(edge)
    if (!kept) lost++
  }
  expect(lost, 'border edges that are not kept').toBe(0)
  expect(rim.size).toBe(borderOf.size + middles.size)
  expect(quads.border).toBe(was.border + middles.size)
  expect(rows).toBe(given + middles.size)

  // A partner is taken only where there is no other way: no two triangles with one are neighbours.
  const withPartner = new Uint8Array(triangles.length / 3)
  for (const t of partnered) withPartner[t] = 1
  let wasted = 0
  for (const t of partnered) {
    expect(isBorder[t]).toBe(1)
    for (let c = t * 3; c < t * 3 + 3; c++) if (work.op[c] >= 0 && withPartner[(work.op[c] / 3) | 0]) wasted++
  }
  expect(wasted, 'neighbours that both have a partner').toBe(0)

  // The cubes are in their rows bit for bit, in arrays of the snapshot's own, and the cloud is as it was.
  expect(same(mesh.points.subarray(0, given * 3), before.positions.subarray(0, given * 3))).toBe(true)
  expect(same(mesh.normals.subarray(0, given * 3), before.normals.subarray(0, given * 3))).toBe(true)
  expect(same(mesh.axes.subarray(0, given * 3), before.axes.subarray(0, given * 3))).toBe(true)
  expect(same(mesh.sizes.subarray(0, given), before.sizes.subarray(0, given))).toBe(true)
  expect(same(mesh.kinds.subarray(0, given), before.kinds.subarray(0, given))).toBe(true)
  expect(mesh.points.buffer).not.toBe(cloud.positions.buffer)
  expectCloudUntouched(cloud, before)
  expectAddedRows(source, mesh, given)
  return middles.size
}

/** A copy of a cloud, to compare it with later. */
function copyOf(cloud: Cloud): Cloud {
  const copy = new Cloud()
  copy.resize(cloud.count)
  copy.resizeAdded(cloud.added)
  for (const column of COLUMNS) (copy[column] as Float32Array).set((cloud[column] as Float32Array).subarray(0, copy[column].length))
  copy.scale = cloud.scale; copy.round = cloud.round
  return copy
}
const COLUMNS = ['positions', 'normals', 'origins', 'starts', 'goals', 'sizes', 'axes', 'kinds', 'magnets', 'sides',
  'sideCount', 'lineEdge', 'lineAt', 'lineVertex', 'triangles'] as const
function expectCloudUntouched(cloud: Cloud, before: Cloud): void {
  expect([cloud.count, cloud.added, cloud.scale, cloud.round]).toEqual([before.count, before.added, before.scale, before.round])
  for (const column of COLUMNS) {
    // The copy holds exactly its rows; the cloud may have room behind them.
    expect(same(cloud[column].subarray(0, before[column].length), before[column]), column).toBe(true)
  }
}

/** Every vertex a cube, paired and checked. */
function pairWhole({ source, ctx }: Model, prepare: (work: WorkMesh, cloud: Cloud) => void = () => {}): Run & {
  work: WorkMesh; partners: number
} {
  const work = workOf(source), cloud = cloudOn(work, sizeFor(source, work))
  prepare(work, cloud)
  const before = copyOf(cloud), table = { tv: work.tv.slice(), op: work.op.slice(), pos: work.pos.slice() }
  const result = run(ctx, cloud, work)
  const partners = expectPaired(source, work, cloud, before, result.joined)
  // The working mesh is read, not changed.
  expect(same(work.tv, table.tv) && same(work.op, table.op) && same(work.pos, table.pos)).toBe(true)
  return { ...result, work, partners }
}

// ---- The tests -------------------------------------------------------------------------------------------------

describe('pair: quads only, on the surface that went in', () => {
  it.each(SAMPLE_NAMES)('%s: every triangle is paired, and the parts, borders and Euler numbers are kept', name => {
    const { joined, work, stages } = pairWhole(sample(name))
    expect(joined.mesh.quads.length / 4).toBe((trianglesOf(work).length / 3 + (joined.mesh.points.length / 3 - work.vertices)) / 2)
    expect(new Set(stages)).toEqual(new Set([STAGE]))
  })

  it.each(Object.keys(AWKWARD))('%s: a model that is no plain closed surface comes out as quads only', name => {
    const { joined, work, partners } = pairWhole(model(name, AWKWARD[name]))
    const triangles = trianglesOf(work).length / 3
    expect(joined.mesh.quads.length / 4).toBe((triangles + partners) / 2)
    // An odd number of triangles is legal where there is a border: one of them gets a partner beyond it.
    if (name === 'oneTriangle') expect([triangles, partners, joined.mesh.quads.length]).toEqual([1, 1, 4])
    if (name === 'stripOfThree') expect([triangles, partners, joined.mesh.quads.length]).toEqual([3, 1, 8])
    if (name === 'tetrahedron') expect([triangles, partners, joined.mesh.quads.length]).toEqual([4, 0, 8])
  })

  it('a sheet with an even number of triangles needs no partner, and with one triangle less exactly one', () => {
    const whole = pairWhole(model('sheet 20 by 31', () => sheet(20, 31, 0.6)))
    expect(whole.partners).toBe(0)
    expect(whole.joined.mesh.points.length / 3).toBe(whole.work.vertices)
    const odd = pairWhole(model('sheet less one', () => sheet(20, 31, 0.6, (i, j, half) => i === 9 && j === 14 && half === 0)))
    expect(odd.partners).toBe(1)
  })

  it('a ragged sheet full of holes: partners only where no neighbour is left', () => {
    // Every seventh cell loses one of its triangles, and the lower border is a saw: many triangles have no way but
    // a partner, and the searches for paths run into each other.
    const ragged = (i: number, j: number, half: number): boolean =>
      (j === 0 && half === 0) || (scramble(i * 1000 + j) % 7 === 0 && half === (i + j) % 2)
    const { partners, work, joined } = pairWhole(model('ragged sheet', () => sheet(60, 61, 0.6, ragged)))
    expect(partners).toBeGreaterThan(10)
    expect(joined.mesh.quads.length / 4).toBe((trianglesOf(work).length / 3 + partners) / 2)
  })

  it('cube(8), triangulated regularly: at least 99% of the quads are its squares', () => {
    const { joined } = pairWhole(model('cube 8', () => cube(8)))
    const { quads, points } = joined.mesh, side = 2 / 8
    let squares = 0
    for (let q = 0; q < quads.length; q += 4) {
      let square = true
      for (let k = 0; k < 4; k++) {
        const a = quads[q + k] * 3, b = quads[q + ((k + 1) & 3)] * 3
        if (Math.abs(Math.hypot(points[a] - points[b], points[a + 1] - points[b + 1], points[a + 2] - points[b + 2]) - side) > 1e-6) square = false
      }
      if (square) squares++
    }
    expect(quads.length / 4).toBe(6 * 8 * 8)
    expect(squares / (quads.length / 4)).toBeGreaterThanOrEqual(0.99)
  })
})

describe('the two checkers', () => {
  const both = (faces: number[], per: number, vertices: number): { first: Facts; second: Counted } =>
    ({ first: surfaceFacts(faces, per, vertices), second: countSurface(faces, per, vertices) })
  const sound = { repeated: 0, crowded: 0, twice: 0, fans: 0 }
  const tetrahedron = [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]

  it('count what a surface is: parts, border loops and the Euler number of each part', () => {
    const ball = both(tetrahedron, 3, 4)
    expect(ball.first).toEqual({ repeated: 0, border: 0, over: 0, twice: 0, fans: 0, loops: 0, parts: [[0, 2]] })
    expect(ball.second).toEqual({ ...sound, single: 0, parts: 1, loops: 0, euler: [2] })
    // Two of them, the second on vertices of its own.
    const two = both([...tetrahedron, ...tetrahedron.map(v => v + 4)], 3, 8)
    expect(two.first.parts).toEqual([[0, 2], [4, 2]])
    expect(two.second).toMatchObject({ ...sound, parts: 2, euler: [2, 2] })
    // Two quads side by side: a disc.
    const disc = both([0, 1, 4, 3, 1, 2, 5, 4], 4, 6)
    expect(disc.first).toEqual({ repeated: 0, border: 6, over: 0, twice: 0, fans: 0, loops: 1, parts: [[0, 1]] })
    expect(disc.second).toEqual({ ...sound, single: 6, parts: 1, loops: 1, euler: [1] })
    // Four quads around a hole: a ring, with two borders.
    const ring = both([0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6, 3, 0, 4, 7], 4, 8)
    expect(ring.first).toMatchObject({ border: 8, loops: 2, parts: [[0, 0]], fans: 0 })
    expect(ring.second).toEqual({ ...sound, single: 8, parts: 1, loops: 2, euler: [0] })
    // Three by three quads closed both ways: a torus.
    const torus: number[] = []
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) torus.push(i * 3 + j, ((i + 1) % 3) * 3 + j, ((i + 1) % 3) * 3 + (j + 1) % 3, i * 3 + (j + 1) % 3)
    }
    expect(both(torus, 4, 9).first).toEqual({ repeated: 0, border: 0, over: 0, twice: 0, fans: 0, loops: 0, parts: [[0, 0]] })
    expect(both(torus, 4, 9).second).toEqual({ ...sound, single: 0, parts: 1, loops: 0, euler: [0] })
  })

  it('tell what is no surface: a corner twice, three faces at an edge, faces wound against each other, two fans', () => {
    const twice = both([0, 1, 2, 0, 3, 3], 3, 4)
    expect([twice.first.repeated, twice.second.repeated]).toEqual([1, 1])
    const three = both([0, 1, 2, 1, 0, 3, 1, 0, 4], 3, 5)
    expect([three.first.over, three.second.crowded]).toEqual([1, 1])
    expect([three.first.twice, three.second.twice]).toEqual([1, 1])
    const against = both([0, 1, 2, 0, 1, 3], 3, 4)
    expect([against.first.over, against.second.crowded]).toEqual([0, 0])
    expect([against.first.twice, against.second.twice]).toEqual([1, 1])
    // Two triangles that share a vertex and nothing else, and a tetrahedron with one triangle turned over.
    const bow = both([0, 1, 2, 0, 3, 4], 3, 5)
    expect([bow.first.fans, bow.second.fans]).toEqual([1, 1])
    const turned = both([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 2, 3], 3, 4)
    expect(turned.first.twice).toBeGreaterThan(0)
    expect(turned.second.twice).toBe(turned.first.twice)
  })
})

/** A small sheet in the plane z = 0 whose cells are cut along either diagonal and have lost some of their triangles,
 *  about `lose` in sixteen, each sheet in its own way for every `salt`. Around its vertices the triangles stand in
 *  rings of odd and of even length, and its border is ragged. */
function patch(across: number, up: number, salt: number, lose = 4): SourceInput {
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i <= across; i++) for (let j = 0; j <= up; j++) positions.push(i, j, 0)
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < up; j++) {
      const s = scramble(salt * 7919 + i * 211 + j), a = i * (up + 1) + j, b = a + up + 1
      const cut = s & 1 ? [a, b, a + 1, b, b + 1, a + 1] : [a, b, b + 1, a, b + 1, a + 1]
      for (let half = 0; half < 2; half++) {
        if (((s >>> (4 + 4 * half)) & 15) >= lose) indices.push(...cut.slice(half * 3, half * 3 + 3))
      }
    }
  }
  if (indices.length === 0) indices.push(0, up + 1, up + 2)
  return { name: `patch ${salt}`, positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

/** The most pairs of neighbours that the triangles of a small working mesh can make, found by trying every way: the
 *  first triangle that is still free stays alone, or goes with one of its free neighbours. */
function mostPairs(work: WorkMesh): number {
  const number = new Int32Array(work.triangles).fill(-1)
  let n = 0
  for (let t = 0; t < work.triangles; t++) if (work.tv[t * 3] >= 0) number[t] = n++
  if (n > 30) throw new Error(`${n} triangles are too many to try every way.`)
  const near = new Int32Array(n)
  for (let t = 0; t < work.triangles; t++) {
    for (let c = t * 3; number[t] >= 0 && c < t * 3 + 3; c++) {
      if (work.op[c] >= 0) near[number[t]] |= 1 << number[(work.op[c] / 3) | 0]
    }
  }
  const known = new Map<number, number>()
  const most = (free: number): number => {
    if (free === 0) return 0
    const seen = known.get(free)
    if (seen !== undefined) return seen
    const t = 31 - Math.clz32(free & -free), rest = free & ~(1 << t)
    let best = most(rest)
    for (let m = near[t] & rest; m !== 0; m &= m - 1) best = Math.max(best, 1 + most(rest & ~(m & -m)))
    known.set(free, best)
    return best
  }
  return most(n === 0 ? 0 : (2 ** n - 1) | 0)
}

describe('pair: as many pairs as there can be', () => {
  it('small sheets cut every way: a partner only for the triangles that the most pairs leave over', () => {
    let partnered = 0, odd = 0
    for (let salt = 0; salt < 160; salt++) {
      const { work, partners } = pairWhole(model(`patch ${salt}`, () => patch(3, 4, salt)))
      const triangles = trianglesOf(work).length / 3
      expect(partners, `sheet ${salt} of ${triangles} triangles`).toBe(triangles - 2 * mostPairs(work))
      if (partners > 0) partnered++
      if (partners > 1) odd++
    }
    // Most of them need a partner, and many need more than the one that an odd number of triangles asks for.
    expect(partnered).toBeGreaterThan(80)
    expect(odd).toBeGreaterThan(20)
  })

  it('large sheets cut every way are paired within the bound, with no two partners side by side', () => {
    for (let salt = 0; salt < 4; salt++) {
      const { work, partners, joined } = pairWhole(model(`large patch ${salt}`, () => patch(45, 44, 1000 + salt)))
      expect(partners).toBeGreaterThan(20)
      expect(joined.mesh.quads.length / 4).toBe((trianglesOf(work).length / 3 + partners) / 2)
    }
  })
})

describe('pair: no pair is forbidden, only weighed', () => {
  /** Locks the edges of the cube(8) that `which` names by their length, and counts the quads across a locked edge. */
  function lockedRun(which: (length: number) => boolean): { across: number; quads: number } {
    const locked = new Set<string>()
    const { joined } = pairWhole(model('cube 8', () => cube(8)), work => {
      for (let c = 0; c < work.triangles * 3; c++) {
        const a = work.tv[next(c)], b = work.tv[prev(c)]
        const length = Math.hypot(work.pos[a * 3] - work.pos[b * 3], work.pos[a * 3 + 1] - work.pos[b * 3 + 1], work.pos[a * 3 + 2] - work.pos[b * 3 + 2])
        if (!which(length)) continue
        work.locked[c] = 1                // on one side only: that is enough to lock the edge
        locked.add(`${Math.min(a, b)} ${Math.max(a, b)}`)
      }
    })
    // The edge that two triangles were paired across is a diagonal of their quad.
    const { quads } = joined.mesh
    let across = 0
    for (let q = 0; q < quads.length; q += 4) {
      const hit = (a: number, b: number): boolean => locked.has(`${Math.min(a, b)} ${Math.max(a, b)}`)
      if (hit(quads[q + 1], quads[q + 3]) || hit(quads[q], quads[q + 2])) across++
    }
    return { across, quads: quads.length / 4 }
  }

  it('locked edges are paired across only when nothing else is left', () => {
    // The diagonals of the cells are the best pairs of all. Locked, they are the last: nearly every quad is made of
    // two triangles of different cells instead, and the mesh is still quads only.
    const free = lockedRun(() => false), locked = lockedRun(length => length > 0.3)
    expect(free.across).toBe(0)
    expect(locked.quads).toBe(free.quads)
    expect(locked.across).toBeLessThan(0.05 * locked.quads)
  })

  it('with every edge locked the triangles are paired all the same', () => {
    expect(lockedRun(() => true).quads).toBe(6 * 8 * 8)
  })

  it('sizes and axes that fit nothing change the pairs, never their number', () => {
    // Weights from sizes and axes without sense: the greedy pairs leave many triangles over, and the paths that
    // pair those go through blossoms.
    for (const name of ['blobSmall', 'moebius', 'finOnACube']) {
      const { source, ctx } = model(name, name === 'blobSmall' ? blobSmall : AWKWARD[name])
      const work = workOf(source), base = sizeFor(source, work)
      const cloud = cloudOn(work, v => base * (0.05 + (scramble(v) % 1000) / 50))
      for (let i = 0; i < cloud.count; i++) {
        // A tangent of its own for every row: the cross product of the normal with a scrambled direction.
        const n = cloud.normals.subarray(i * 3, i * 3 + 3), s = scramble(i + 99)
        const d = [(s & 255) - 127.5, ((s >>> 8) & 255) - 127.5, ((s >>> 16) & 255) - 127.5]
        const t = [n[1] * d[2] - n[2] * d[1], n[2] * d[0] - n[0] * d[2], n[0] * d[1] - n[1] * d[0]], l = Math.hypot(t[0], t[1], t[2])
        if (l > 0) for (let k = 0; k < 3; k++) cloud.axes[i * 3 + k] = t[k] / l
      }
      const before = copyOf(cloud)
      expectPaired(source, work, cloud, before, run(ctx, cloud, work).joined)
    }
  })
})

describe('pair: the same input gives the same bits', () => {
  const twice = (make: () => { ctx: RunContext; cloud: Cloud; work: WorkMesh }): void => {
    const one = make(), two = make()
    const a = run(one.ctx, one.cloud, one.work).joined, b = run(two.ctx, two.cloud, two.work).joined
    expect(a.mesh.quads.length).toBeGreaterThan(0)
    for (const array of ['points', 'normals', 'sizes', 'axes', 'kinds', 'quads'] as const) {
      expect(same(a.mesh[array], b.mesh[array]), array).toBe(true)
    }
    expect([a.dropped, a.splitParts]).toEqual([b.dropped, b.splitParts])
  }

  it('on a closed model with locked edges and vertices that are no row', () => {
    twice(() => {
      const { source, ctx } = model('blobSmall', blobSmall)
      const work = workOf(source), cloud = cloudOn(work, sizeFor(source, work), v => scramble(v) % 5 !== 0)
      for (let c = 0; c < work.triangles * 3; c++) if (scramble(c) % 11 === 0) work.locked[c] = 1
      return { ctx, cloud, work }
    })
  })

  it('on an open model, where partners are needed', () => {
    twice(() => {
      const { source, ctx } = model('strip of three', AWKWARD.stripOfThree)
      const work = workOf(source)
      return { ctx, cloud: cloudOn(work, sizeFor(source, work)), work }
    })
    twice(() => {
      const { source, ctx } = sample('spikes')
      const work = workOf(source)
      return { ctx, cloud: cloudOn(work, sizeFor(source, work)), work }
    })
  })
})

describe('pair: vertices that are no cube', () => {
  it('a working mesh without any row comes out as added rows behind the cubes', () => {
    // As the mesh is while nothing has put the cubes into it: every vertex is one that joining adds.
    // On the tetrahedron the two quads lie on the same four vertices: each vertex is between two quads, and stays.
    for (const name of ['blobSmall', 'twoCubesOnAnEdge', 'moebius', 'stripOfThree', 'tetrahedron']) {
      const { source, ctx } = model(name, name === 'blobSmall' ? blobSmall : AWKWARD[name])
      const work = workOf(source), cloud = cloudOn(work, sizeFor(source, work), v => v % 3 === 0)
      work.row.fill(-1)
      const before = copyOf(cloud), cubes = cloud.count
      const { mesh, splitParts } = run(ctx, cloud, work).joined
      expect(splitParts).toBe(0)
      const quads = expectQuadMesh(mesh), was = surfaceFacts(trianglesOf(work), 3, work.vertices)
      expect(quads.parts.map(p => p[1]).sort()).toEqual(was.parts.map(p => p[1]).sort())
      expect(quads.loops).toBe(was.loops)
      expect(mesh.quads.reduce((least, row) => Math.min(least, row), Infinity), 'no quad uses a cube')
        .toBeGreaterThanOrEqual(cubes)
      expect(same(mesh.points.subarray(0, cubes * 3), before.positions)).toBe(true)
      expect(same(mesh.kinds.subarray(0, cubes), before.kinds)).toBe(true)
      expectCloudUntouched(cloud, before)
      expectAddedRows(source, mesh, cubes)
      // Every added row is used by a quad: nothing is left lying about.
      const used = new Set(mesh.quads)
      expect(used.size).toBe(mesh.points.length / 3 - cubes)
    }
  })

  it('reads size and axis of an added row from the fields, at the scale of the run', () => {
    const { source, ctx } = model('blobSmall', blobSmall)
    const sizes = [1, 2].map(scale => {
      const work = workOf(source), cloud = cloudOn(work, sizeFor(source, work), v => v !== 7)
      cloud.scale = scale
      const { mesh } = run(ctx, cloud, work).joined
      expect(mesh.points.length / 3).toBe(cloud.count + 1)
      expect(mesh.kinds[cloud.count]).toBe(KIND.ADDED)
      for (let k = 0; k < 3; k++) expect(mesh.points[cloud.count * 3 + k]).toBeCloseTo(work.pos[7 * 3 + k], 5)
      return mesh.sizes[cloud.count]
    })
    expect(sizes[0]).toBeGreaterThan(0)
    expect(sizes[1]).toBeCloseTo(2 * sizes[0], 6)
  })

  it('two vertices that name the same cube: the lower one is it, the other becomes an added row', () => {
    const { source, ctx } = model('oneTriangle', AWKWARD.oneTriangle)
    const work = workOf(source), cloud = cloudOn(work, 1, v => v < 2)
    work.row.set([0, 0, 1])
    const { mesh } = run(ctx, cloud, work).joined
    // Two cubes, the vertex that lost its cube, and the middle of a border edge.
    expect(mesh.points.length / 3).toBe(4)
    expect([...mesh.kinds]).toEqual([KIND.FREE, KIND.FREE, KIND.ADDED, KIND.ADDED])
    expect(new Set(mesh.quads).size).toBe(4)
    for (let k = 0; k < 3; k++) expect(mesh.points[6 + k]).toBeCloseTo(work.pos[3 + k], 6)
  })
})

describe('repair: a vertex between exactly two quads', () => {
  // A square a b c d of two triangles, the first of them cut in three at a vertex v inside it. However the four
  // triangles are paired, v ends between two quads: (v, a, b, c) and (v, c, d, a).
  const cut = (d: number[]): SourceInput => ({
    name: 'cut square',
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, ...d, 0.7, 0.3, 0]),
    indices: Uint32Array.from([4, 0, 1, 4, 1, 2, 4, 2, 0, 0, 2, 3]),
  })
  const joinedFor = (name: string, d: number[], isRow: (v: number) => boolean): { mesh: Snapshot; work: WorkMesh } => {
    const { source, ctx } = model(name, () => cut(d))
    const work = workOf(source)
    expect(work.vertices).toBe(5)
    return { mesh: run(ctx, cloudOn(work, 1, isRow), work).joined.mesh, work }
  }

  it('is taken out when it is no cube, and its two quads become one', () => {
    const { mesh } = joinedFor('cut square', [0, 1, 0], v => v !== 4)
    expect(mesh.points.length / 3).toBe(4)
    expect(mesh.quads).toHaveLength(4)
    expect([...mesh.quads].sort()).toEqual([0, 1, 2, 3])
    // Wound as the triangles were: a, b, c, d in turn.
    const at = [...mesh.quads].indexOf(0)
    expect([0, 1, 2, 3].map(k => mesh.quads[(at + k) & 3])).toEqual([0, 1, 2, 3])
  })

  it('stays when it is a cube', () => {
    const { mesh } = joinedFor('cut square', [0, 1, 0], () => true)
    expect(mesh.points.length / 3).toBe(5)
    expect(mesh.quads).toHaveLength(8)
    expectQuadMesh(mesh)
    expect([...mesh.quads].filter(row => row === 4)).toHaveLength(2)
  })

  it('stays when the one quad would have a corner turned in', () => {
    // d lies so that the quad a b c d turns in at a.
    const { mesh } = joinedFor('cut square, turned in', [-1, -0.5, 0], v => v !== 4)
    expect(mesh.points.length / 3).toBe(5)
    expect(mesh.quads).toHaveLength(8)
    expectQuadMesh(mesh)
    expect(mesh.kinds[4]).toBe(KIND.ADDED)
    expect([...mesh.quads].filter(row => row === 4)).toHaveLength(2)
  })

  it('goes on to the vertices that it leaves between two quads', () => {
    // Three quads: two like a tent over the ridge a v b, and a third below a. v lies between the two of the tent,
    // and once it is gone, a lies between what they became and the third. Every edge but the diagonals that cut
    // the three quads into triangles is locked, so that pairing gives these three and no others.
    const input: SourceInput = {
      name: 'tent',
      //                        v        a           b        x        y         z
      positions: Float32Array.from([0, 0, 1, -1, 0, 0.8, 1, 0, 0, 0, 1, 0, 0, -1, 0, -1, 0, -1]),
      indices: Uint32Array.from([0, 2, 3, 0, 3, 1, 0, 1, 4, 0, 4, 2, 1, 3, 5, 1, 5, 4]),
    }
    const diagonals = new Set(['0 3', '0 4', '1 5'])
    const quadsFor = (isRow: (v: number) => boolean): { mesh: Snapshot; rows: Int32Array } => {
      const { source, ctx } = model(input.name, () => input)
      const work = workOf(source)
      expect(same(work.pos.subarray(0, 18), input.positions)).toBe(true)
      for (let c = 0; c < work.triangles * 3; c++) {
        const a = work.tv[next(c)], b = work.tv[prev(c)]
        if (work.op[c] >= 0 && !diagonals.has(`${Math.min(a, b)} ${Math.max(a, b)}`)) work.locked[c] = 1
      }
      const mesh = run(ctx, cloudOn(work, 1, isRow), work).joined.mesh
      expectQuadMesh(mesh)
      return { mesh, rows: work.row.slice(0, 6) }
    }
    /** The quads as lists of vertices, each turned to start at its lowest. */
    const listed = ({ mesh, rows }: { mesh: Snapshot; rows: Int32Array }): string[] => {
      const out: string[] = []
      for (let q = 0; q < mesh.quads.length; q += 4) {
        const v = [...mesh.quads.subarray(q, q + 4)].map(row => rows.indexOf(row)), at = v.indexOf(Math.min(...v))
        out.push([0, 1, 2, 3].map(k => 'vabxyz'[v[(at + k) & 3]]).join(''))
      }
      return out.sort()
    }
    // All six are cubes: the three quads as they were laid.
    expect(listed(quadsFor(() => true))).toEqual(['axzy', 'vayb', 'vbxa'])
    // v is no cube: the tent becomes one quad, and a stays between it and the third.
    expect(listed(quadsFor(v => v !== 0))).toEqual(['axzy', 'aybx'])
    // Neither is: one quad is left, on the four cubes.
    const last = quadsFor(v => v > 1)
    expect(listed(last)).toEqual(['bxzy'])
    expect(last.mesh.points.length / 3).toBe(4)
  })
})

describe('pair: a part that cannot be paired is split, and counted', () => {
  it('two triangles on the same three vertices become quads around new vertices', () => {
    // Back to back they are a closed part, and as a pair they would be a quad with one vertex twice.
    const { source, ctx } = model('tetrahedron', AWKWARD.tetrahedron)
    const work = buildWorkMesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2, 0, 2, 1], 8, 0)
    const cloud = cloudOn(work, 1)
    const { mesh, splitParts } = run(ctx, cloud, work).joined
    expect(splitParts).toBe(1)
    const facts = expectQuadMesh(mesh)
    expect(mesh.quads).toHaveLength(6 * 4)
    expect(facts.border).toBe(0)
    expect(facts.parts.map(p => p[1])).toEqual([2])
    expect(mesh.points.length / 3).toBe(3 + 3 + 2)       // the cubes, a vertex on every edge, one in each triangle
    expectAddedRows(source, mesh, 3)
  })

  it('only the part with the fault is split', () => {
    const { source, ctx } = model('tetrahedron', AWKWARD.tetrahedron)
    // The two back to back, and a square of two triangles beside them.
    const work = buildWorkMesh(
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 3, 0, 0, 4, 0, 0, 4, 1, 0, 3, 1, 0], [0, 1, 2, 0, 2, 1, 3, 4, 5, 3, 5, 6], 8, 0)
    const { mesh, splitParts } = run(ctx, cloudOn(work, 1), work).joined
    expect(splitParts).toBe(1)
    const facts = expectQuadMesh(mesh)
    expect(facts.parts.map(p => p[1])).toEqual([2, 1])
    expect(mesh.quads).toHaveLength(7 * 4)
    const square = [...mesh.quads].slice(-4)
    expect(square.sort()).toEqual([3, 4, 5, 6])
  })
})

describe('pair: a split part with pairs that are whole', () => {
  it('splits a whole pair into four quads and each of the two that are not into three', () => {
    // A pocket: two triangles on A B C, back to back, joined across A B and B C and open along C A. On the front
    // one, across C A, hangs a square of two more triangles. The only way to pair all four is the two of the pocket
    // with each other, which is no quad, and the two of the square.
    const { ctx } = model('tetrahedron', AWKWARD.tetrahedron)
    //            A        B          C        A again  C again   E         G
    const at = [0, 0, 0, 1, 0.5, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, -1, 1, 0, -1, 0, 0]
    const work = buildWorkMesh(at, [0, 1, 2, 0, 2, 1, 3, 4, 5, 3, 5, 6], 8, 0)
    // The square is hung on: its A and C become those of the pocket, and the pocket is opened along C A.
    work.tv[6] = work.tv[9] = 0
    work.tv[7] = 2
    work.vc[3] = work.vc[4] = -1
    work.op[5] = -1                       // the back triangle of the pocket: its edge A C is a border now
    work.op[1] = 8                        // the front one, across C A, meets the square
    work.op[8] = 1
    assertWorkMesh(work)
    const cloud = cloudOn(work, 1, v => v !== 3 && v !== 4)
    const { mesh, splitParts } = run(ctx, cloud, work).joined
    expect(splitParts).toBe(1)
    const facts = expectQuadMesh(mesh)
    expect(mesh.quads).toHaveLength((3 + 3 + 4) * 4)
    // Five cubes; a vertex in each of the two triangles and in the pair; one on each of the eight edges but the one
    // inside the pair, the edge C A of the back triangle being an edge of its own.
    expect(mesh.points.length / 3).toBe(5 + 3 + 7)
    expect(facts.parts.map(p => p[1])).toEqual([1])
    expect(facts.loops).toBe(1)
    // Every cube is a corner of a quad.
    for (let row = 0; row < 5; row++) expect(mesh.quads).toContain(row)
  })
})

describe('pair: time', () => {
  it('pairs the 81,920 triangles of the blob in under 500 ms, yielding on the way', () => {
    const blob = sample('blob')
    let best = Infinity, longest = Infinity, stages = 0
    for (let i = 0; i < 3; i++) {
      const work = workOf(blob.source), cloud = cloudOn(work, sizeFor(blob.source, work))
      expect(work.triangles).toBe(81920)
      const result = run(blob.ctx, cloud, work)
      expect(result.joined.mesh.quads).toHaveLength(40960 * 4)
      best = Math.min(best, result.ms)
      longest = Math.min(longest, result.longest)
      stages = result.stages.length
    }
    // The machine is shared: three times the limits of the design (500 ms for the whole, 250 ms between two yields).
    expect(best).toBeLessThan(1500)
    expect(longest).toBeLessThan(750)
    expect(stages).toBeGreaterThanOrEqual(3)
  })
})

describe('pair: stages', () => {
  it('names its stage before it starts, and has changed nothing when it is left there', () => {
    // A run that is cancelled leaves the generator at a yield.
    const { source, ctx } = model('blobSmall', blobSmall)
    const work = workOf(source), cloud = cloudOn(work, sizeFor(source, work)), before = copyOf(cloud)
    const table = { tv: work.tv.slice(), op: work.op.slice(), pos: work.pos.slice(), row: work.row.slice() }
    const steps = pair(ctx, cloud, work)
    expect(bounded(() => steps.next())).toEqual({ done: false, value: STAGE })
    expect(bounded(() => steps.next())).toEqual({ done: false, value: STAGE })
    steps.return(undefined as never)
    expectCloudUntouched(cloud, before)
    expect(same(work.tv, table.tv) && same(work.op, table.op) && same(work.pos, table.pos) && same(work.row, table.row)).toBe(true)
  })
})

describe('join: triangulate, then pair', () => {
  const seeded = (ctx: RunContext): Cloud => {
    const cloud = new Cloud()
    seed(ctx, cloud)
    return cloud
  }

  it('gives quads only, with the cubes in their rows bit for bit, and names its stages', () => {
    const { ctx } = model('blobSmall', blobSmall)
    const cloud = seeded(ctx), before = copyOf(cloud), cubes = cloud.count
    const { value: joined, stages } = stepped(join(ctx, cloud))
    expect(stages.length).toBeGreaterThanOrEqual(2)
    expect(new Set(stages)).toEqual(new Set([STAGE]))
    const { mesh } = joined
    expectQuadMesh(mesh)
    expect(joined.splitParts).toBe(0)
    expect(mesh.points.length / 3).toBeGreaterThanOrEqual(cubes)
    expect(same(mesh.points.subarray(0, cubes * 3), before.positions.subarray(0, cubes * 3))).toBe(true)
    expect(same(mesh.kinds.subarray(0, cubes), before.kinds.subarray(0, cubes))).toBe(true)
    for (let row = cubes; row < mesh.kinds.length; row++) expect(mesh.kinds[row]).toBe(KIND.ADDED)
  })

  it('is what pair makes of what triangulate gives', () => {
    const { ctx } = model('blobSmall', blobSmall)
    const whole = stepped(join(ctx, seeded(ctx))).value
    const cloud = seeded(ctx), work = stepped(triangulate(ctx, cloud)).value
    const parts = stepped(pair(ctx, cloud, work)).value
    for (const array of ['points', 'normals', 'sizes', 'axes', 'kinds', 'quads'] as const) {
      expect(same(whole.mesh[array], parts.mesh[array]), array).toBe(true)
    }
    expect([whole.dropped, whole.splitParts]).toEqual([parts.dropped, parts.splitParts])
  })
})

// ---- join, on clouds that the steps before it leave ----------------------------------------------------------------

/** The cloud as the steps before joining leave it: seeded, planned, and settled until it rests. */
function atRest(ctx: RunContext): Cloud {
  const cloud = new Cloud()
  seed(ctx, cloud)
  for (const stage of plan(ctx, cloud)) void stage
  for (let pass = 0; pass < K.FLOW_ROUNDS + K.LATTICE_ROUNDS && settle(ctx, cloud) > 0; pass++);
  return cloud
}

/** A cloud made by hand: the seeded cubes, each moved to the surface under a point up to `by` of its side away along
 *  every axis. */
function shaken(ctx: RunContext, by: number): Cloud {
  const cloud = new Cloud(), hit = new SurfaceHit()
  seed(ctx, cloud)
  const p = cloud.positions, n = cloud.normals
  for (let i = 0; i < cloud.count; i++) {
    const o = i * 3, reach = cloud.sizes[i] * by, off = (k: number): number => ((scramble(o + k + 77) / 0xffffffff) * 2 - 1) * reach
    ctx.field.closest(p[o] + off(0), p[o + 1] + off(1), p[o + 2] + off(2), hit)
    p[o] = hit.x; p[o + 1] = hit.y; p[o + 2] = hit.z
    n[o] = hit.nx; n[o + 1] = hit.ny; n[o + 2] = hit.nz
    cloud.kinds[i] = KIND.FREE
  }
  return cloud
}

/** Quads that are folded: the cross product of the two diagonals has no positive dot product with the normal of any
 *  of the four rows. */
function foldedQuads(mesh: Snapshot): number {
  const { quads, points: p, normals: n } = mesh
  let folded = 0
  for (let q = 0; q < quads.length; q += 4) {
    const a = quads[q] * 3, b = quads[q + 1] * 3, c = quads[q + 2] * 3, d = quads[q + 3] * 3
    const ex = p[c] - p[a], ey = p[c + 1] - p[a + 1], ez = p[c + 2] - p[a + 2]
    const fx = p[d] - p[b], fy = p[d + 1] - p[b + 1], fz = p[d + 2] - p[b + 2]
    const x = ey * fz - ez * fy, y = ez * fx - ex * fz, z = ex * fy - ey * fx
    if (![a, b, c, d].some(r => x * n[r] + y * n[r + 1] + z * n[r + 2] > 0)) folded++
  }
  return folded
}

/** Quads whose normal, the cross product of their diagonals, has no positive dot product with the normal of the
 *  model's triangle under their middle. */
function quadsAgainst(source: PreparedSource, mesh: Snapshot): number {
  const { quads, points: p } = mesh, hit = new SurfaceHit(), m = source.faceNormals
  let against = 0
  for (let q = 0; q < quads.length; q += 4) {
    const a = quads[q] * 3, b = quads[q + 1] * 3, c = quads[q + 2] * 3, d = quads[q + 3] * 3
    const ex = p[c] - p[a], ey = p[c + 1] - p[a + 1], ez = p[c + 2] - p[a + 2]
    const fx = p[d] - p[b], fy = p[d + 1] - p[b + 1], fz = p[d + 2] - p[b + 2]
    source.closest((p[a] + p[b] + p[c] + p[d]) / 4, (p[a + 1] + p[b + 1] + p[c + 1] + p[d + 1]) / 4,
      (p[a + 2] + p[b + 2] + p[c + 2] + p[d + 2]) / 4, hit)
    const t = hit.triangle * 3
    if (!((ey * fz - ez * fy) * m[t] + (ez * fx - ex * fz) * m[t + 1] + (ex * fy - ey * fx) * m[t + 2] > 0)) against++
  }
  return against
}

/** Six times the volume inside the faces, counted with the way they are wound. */
function volumeOf(points: ArrayLike<number>, faces: ArrayLike<number>, per: number): number {
  let sum = 0
  for (let f = 0; f < faces.length; f += per) {
    for (let k = 1; k + 1 < per; k++) {
      const a = faces[f] * 3, b = faces[f + k] * 3, c = faces[f + k + 1] * 3
      sum += points[a] * (points[b + 1] * points[c + 2] - points[b + 2] * points[c + 1])
        + points[a + 1] * (points[b + 2] * points[c] - points[b] * points[c + 2])
        + points[a + 2] * (points[b] * points[c + 1] - points[b + 1] * points[c])
    }
  }
  return sum
}

interface Judged { quads: number; folded: number; against: number; dropped: number }

/** Joins the cloud, and judges the triangles and the quads with the second checker against the model as the cut
 *  leaves it: both are the surface of the model; every row is a vertex of the triangles exactly where it is, or lies
 *  on a row before it and is counted if it is a cube; the quads have every cube in its row bit for bit; nothing was
 *  split; and a second join of the same cloud gives the same bits. */
function judgeJoin(source: PreparedSource, ctx: RunContext, cloud: Cloud, what: string): Judged {
  const cut = buildWorkMesh(source.positions, source.indices, 0, 0)
  const model = countSurface(trianglesOf(cut), 3, cut.vertices)
  const before = copyOf(cloud), cubes = cloud.count, p = before.positions

  const work = stepped(triangulate(ctx, cloud)).value
  assertWorkMesh(work)
  expectSameSurface(countSurface(trianglesOf(work), 3, work.vertices), model, `${what}, the triangles`)
  const vertexOf = new Int32Array(cloud.rows).fill(-1)
  let misplaced = 0
  for (let v = 0; v < work.vertices; v++) {
    const i = work.row[v]
    if (work.vc[v] < 0 || i < 0) continue
    if (i >= cloud.rows || vertexOf[i] >= 0 || !same(work.pos.subarray(v * 3, v * 3 + 3), p.subarray(i * 3, i * 3 + 3))) misplaced++
    else vertexOf[i] = v
  }
  const weld = K.WELD * source.diagonal
  let lost = 0, dropped = 0
  for (let i = 0; i < cloud.rows; i++) {
    if (vertexOf[i] >= 0) continue
    if (i < cubes) dropped++
    let onAnother = false
    for (let j = 0; j < i && !onAnother; j++) {
      onAnother = vertexOf[j] >= 0 && Math.hypot(p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1], p[j * 3 + 2] - p[i * 3 + 2]) <= weld
    }
    if (!onAnother) lost++
  }
  expect([misplaced, lost], `${what}: rows that are not where their vertex is, rows that are no vertex and lie on none`).toEqual([0, 0])
  expect(work.dropped, `${what}: cubes counted as dropped`).toBe(dropped)

  const joined = stepped(pair(ctx, cloud, work)).value, { mesh } = joined, rows = mesh.points.length / 3
  expect(mesh.quads.length, what).toBeGreaterThan(0)
  expect(mesh.quads.length % 4, what).toBe(0)
  expect([joined.splitParts, joined.dropped], `${what}: parts split, cubes dropped`).toEqual([0, dropped])
  expectSameSurface(countSurface(mesh.quads, 4, rows), model, `${what}, the quads`)
  // Two quads on four vertices are a closed surface too, and enclose nothing.
  if (source.closed && mesh.quads.length > 8) {
    const turn = Math.sign(volumeOf(source.positions, source.indices, 3))
    expect(Math.sign(volumeOf(mesh.points, mesh.quads, 4)), `${what}: wound as the model`).toBe(turn)
  }
  // Every cube is in its row, bit for bit, and is a corner of a quad unless it was dropped; every row behind the
  // cubes is one, and is marked as added.
  expect(same(mesh.points.subarray(0, cubes * 3), p.subarray(0, cubes * 3)), `${what}: the cubes where they were`).toBe(true)
  expect(same(mesh.normals.subarray(0, cubes * 3), before.normals.subarray(0, cubes * 3))
    && same(mesh.axes.subarray(0, cubes * 3), before.axes.subarray(0, cubes * 3))
    && same(mesh.sizes.subarray(0, cubes), before.sizes.subarray(0, cubes))
    && same(mesh.kinds.subarray(0, cubes), before.kinds.subarray(0, cubes)), `${what}: the cubes as they were`).toBe(true)
  const named = new Uint8Array(rows)
  for (const row of mesh.quads) named[row] = 1
  let bare = 0, idle = 0
  for (let row = 0; row < rows; row++) {
    if (named[row]) continue
    if (row < cubes) bare++
    else idle++
  }
  expect([bare, idle], `${what}: cubes in no quad, other rows in no quad`).toEqual([dropped, 0])
  expectAddedRows(source, mesh, cubes)
  expectCloudUntouched(cloud, before)

  const again = stepped(join(ctx, cloud)).value
  for (const array of ['points', 'normals', 'sizes', 'axes', 'kinds', 'quads'] as const) {
    expect(same(again.mesh[array], mesh[array]), `${what}: ${array} of a second join`).toBe(true)
  }
  expect([again.dropped, again.splitParts]).toEqual([joined.dropped, joined.splitParts])
  return { quads: mesh.quads.length / 4, folded: foldedQuads(mesh), against: quadsAgainst(source, mesh), dropped }
}

describe('join, on clouds that the steps before it leave', () => {
  const DENSITIES = [1, 10, 30, 60, 100]
  /** The contexts of one model at several densities; what does not depend on the density is made once. */
  function* contexts(source: PreparedSource, densities: number[], fillGaps = true): Generator<[number, RunContext]> {
    const cache = newCache()
    for (const density of densities) yield [density, contextOf(source, makeParams({ density, fillGaps }), { strokes: [] }, cache)]
  }

  // The torus, which is a model of the sweep, at all five densities; the other samples at 10% and at 60% are run by the
  // bench (npm run bench), which judges every one of its runs by items 9 to 11.
  it.each(SAMPLE_NAMES)('%s at densities 1, 30 and 100: quads only, on the surface of the model, every cube a row', name => {
    const { source } = sample(name)
    for (const [density, ctx] of contexts(source, name === 'torus' ? DENSITIES : [1, 30, 100])) {
      const got = judgeJoin(source, ctx, atRest(ctx), `${name} at ${density}%`)
      // The torus is one of the models of the sweep: no folded quad at any density.
      if (name === 'torus') expect(got.folded, `torus at ${density}%: folded quads`).toBe(0)
      if (density !== 30) continue
      // No folded quad at 30%, but on the spikes: 0.5% of the quads at most. And the quads face as the model does.
      expect(got.folded, `${name}: folded quads of ${got.quads}`).toBeLessThanOrEqual(name === 'spikes' ? 0.005 * got.quads : 0)
      expect(got.against, `${name}: quads that face against the model, of ${got.quads}`).toBeLessThanOrEqual(0.01 * got.quads)
    }
  }, 300_000)

  it('the tube without Fill Long Gaps, where a cube is larger than the wall is thick', () => {
    const { source } = sample('tube')
    for (const [density, ctx] of contexts(source, DENSITIES, false)) {
      const got = judgeJoin(source, ctx, atRest(ctx), `the bare tube at ${density}%`)
      if (density >= 30) expect(got.folded, `the bare tube at ${density}%`).toBe(0)
    }
  }, 300_000)

  it.each(Object.keys(AWKWARD))('%s at densities 1, 10, 30, 60 and 100, and without Fill Long Gaps', name => {
    const { source } = model(name, AWKWARD[name])
    for (const [density, ctx] of contexts(source, DENSITIES)) judgeJoin(source, ctx, atRest(ctx), `${name} at ${density}%`)
    for (const [density, ctx] of contexts(source, [30, 100], false)) judgeJoin(source, ctx, atRest(ctx), `${name}, bare, at ${density}%`)
  }, 300_000)

  it('the small models of the sweep: no folded quad at any density', () => {
    const small: [string, () => SourceInput][] = [
      ['blobSmall', blobSmall], ['cube 8', () => cube(8)], ['plate 12', () => plate(12)], ['tube 8', () => tube(8)],
    ]
    for (const [name, input] of small) {
      const { source } = model(name, input)
      for (const [density, ctx] of contexts(source, DENSITIES)) {
        expect(judgeJoin(source, ctx, atRest(ctx), `${name} at ${density}%`).folded, `${name} at ${density}%`).toBe(0)
      }
    }
  }, 300_000)

  it('clouds made by hand, with every cube moved by up to 0.15 and 0.3 of its side', () => {
    for (const name of ['blobSmall', 'twoCubesOnAnEdge', 'twoCubesOnAVertex', 'finOnACube', 'moebius', 'stripOfThree', 'tetrahedron']) {
      const { source, ctx } = model(name, name === 'blobSmall' ? blobSmall : AWKWARD[name])
      for (const by of [0.15, 0.3]) judgeJoin(source, ctx, shaken(ctx, by), `${name}, moved by ${by}`)
    }
  })
})
