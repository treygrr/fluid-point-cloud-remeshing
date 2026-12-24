// What must hold for a sweep over densities: the items of docs/DESIGN.md, section 5, that can be judged from what its
// runs gave out. Used by scripts/bench.ts and by the design tests, and meant for the app as well, so: no Node and no
// DOM in here.
//
// The mesh of a result is judged by surfaceFacts(), which is given faces as numbers and knows nothing of the engine:
// it is run on the triangles of the model and on the quads of the result, and the two are compared.
import { PointGrid } from './remesh/grid'
import { SurfaceHit, type PreparedSource } from './source'
import type { Guides, Params, RunEvent, Session, Snapshot, SourceInfo, Stats } from './types'

// ---- The surface that a list of faces is -----------------------------------------------------------------------

/** What a list of faces is as a surface. Two faces are joined across an edge when they are the only two at it and
 *  run along it in opposite directions; everywhere else the surface has a border. A fan is the faces around a vertex
 *  as far as they are joined there, so a vertex where two sheets only touch has two fans. Parts, border loops and
 *  Euler numbers are those of the surface cut apart in this way: for a mesh that is a surface already, its own. */
export interface SurfaceFacts {
  faces: number                 // the faces that count: those without a repeated corner
  repeated: number              // faces with a corner twice; they are left out of everything below
  edges: { one: number; two: number; more: number }   // the edges, by the number of faces at them
  directedTwice: number         // sides of faces that run along an edge the way another side already does
  vertices: number              // vertices that a face uses
  manyFans: number              // of them, those with more than one fan
  parts: number
  borderLoops: number
  euler: number[]               // the Euler number of every part, rising
}

/** A set of numbers in groups that can be merged. */
function groups(size: number): { find(i: number): number; join(a: number, b: number): void } {
  const parent = new Int32Array(size)
  for (let i = 0; i < size; i++) parent[i] = i
  const find = (i: number): number => {
    let root = i
    while (parent[root] !== root) root = parent[root]
    while (parent[i] !== root) { const up = parent[i]; parent[i] = root; i = up }
    return root
  }
  return {
    find,
    join(a, b) {
      const ra = find(a), rb = find(b)
      if (ra !== rb) parent[ra > rb ? ra : rb] = ra > rb ? rb : ra
    },
  }
}

/** The facts of the faces `faces`, each of `cornersPerFace` vertex ids below `vertices`. */
export function surfaceFacts(faces: ArrayLike<number>, cornersPerFace: number, vertices: number): SurfaceFacts {
  const k = cornersPerFace, total = Math.floor(faces.length / k), sides = total * k
  // Side s = f * k + i runs from the corner i of face f to its next corner, and is also the name of that corner.
  const after = (s: number): number => (s % k === k - 1 ? s - k + 1 : s + 1)

  const sound = new Uint8Array(total)
  let repeated = 0
  for (let f = 0; f < total; f++) {
    let twice = false
    for (let i = 0; i < k && !twice; i++) {
      for (let j = i + 1; j < k && !twice; j++) twice = faces[f * k + i] === faces[f * k + j]
    }
    if (twice) repeated++
    else sound[f] = 1
  }
  const counted = total - repeated

  // The sides of one edge follow each other when they are sorted by the two vertices of the edge.
  const key = new Float64Array(sides), order = new Uint32Array(counted * k)
  for (let s = 0, n = 0; s < sides; s++) {
    if (!sound[(s / k) | 0]) continue
    const a = faces[s], b = faces[after(s)]
    key[s] = a < b ? a * vertices + b : b * vertices + a
    order[n++] = s
  }
  order.sort((a, b) => key[a] - key[b] || a - b)

  const twin = new Int32Array(sides).fill(-1)
  const edges = { one: 0, two: 0, more: 0 }
  let directedTwice = 0
  for (let i = 0; i < order.length;) {
    let end = i + 1
    while (end < order.length && key[order[end]] === key[order[i]]) end++
    let up = 0
    for (let j = i; j < end; j++) if (faces[order[j]] < faces[after(order[j])]) up++
    const down = end - i - up
    directedTwice += Math.max(0, up - 1) + Math.max(0, down - 1)
    if (end - i === 1) edges.one++
    else if (end - i === 2) edges.two++
    else edges.more++
    if (up === 1 && down === 1) { twin[order[i]] = order[i + 1]; twin[order[i + 1]] = order[i] }
    i = end
  }

  // Faces joined across an edge are of one part; their corners at either end of it are of one fan.
  const part = groups(total), fan = groups(sides)
  for (let s = 0; s < sides; s++) {
    const t = twin[s]
    if (t < s) continue
    part.join((s / k) | 0, (t / k) | 0)
    fan.join(s, after(t))
    fan.join(after(s), t)
  }

  const fansAt = new Uint32Array(vertices), corners = new Int32Array(total), open = new Int32Array(total)
  for (let s = 0; s < sides; s++) {
    const f = (s / k) | 0
    if (!sound[f]) continue
    const of = part.find(f)
    if (fan.find(s) === s) { fansAt[faces[s]]++; corners[of]++ }
    if (twin[s] < 0 || twin[s] > s) open[of]++
  }
  let used = 0, manyFans = 0
  for (let v = 0; v < vertices; v++) {
    if (fansAt[v] > 0) used++
    if (fansAt[v] > 1) manyFans++
  }
  const size = new Int32Array(total)
  for (let f = 0; f < total; f++) if (sound[f]) size[part.find(f)]++
  const euler: number[] = []
  for (let f = 0; f < total; f++) if (size[f] > 0) euler.push(corners[f] - open[f] + size[f])
  euler.sort((a, b) => a - b)

  // A border loop: from a side without a twin to the one that leaves the fan in which it ends, until it comes back.
  const leaves = new Int32Array(sides).fill(-1)
  for (let s = 0; s < sides; s++) if (sound[(s / k) | 0] && twin[s] < 0) leaves[fan.find(s)] = s
  const seen = new Uint8Array(sides)
  let borderLoops = 0
  for (let s = 0; s < sides; s++) {
    if (!sound[(s / k) | 0] || twin[s] >= 0 || seen[s]) continue
    borderLoops++
    for (let at = s; at >= 0 && !seen[at]; at = leaves[fan.find(after(at))]) seen[at] = 1
  }

  return { faces: counted, repeated, edges, directedTwice, vertices: used, manyFans, parts: euler.length, borderLoops, euler }
}

/** The volume that the faces enclose, counted positive where they are seen counter-clockwise from outside. It means
 *  something for a closed surface only. A face of four corners that do not lie in one plane is taken as the mean of
 *  the two ways to cut it into triangles. */
export function signedVolume(points: ArrayLike<number>, faces: ArrayLike<number>, cornersPerFace: number): number {
  if (points.length < 3) return 0
  // From the first point, so that a model far from the origin loses nothing.
  const ox = points[0], oy = points[1], oz = points[2]
  const cone = (a: number, b: number, c: number): number => {
    const ax = points[a * 3] - ox, ay = points[a * 3 + 1] - oy, az = points[a * 3 + 2] - oz
    const bx = points[b * 3] - ox, by = points[b * 3 + 1] - oy, bz = points[b * 3 + 2] - oz
    const cx = points[c * 3] - ox, cy = points[c * 3 + 1] - oy, cz = points[c * 3 + 2] - oz
    return ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
  }
  let sum = 0
  for (let f = 0; f + cornersPerFace <= faces.length; f += cornersPerFace) {
    for (let i = 1; i + 1 < cornersPerFace; i++) sum += cone(faces[f], faces[f + i], faces[f + i + 1])
    if (cornersPerFace === 4) {
      sum += cone(faces[f], faces[f + 1], faces[f + 3]) + cone(faces[f + 1], faces[f + 2], faces[f + 3])
    }
  }
  return sum / (cornersPerFace === 4 ? 12 : 6)
}

/** What a sweep keeps of the model, to compare its results with. */
export interface ModelFacts {
  surface: SurfaceFacts         // of its triangles
  volume: number                // signed; it means something where the model has no border
}

export function modelFacts(source: PreparedSource): ModelFacts {
  return {
    surface: surfaceFacts(source.indices, 3, source.vertexCount),
    volume: signedVolume(source.positions, source.indices, 3),
  }
}

/** How the quads of a mesh face the model. `against` counts the quads whose face, the side that the cross product of
 *  their diagonals points to, has no positive dot product with the normal of the model's triangle nearest to their
 *  middle. `least` is the least of those dot products, of unit vectors: 1 flat on the model, 0 at a right angle to it
 *  (a quad that lies across an edge next to a corner can be), -1 turned over. */
export function facing(mesh: Pick<Snapshot, 'points' | 'quads'>, source: PreparedSource): { against: number; least: number } {
  const p = mesh.points, q = mesh.quads, normals = source.faceNormals, hit = new SurfaceHit()
  let against = 0, least = 1
  for (let f = 0; f + 4 <= q.length; f += 4) {
    const a = q[f] * 3, b = q[f + 1] * 3, c = q[f + 2] * 3, d = q[f + 3] * 3
    const ex = p[c] - p[a], ey = p[c + 1] - p[a + 1], ez = p[c + 2] - p[a + 2]
    const fx = p[d] - p[b], fy = p[d + 1] - p[b + 1], fz = p[d + 2] - p[b + 2]
    const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx, length = Math.sqrt(nx * nx + ny * ny + nz * nz)
    source.closest((p[a] + p[b] + p[c] + p[d]) / 4, (p[a + 1] + p[b + 1] + p[c + 1] + p[d + 1]) / 4,
      (p[a + 2] + p[b + 2] + p[c + 2] + p[d + 2]) / 4, hit)
    const t = hit.triangle * 3
    const dot = length > 0 ? (nx * normals[t] + ny * normals[t + 1] + nz * normals[t + 2]) / length : 0
    if (!(dot > 0)) against++
    if (!(dot >= least)) least = dot
  }
  return { against, least }
}

/** The share of the free cubes of a snapshot that have a row within `tolerance` sides of each of the four places
 *  next to them in a square lattice: one side away along their axis, against it, and to either side. Only rows on
 *  their side of the model count (normals with a dot product above 0.3). The side is the mean of the two rows'.
 *  1 where there is no free cube. */
export function latticeShare(mesh: Snapshot, tolerance: number): number {
  const { points: p, normals: n, axes, sizes, kinds } = mesh, rows = sizes.length
  let sum = 0, largest = 0
  for (let i = 0; i < rows; i++) {
    sum += sizes[i]
    if (sizes[i] > largest) largest = sizes[i]
  }
  if (!(sum > 0)) return 1
  const grid = new PointGrid()
  grid.build(p, rows, (1 + tolerance) * (sum / rows))

  let free = 0, full = 0
  for (let i = 0; i < rows; i++) {
    if (kinds[i] !== 0) continue
    free++
    const o = i * 3, nx = n[o], ny = n[o + 1], nz = n[o + 2], ux = axes[o], uy = axes[o + 1], uz = axes[o + 2]
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    let found = 0
    grid.around(p[o], p[o + 1], p[o + 2], (1 + tolerance) * (sizes[i] + largest) / 2, j => {
      if (j === i) return
      const t = j * 3
      if (nx * n[t] + ny * n[t + 1] + nz * n[t + 2] <= 0.3) return
      const side = (sizes[i] + sizes[j]) / 2, reach = tolerance * side
      const dx = p[t] - p[o], dy = p[t + 1] - p[o + 1], dz = p[t + 2] - p[o + 2]
      for (let d = 0; d < 4; d++) {
        const s = d & 1 ? -side : side, ex = d < 2 ? ux : vx, ey = d < 2 ? uy : vy, ez = d < 2 ? uz : vz
        const x = dx - s * ex, y = dy - s * ey, z = dz - s * ez
        if (x * x + y * y + z * z < reach * reach) found |= 1 << d
      }
      return found === 15
    })
    if (found === 15) full++
  }
  return free ? full / free : 1
}

/** A fingerprint of a snapshot: equal for two snapshots only if they are equal bit for bit (FNV-1a, 32 bits). */
export function digest(mesh: Snapshot): string {
  let h = 0x811c9dc5
  for (const array of [mesh.points, mesh.normals, mesh.sizes, mesh.axes, mesh.kinds, mesh.quads]) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193)
    h = Math.imul(h ^ (array.length & 0xff), 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

// ---- A sweep and what must hold for it -------------------------------------------------------------------------

/** What a sweep keeps of the mesh of a final snapshot. */
export interface MeshFacts {
  corners: number               // the length of `quads`: four per quad
  surface: SurfaceFacts         // of the quads
  volume: number                // signed
  /** From facing(); null when no model was given to compare with. */
  facing: { against: number; least: number } | null
}

export interface SweepRun {
  params: Params
  stats: Stats
  /** The snapshot events of the run, in the order they came, each with its number of rows and of quads. */
  events: { pass: number; final: boolean; rows: number; quads: number }[]
  /** From digest(), of the final snapshot. */
  digest: string
  /** The same of a second run with these settings on the same session; without it #6 says nothing about this run. */
  repeatDigest?: string
  /** The furthest that a row of any snapshot lay off the model, percent of D. */
  distMax: number
  /** Cubes that are not, bit for bit, where they were in snapshot 0. */
  moved: number
  /** Of the last snapshot; null when it has no quads. */
  mesh: MeshFacts | null
  /** From latticeShare() of the last snapshot, within LATTICE.within of a side; null when it has no quads. */
  lattice: number | null
}

/** A whole run on a session that had not run before, timed as the page waits for it. */
export interface SpeedRun {
  density: number
  stats: Stats
  /** The longest that the caller waited for the next event, in ms, and the event it had been given before that. */
  stretch: number
  stretchAfter: string
  /** The longest that a request for paint waited for its answer, had it been sent just after an event: the wait
   *  for the next event and the time the answer took, in ms. null when no paint was asked for. */
  paintWait: number | null
}

export interface Sweep {
  source: Pick<SourceInfo, 'name' | 'triangles' | 'vertices' | 'prepareMs'>
  /** Runs that differ in their density only, in any order. */
  runs: SweepRun[]
  /** Runs that threw instead of ending with a result; leave it out when that was not recorded, and #1 is skipped. */
  broken?: { density: number; message: string }[]
  /** From modelFacts(); without it #10 is skipped. */
  model?: ModelFacts
  /** From timeRun(), each on a session of its own; without them #8 judges the preparing alone and #20 is skipped. */
  speed?: SpeedRun[]
}

export interface InvariantResult {
  // The number in section 5. 3 and 7 cannot be judged from a sweep, and 15 to 19 need strokes.
  id: '1' | '2' | '4' | '5' | '6' | '8' | '9' | '10' | '11' | '12' | '13' | '14' | '20'
  title: string
  status: 'pass' | 'fail' | 'skipped'       // skipped: it says nothing about this sweep
  detail: string                            // what failed and where, or why it was skipped
}

export const ON_SURFACE = 0.001             // percent of D
/** #8 and #20: the model that speed is judged on, and the limits in ms: to prepare it, for a whole run at a density,
 *  for the wait between two events of the run at 100%, and for the answer to a request for paint during that run. */
export const SPEED = {
  name: 'blob', triangles: 80000, prepareMs: 1500, runMs: { 30: 6000, 100: 30000 } as Record<number, number>,
  stretchAt: 100, stretchMs: 250, paintMs: 250,
} as const
/** #10: the share of the quads that must face as the model does under their middle. */
export const FACING = 0.99
/** #11: the model on which folded quads are allowed, and the share of its quads that may be. */
export const FOLDED = { name: 'spikes', share: 0.005 } as const
/** #14: from this density on every cube stays on its vertex, and so many of the vertices may be added ones. */
export const ON_VERTICES = { density: 100, added: 0.01 } as const

/** #12: what the mesh of a sample must be at the least, at QUALITY_AT percent: the share of inner vertices with four
 *  edges, the mean least sine of a quad's corners, the share of weak quads, the share of vertices that are no cubes.
 *  A sample is known by its name and its number of triangles: the limits are those of its default size. */
export interface QualityLimits { triangles: number; regular: number; sineMean: number; weak: number; added: number }
export const QUALITY_AT = 30
export const QUALITY: Record<string, QualityLimits> = {
  blob: { triangles: 81920, regular: 0.88, sineMean: 0.92, weak: 0.04, added: 0.015 },
  cube: { triangles: 19200, regular: 0.97, sineMean: 0.99, weak: 0.01, added: 0.025 },
  capsule: { triangles: 39000, regular: 0.91, sineMean: 0.95, weak: 0.03, added: 0.015 },
  torus: { triangles: 20480, regular: 0.84, sineMean: 0.89, weak: 0.06, added: 0.025 },
  cubeTurned: { triangles: 19200, regular: 0.93, sineMean: 0.97, weak: 0.02, added: 0.025 },
  // Its rows must fit between the two rims, a whole row more or less: 2.96% of the vertices are added ones.
  cylinder: { triangles: 19008, regular: 0.88, sineMean: 0.93, weak: 0.04, added: 0.035 },
  plate: { triangles: 14880, regular: 0.88, sineMean: 0.93, weak: 0.04, added: 0.025 },
  tube: { triangles: 19456, regular: 0.85, sineMean: 0.90, weak: 0.05, added: 0.025 },
  spikes: { triangles: 39200, regular: 0.60, sineMean: 0.75, weak: 0.20, added: 0.05 },
  blobSmall: { triangles: 5120, regular: 0.75, sineMean: 0.86, weak: 0.09, added: 0.015 },
}
/** #12: the tube with nothing filled into its gaps is judged by its added vertices alone. Its rows must fit between
 *  the borders of the gaps: 4.30% of the vertices are added ones. */
export const QUALITY_BARE: QualityLimits = { triangles: 19456, regular: 0, sineMean: 0, weak: 1, added: 0.05 }
/** #12: the least share of inner vertices with four edges on the blob at two other densities. */
export const QUALITY_BLOB: Record<number, number> = { 10: 0.82, 60: 0.90 }

/** #13: the most rounds a run may take; and per sample the least share of the free cubes at QUALITY_AT percent that
 *  have their four neighbours within LATTICE.within of a side of where a square lattice puts them. */
export const REST_PASSES = 64
export const LATTICE = { within: 0.35, least: { blob: 0.85, cube: 0.98, torus: 0.78 } as Record<string, number> } as const

type Named = Pick<SourceInfo, 'name' | 'triangles'>
/** The name a model has among the samples at their default sizes, or none. */
function sampleName(source: Named): string | null {
  const name = source.name === 'blob' && source.triangles === QUALITY.blobSmall.triangles ? 'blobSmall' : source.name
  return QUALITY[name]?.triangles === source.triangles ? name : null
}

/** The limits of #12 for a run of a sample, or null where the design sets none. */
export function qualityLimits(source: Named, params: Params): QualityLimits | null {
  const name = sampleName(source)
  if (!name || params.density !== QUALITY_AT) return null
  if (!params.fillGaps && name === 'tube') return QUALITY_BARE
  return QUALITY[name]
}

/** The least share of inner vertices with four edges that #12 asks of a run, or 0 where it asks none. */
function regularLimit(source: Named, params: Params): number {
  const blob = sampleName(source) === 'blob' ? QUALITY_BLOB[params.density] : undefined
  return blob ?? qualityLimits(source, params)?.regular ?? 0
}

/** What is wrong with the mesh of a run as a mesh of its sample (#12); nothing if it is good enough, or if the
 *  design sets no limits for it. */
export function qualityFaults(source: Named, run: SweepRun): string[] {
  const { stats, params } = run, faults: string[] = [], percent = (x: number): string => `${(x * 100).toFixed(1)}%`
  const limits = qualityLimits(source, params), regular = regularLimit(source, params)
  if (!(stats.regular >= regular)) {
    faults.push(`${percent(stats.regular)} of the inner vertices have four edges (at least ${percent(regular)})`)
  }
  if (!limits) return faults
  const added = stats.vertices ? stats.added / stats.vertices : 0
  if (!(stats.sineMean >= limits.sineMean)) faults.push(`the mean least sine is ${stats.sineMean.toFixed(3)} (at least ${limits.sineMean})`)
  if (!(stats.weak <= limits.weak)) faults.push(`${percent(stats.weak)} of the quads are weak (at most ${percent(limits.weak)})`)
  if (!(added <= limits.added)) faults.push(`${percent(added)} of the vertices are added ones (at most ${percent(limits.added)})`)
  return faults
}

/** The least share of the free cubes in a square lattice that #13 asks of a run, or 0 where it asks none. */
export function latticeLimit(source: Named, params: Params): number {
  const name = sampleName(source)
  return name && params.density === QUALITY_AT && params.fillGaps ? LATTICE.least[name] ?? 0 : 0
}

/** The points a run must have: `density` percent of the candidates, at least one, at most all (#4). */
export function expectedPoints(candidates: number, density: number): number {
  return Math.min(candidates, Math.max(1, Math.round((candidates * density) / 100)))
}

/** How many of the first `count` numbers of the two arrays differ in a bit. */
function differingBits(a: Float32Array, b: Float32Array, count: number): number {
  if (a.length < count || b.length < count) return count
  const x = new Uint32Array(a.buffer, a.byteOffset, count), y = new Uint32Array(b.buffer, b.byteOffset, count)
  let differ = 0
  for (let i = 0; i < count; i++) if (x[i] !== y[i]) differ++
  return differ
}

/** Follows a run to its end and gives what the sweep keeps of it. With the model, the quads are also compared with
 *  the way the model faces. Throws if the run does, or if it ends without a snapshot. */
export async function recordRun(
  params: Params, events: AsyncIterable<RunEvent>, source?: PreparedSource,
): Promise<SweepRun> {
  const seen: SweepRun['events'] = []
  let first: Snapshot | null = null, last: { mesh: Snapshot; stats: Stats } | null = null, distMax = 0
  for await (const event of events) {
    if (event.kind !== 'snapshot') continue
    seen.push({ pass: event.pass, final: event.final, rows: event.mesh.points.length / 3, quads: event.mesh.quads.length / 4 })
    distMax = Math.max(distMax, event.stats.distMax)
    first ??= event.mesh
    last = event
  }
  if (!last || !first) throw new Error('The run ended without a snapshot.')
  const { mesh, stats } = last, cubes = Math.min(first.points.length, mesh.points.length) / 3
  let moved = 0
  for (let i = 0; i < cubes; i++) {
    if (differingBits(first.points.subarray(i * 3, i * 3 + 3), mesh.points.subarray(i * 3, i * 3 + 3), 3)) moved++
  }
  return {
    params, stats, events: seen, digest: digest(mesh), distMax, moved,
    mesh: mesh.quads.length === 0 ? null : {
      corners: mesh.quads.length,
      surface: surfaceFacts(mesh.quads, 4, mesh.points.length / 3),
      volume: signedVolume(mesh.points, mesh.quads, 4),
      facing: source ? facing(mesh, source) : null,
    },
    lattice: mesh.quads.length === 0 ? null : latticeShare(mesh, LATTICE.within),
  }
}

/** A whole run, timed as its caller waits: the longest wait for an event, counted from when the event before was
 *  handed over. With `paint`, a request for the paint of those strokes is answered after every event, as the worker
 *  answers one in the middle of a run, each time with one point more on the last stroke, as while a stroke is drawn.
 *  Throws if the run does, or if it ends without a snapshot. */
export async function timeRun(session: Session, params: Params, guides: Guides, paint?: Guides): Promise<SpeedRun> {
  let stats: Stats | null = null, stretch = 0, stretchAfter = 'the start', before = 'the start', paintWait = 0, asked = 0
  let from = performance.now()
  for await (const event of session.run(params, guides)) {
    const waited = performance.now() - from
    if (waited > stretch) { stretch = waited; stretchAfter = before }
    before = event.kind === 'progress' ? event.stage : `snapshot ${event.pass}`
    if (event.kind === 'snapshot') stats = event.stats
    if (paint && paint.strokes.length > 0) {
      const last = paint.strokes[paint.strokes.length - 1], points = Math.max(1, last.points.length / 3)
      const drawn = { ...last, points: last.points.slice(0, 3 * (1 + (asked++ % points))) }
      const asking = performance.now()
      session.paint(last.kind === 'seam' || last.kind === 'flow' ? 'direction' : last.kind, { strokes: [...paint.strokes.slice(0, -1), drawn] })
      paintWait = Math.max(paintWait, waited + performance.now() - asking)
    }
    from = performance.now()
  }
  if (!stats) throw new Error('The run ended without a snapshot.')
  return { density: params.density, stats, stretch, stretchAfter, paintWait: paint ? paintWait : null }
}

/** What is wrong with the quads of a run as quads only (#9); nothing if they are. */
export function quadsOnlyFaults(run: SweepRun): string[] {
  const faults: string[] = []
  if (!run.mesh) return ['there are no quads']
  if (run.mesh.corners % 4 !== 0) faults.push(`quads holds ${run.mesh.corners} rows, not four per quad`)
  if (run.mesh.surface.repeated > 0) faults.push(`${run.mesh.surface.repeated} quads use a row twice`)
  if (run.stats.splitParts !== 0) faults.push(`${run.stats.splitParts} parts had their faces split`)
  return faults
}

/** What is wrong with the quads of a run as the surface of the model (#10); nothing if they are that surface. */
export function surfaceFaults(run: SweepRun, model: ModelFacts): string[] {
  if (!run.mesh) return ['there are no quads']
  const faults: string[] = [], { surface: mine, volume } = run.mesh, theirs = model.surface
  if (mine.edges.more > 0) faults.push(`${mine.edges.more} edges lie in more than two quads`)
  if (mine.directedTwice > 0) faults.push(`${mine.directedTwice} sides run along an edge the same way as another`)
  if (mine.manyFans > 0) faults.push(`${mine.manyFans} vertices have more than one fan`)
  if (theirs.borderLoops === 0 && mine.edges.one > 0) faults.push(`${mine.edges.one} edges lie in one quad, and the model has no border`)
  if (mine.parts !== theirs.parts) faults.push(`${mine.parts} parts, the model has ${theirs.parts}`)
  if (mine.borderLoops !== theirs.borderLoops) faults.push(`${mine.borderLoops} border loops, the model has ${theirs.borderLoops}`)
  if (mine.euler.join(' ') !== theirs.euler.join(' ')) {
    faults.push(`Euler numbers ${mine.euler.join(' ')}, the model has ${theirs.euler.join(' ')}`)
  }
  if (theirs.borderLoops === 0 && !(volume * model.volume > 0)) faults.push('the quads are turned inside out')
  const quads = run.mesh.corners / 4, against = run.mesh.facing?.against ?? 0
  if (against > (1 - FACING) * quads) faults.push(`${against} of ${quads} quads face against the model`)
  return faults
}

export function checkSweep({ source, runs, broken, model, speed }: Sweep): InvariantResult[] {
  const results: InvariantResult[] = []
  const at = (run: SweepRun): string => `at ${run.params.density}%`
  const judge = (id: InvariantResult['id'], title: string, failures: string[], passed: string): void => {
    results.push({ id, title, status: failures.length ? 'fail' : 'pass', detail: failures.join('; ') || passed })
  }
  const skip = (id: InvariantResult['id'], title: string, why: string): void => {
    results.push({ id, title, status: 'skipped', detail: why })
  }
  const ended = runs.filter(run => run.stats.stopped !== 'cancelled')

  // 1
  if (!broken) skip('1', 'Every run ends with a result', 'runs that threw were not recorded')
  else {
    const failures = broken.map(b => `at ${b.density}% it threw: ${b.message}`)
    for (const run of runs) {
      const finals = run.events.filter(e => e.final).length
      if (finals !== 1) failures.push(`${at(run)} there were ${finals} final snapshots`)
      else if (!run.events.at(-1)?.final) failures.push(`${at(run)} the final snapshot was not the last`)
    }
    judge('1', 'Every run ends with a result', failures, `${runs.length} runs, each with one final snapshot at its end`)
  }

  // 2
  {
    const failures: string[] = []
    for (const run of runs) {
      const passes = run.events.map(e => e.pass), early = run.events.filter(e => !e.final)
      if (passes[0] !== 0) failures.push(`${at(run)} the first snapshot was of pass ${passes[0]}`)
      else if (passes.some((p, i) => i > 0 && p !== passes[i - 1] && p !== passes[i - 1] + 1)) {
        failures.push(`${at(run)} the passes came as ${passes.join(', ')}`)
      } else if (run.stats.passes !== passes.at(-1)) {
        failures.push(`${at(run)} the stats count ${run.stats.passes} passes, the last snapshot is of ${passes.at(-1)}`)
      } else if (early.some(e => e.rows !== run.stats.points)) {
        failures.push(`${at(run)} a snapshot before the final one does not have the ${run.stats.points} cubes as its rows`)
      } else if (early.some(e => e.quads !== 0)) {
        failures.push(`${at(run)} a snapshot before the final one has quads`)
      } else if ((run.events.at(-1)?.rows ?? 0) < run.stats.points) {
        failures.push(`${at(run)} the last snapshot has fewer rows than the ${run.stats.points} cubes`)
      }
    }
    judge('2', 'The result streams', failures, 'every pass gave its snapshot, in order from 0, the cubes in each')
  }

  // 4
  if (ended.length === 0) skip('4', 'The count is met', 'every run was cancelled')
  else {
    const failures: string[] = []
    for (const run of ended) {
      const want = expectedPoints(run.stats.candidates, run.params.density)
      if (run.stats.points !== want) failures.push(`${at(run)} there are ${run.stats.points} points, not ${want}`)
      if (!run.params.fillGaps && run.stats.candidates !== source.vertices) {
        failures.push(`${at(run)} there are ${run.stats.candidates} candidates, the model has ${source.vertices} vertices`)
      }
    }
    judge('4', 'The count is met', failures, `${ended.length} runs with the points their density asks for`)
  }

  // 5
  {
    const failures: string[] = []
    let worst = 0
    for (const run of runs) {
      worst = Math.max(worst, run.distMax)
      if (!(run.distMax <= ON_SURFACE)) {
        failures.push(`${at(run)} a point is ${run.distMax.toPrecision(3)}% of the size off the surface`)
      }
    }
    judge('5', 'Every point is on the surface', failures,
      `furthest off: ${worst.toPrecision(2)}% of the size (limit ${ON_SURFACE}%)`)
  }

  // 6
  {
    const repeated = runs.filter(run => run.repeatDigest !== undefined)
    if (repeated.length === 0) skip('6', 'Repeatable', 'no run was made twice')
    else {
      const failures = repeated.filter(run => run.repeatDigest !== run.digest)
        .map(run => `${at(run)} the second run gave ${run.repeatDigest}, the first ${run.digest}`)
      judge('6', 'Repeatable', failures, `${repeated.length} run made twice, bit for bit the same`)
    }
  }

  // 8
  const timed = source.name === SPEED.name && source.triangles >= SPEED.triangles
  if (!timed) {
    skip('8', 'Speed', `judged on the ${SPEED.name} with ${SPEED.triangles.toLocaleString('en-US')} triangles or more`)
  } else {
    const ms = Math.round(source.prepareMs), failures: string[] = []
    const passed = [`prepared in ${ms} ms (limit ${SPEED.prepareMs} ms)`]
    if (!(ms < SPEED.prepareMs)) failures.push(`preparing took ${ms} ms (limit ${SPEED.prepareMs} ms)`)
    for (const run of speed ?? []) {
      const took = Math.round(run.stats.ms), limit = SPEED.runMs[run.density]
      if (limit !== undefined) {
        passed.push(`a whole run at ${run.density}% in ${took} ms (limit ${limit} ms)`)
        if (!(took < limit)) failures.push(`a whole run at ${run.density}% took ${took} ms (limit ${limit} ms)`)
      }
      if (run.density === SPEED.stretchAt) {
        const waited = Math.round(run.stretch)
        passed.push(`at ${run.density}% no wait for an event longer than ${waited} ms (limit ${SPEED.stretchMs} ms)`)
        if (!(run.stretch <= SPEED.stretchMs)) {
          failures.push(`at ${run.density}% the event after '${run.stretchAfter}' took ${waited} ms to come (limit ${SPEED.stretchMs} ms)`)
        }
      }
    }
    if (!speed) passed.push('no whole run was timed')
    judge('8', 'Speed', failures, passed.join('; '))
  }

  // 9
  if (ended.length === 0) skip('9', 'Quads only', 'every run was cancelled')
  else {
    const failures = ended.flatMap(run => quadsOnlyFaults(run).map(fault => `${at(run)} ${fault}`))
    judge('9', 'Quads only', failures, `${ended.length} runs, each with quads of four different rows and no split part`)
  }

  // 10
  if (ended.length === 0) skip('10', "The model's surface", 'every run was cancelled')
  else if (!model) skip('10', "The model's surface", 'the facts of the model were not given')
  else {
    const failures = ended.flatMap(run => surfaceFaults(run, model).map(fault => `${at(run)} ${fault}`))
    const { parts, borderLoops, euler } = model.surface
    judge('10', "The model's surface", failures,
      `${parts} parts, ${borderLoops} border loops, Euler numbers ${euler.join(' ')}, as the model`)
  }

  // 11
  if (ended.length === 0) skip('11', 'No folded quads', 'every run was cancelled')
  else {
    const failures: string[] = []
    let most = 0
    for (const run of ended) {
      const allowed = source.name === FOLDED.name ? FOLDED.share * run.stats.quads : 0
      most = Math.max(most, run.stats.folded)
      if (!(run.stats.folded <= allowed)) failures.push(`${at(run)} ${run.stats.folded} of ${run.stats.quads} quads are folded`)
    }
    judge('11', 'No folded quads', failures, most ? `${most} folded quads at most` : 'no quad is folded')
  }

  // 12
  {
    const judged = ended.filter(run => qualityLimits(source, run.params) !== null || regularLimit(source, run.params) > 0)
    if (judged.length === 0) skip('12', 'Quality', `judged on the samples at ${QUALITY_AT}%, and on the blob at 10% and 60%`)
    else {
      const failures = judged.flatMap(run => qualityFaults(source, run).map(fault => `${at(run)} ${fault}`))
      const passed = judged.map(({ stats, params }) => `at ${params.density}% ${(stats.regular * 100).toFixed(1)}% of the inner `
        + `vertices have four edges, ${(stats.vertices ? (stats.added / stats.vertices) * 100 : 0).toFixed(2)}% of the vertices are added`)
      judge('12', 'Quality', failures, passed.join('; '))
    }
  }

  // 13
  if (ended.length === 0) skip('13', 'The cloud comes to rest', 'every run was cancelled')
  else {
    const failures: string[] = [], lattices: string[] = []
    let most = 0
    for (const run of ended) {
      most = Math.max(most, run.stats.passes)
      if (run.stats.stopped !== 'settled') failures.push(`${at(run)} the run ended as ${run.stats.stopped}`)
      if (!(run.stats.passes <= REST_PASSES)) failures.push(`${at(run)} it took ${run.stats.passes} rounds (at most ${REST_PASSES})`)
      const least = latticeLimit(source, run.params)
      if (least === 0 || run.lattice === null) continue
      const share = `${(run.lattice * 100).toFixed(1)}% of the free cubes stand in a square lattice (at least ${least * 100}%)`
      if (run.lattice >= least) lattices.push(`; ${at(run)} ${share}`)
      else failures.push(`${at(run)} ${share}`)
    }
    judge('13', 'The cloud comes to rest', failures, `at rest in ${most} rounds at most (limit ${REST_PASSES})${lattices.join('')}`)
  }

  // 14
  {
    const full = ended.filter(run => run.params.density >= ON_VERTICES.density)
    if (full.length === 0) skip('14', "At 100% the result is the model's vertices", 'no run at 100% ended')
    else {
      const failures: string[] = []
      for (const run of full) {
        const { stats } = run
        if (run.moved > 0) failures.push(`${at(run)} ${run.moved} cubes are off their vertex`)
        if (stats.onVertex !== 1 || stats.travelMax !== 0) {
          failures.push(`${at(run)} the stats say ${stats.onVertex} of the cubes on their vertex, furthest ${stats.travelMax}`)
        }
        if (stats.passes !== 1) failures.push(`${at(run)} the run took ${stats.passes} passes`)
        if (!(stats.added <= ON_VERTICES.added * stats.vertices)) {
          failures.push(`${at(run)} ${stats.added} of ${stats.vertices} vertices are added ones`)
        }
      }
      judge('14', "At 100% the result is the model's vertices", failures,
        `${full.length} run with every cube on its vertex, ended at pass 1`)
    }
  }

  // 20
  {
    const asked = timed ? (speed ?? []).filter(run => run.paintWait !== null && run.density === SPEED.stretchAt) : []
    if (asked.length === 0) skip('20', 'Paint does not wait for a run', `judged on the ${SPEED.name}, in a timed run at ${SPEED.stretchAt}% during which paint is asked for`)
    else {
      const worst = Math.max(...asked.map(run => run.paintWait ?? 0))
      judge('20', 'Paint does not wait for a run',
        worst <= SPEED.paintMs ? [] : [`a request for paint waited ${Math.round(worst)} ms for its answer (limit ${SPEED.paintMs} ms)`],
        `a request for paint is answered within ${Math.round(worst)} ms during a run (limit ${SPEED.paintMs} ms)`)
    }
  }

  return results
}
